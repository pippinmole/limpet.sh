// Command api is the limpet ingest + platform API: agent
// enrollment and snapshot ingest. Background work (vulnerability matching,
// findings, feed syncs) runs in cmd/worker; ingest only enqueues it.
package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/pippinmole/limpet.sh/server/internal/ingest"
	"github.com/pippinmole/limpet.sh/server/internal/jobs"
	"github.com/pippinmole/limpet.sh/server/internal/store"
	"github.com/pippinmole/limpet.sh/server/migrations"
)

// version is the build version, set at build time with
// -ldflags "-X main.version=..." (server/Dockerfile's VERSION build arg).
var version = "dev"

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}

	return fallback
}

// envDuration parses a Go duration ("0" disables periodic rotation).
func envDuration(key string, fallback time.Duration) time.Duration {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}

	d, err := time.ParseDuration(v)
	if err != nil {
		log.Fatalf("%s: %v", key, err)
	}

	return d
}

func main() {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		log.Fatal("DATABASE_URL is required")
	}

	addr := envOr("LIMPET_LISTEN_ADDR", ":8080")

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	db, err := store.Open(ctx, dsn)
	if err != nil {
		log.Fatalf("connect to postgres: %v", err) //nolint:gocritic // exiting releases the deferred resources
	}
	defer db.Close()

	// The schema is migrated by cmd/migrate (/migrate, a one-shot compose
	// service), never here: refuse to run against an older or dirty schema.
	schema, err := migrations.CheckSchema(ctx, db.Pool)
	if err != nil {
		log.Fatal(err)
	}

	if schema.Ahead() {
		log.Printf("WARNING: database schema is at version %d, newer than this build's %d; running anyway", schema.Version, schema.Latest)
	}

	// Insert-only River client: ingest enqueues matcher/findings jobs in the
	// snapshot transaction; cmd/worker runs them.
	inserter, err := jobs.NewInserter(db.Pool)
	if err != nil {
		log.Fatalf("river client: %v", err)
	}

	interval := envDuration("LIMPET_MIN_PUSH_INTERVAL", 10*time.Second)
	if interval < 0 {
		log.Fatal("LIMPET_MIN_PUSH_INTERVAL cannot be negative")
	}

	h := &ingest.Handler{
		MinPushInterval:  interval,
		Store:            db,
		Jobs:             inserter,
		RotationGrace:    envDuration("LIMPET_CREDENTIAL_ROTATION_GRACE", ingest.DefaultRotationGrace),
		CredentialMaxAge: envDuration("LIMPET_CREDENTIAL_MAX_AGE", ingest.DefaultCredentialMaxAge),
	}
	mux := http.NewServeMux()
	registerMetrics(mux, os.Getenv("LIMPET_METRICS_WORKSPACE_ID"), os.Getenv("LIMPET_METRICS_TOKEN"), db.HostPackageCounts)
	mux.HandleFunc("POST /v1/enroll", h.Enroll)
	mux.HandleFunc("POST /v1/snapshots", h.Snapshot)
	mux.HandleFunc("POST /v1/agent/rotate", h.Rotate)
	mux.HandleFunc("POST /v1/agent/logout", h.Logout)
	mux.HandleFunc("GET /v1/agent/config", h.Config)
	mux.HandleFunc("POST /v1/agent/status", h.Status)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	srv := &http.Server{
		Addr:         addr,
		Handler:      mux,
		ReadTimeout:  15 * time.Second,
		WriteTimeout: 15 * time.Second,
	}

	go func() {
		log.Printf("api %s listening on %s", version, addr)

		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("serve: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()

	_ = srv.Shutdown(shutdownCtx)
}
