// Command worker runs limpet.sh background jobs on River: the OSV
// Debian/Ubuntu/Alpine/npm/PyPI/Go advisory sync (hourly incremental, weekly full), the CISA
// KEV and FIRST EPSS syncs (daily), the vulnerability matcher and findings
// reconciliation (see internal/jobs/matching.go), alerting: rule
// evaluation, digests, agent staleness and notification delivery (see
// internal/jobs/alerting.go), and hourly credential cleanup (expired
// enrollment tokens and post-rotation secrets). Alerting env:
// LIMPET_DASHBOARD_URL (links in notifications), LIMPET_ALERT_INTERVAL,
// LIMPET_ALERT_JOB_WORKERS, and the dev-only LIMPET_NOTIFY_ALLOW_PRIVATE_NETWORKS
// (internal/netguard). Report emails: LIMPET_WEB_INTERNAL_URL (web as the
// worker reaches it, e.g. http://web:3000) and LIMPET_INTERNAL_RENDER_SECRET
// (shared with web) for the HTML report email; without them report emails
// are plain text (internal/notify/email/render.go). Container image package lists from registry SBOM
// attestations (internal/imagesbom, images.go): LIMPET_IMAGE_FETCH_ENABLED
// (default true; false for air-gapped installs, nothing is fetched),
// LIMPET_IMAGE_JOB_WORKERS, LIMPET_IMAGE_SBOM_SWEEP_INTERVAL,
// LIMPET_IMAGE_SBOM_MAX_BYTES, LIMPET_IMAGE_MANIFEST_MAX_BYTES, and optional
// platform-wide Docker Hub credentials LIMPET_DOCKERHUB_USERNAME /
// LIMPET_DOCKERHUB_TOKEN (only sent to Docker Hub, only to raise the anonymous
// pull rate limit). Server-side Syft for public images without an
// attestation (internal/imagescan): LIMPET_IMAGE_SCAN_ENABLED (default true;
// needs fetching on), LIMPET_IMAGE_SCAN_WORKERS, LIMPET_IMAGE_SCAN_DIR,
// LIMPET_IMAGE_SCAN_MAX_COMPRESSED_BYTES, LIMPET_IMAGE_SCAN_MAX_UNCOMPRESSED_BYTES,
// LIMPET_IMAGE_SCAN_TIMEOUT, LIMPET_IMAGE_SCAN_CPUS, LIMPET_IMAGE_SCAN_MEMORY_BYTES.
//
//	worker                         run the River client until SIGINT/SIGTERM
//	worker sync osv Debian [-full] run one sync in the foreground and exit
//	worker sync kev | epss
//	worker match                   sweep stale versions + drain advisory_changes, then exit
//	worker reconcile [host-id...]  reconcile findings (all hosts by default), then exit
//	worker rerank                  recompute severity of every open finding, then exit
//	worker image-sbom <image_id> <os> <arch> [variant]
//	                               fetch one image key's registry SBOM, then exit
//	worker image-scan <image_id> <os> <arch> [variant]
//	                               pull and scan one image key (server-side Syft), then exit
//	worker syft-catalog <rootfs>   (internal) the scan's catalog child
//
// The one-shot commands run the same code as the jobs, in the foreground;
// they are for operators and debugging (the scheduled jobs do all of this
// on their own).
//
// It is a separate process from cmd/api (same image, different
// entrypoint) so multi-minute, memory- and CPU-heavy feed imports never
// compete with agent ingest, and so the API stays a stateless HTTP server.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/pippinmole/limpet.sh/server/internal/feeds"
	"github.com/pippinmole/limpet.sh/server/internal/imagescan"
	"github.com/pippinmole/limpet.sh/server/internal/jobs"
	"github.com/pippinmole/limpet.sh/server/internal/netguard"
	"github.com/pippinmole/limpet.sh/server/internal/notify/email"
	"github.com/pippinmole/limpet.sh/server/internal/notify/notifiers"
	"github.com/pippinmole/limpet.sh/server/internal/sealed"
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

func envInt(key string, fallback int) int {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}

	n, err := strconv.Atoi(v)
	if err != nil {
		log.Fatalf("%s: %v", key, err)
	}

	return n
}

func envBool(key string, fallback bool) bool {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}

	b, err := strconv.ParseBool(v)
	if err != nil {
		log.Fatalf("%s: %v", key, err)
	}

	return b
}

func main() {
	// The scan's catalog child (internal/imagescan): no database, no
	// network, only the extracted rootfs.
	if len(os.Args) > 1 && os.Args[1] == imagescan.CatalogCommand {
		if err := imagescan.RunChild(os.Args[2:]); err != nil {
			log.Fatal(err)
		}

		return
	}

	hosted := os.Getenv("LIMPET_HOSTED") == "true"

	guard := netguard.FromEnv()
	if problems := hostedProblems(hosted, guard.AllowPrivate, os.Getenv("LIMPET_SECRETS_KEY")); len(problems) > 0 {
		log.Fatal(strings.Join(problems, "\n"))
	}

	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		log.Fatal("DATABASE_URL is required")
	}

	fcfg := feeds.DefaultConfig()

	fcfg.OSVBaseURL = envOr("LIMPET_OSV_BASE_URL", fcfg.OSVBaseURL)
	if v := os.Getenv("LIMPET_KEV_URL"); v != "" {
		fcfg.KEVURLs = strings.Split(v, ",") // comma-separated, tried in order
	}

	fcfg.EPSSURL = envOr("LIMPET_EPSS_URL", fcfg.EPSSURL)
	fcfg.TmpDir = os.Getenv("LIMPET_FEED_TMPDIR")
	fcfg.FullSyncInterval = envDuration("LIMPET_OSV_FULL_SYNC_INTERVAL", fcfg.FullSyncInterval)
	fcfg.Workers = envInt("LIMPET_OSV_PARSE_WORKERS", fcfg.Workers)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	openCtx, cancel := context.WithTimeout(ctx, 10*time.Second)

	db, err := store.Open(openCtx, dsn)

	cancel()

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

	syncer := &feeds.Syncer{
		Store: db,
		HTTP:  &http.Client{Timeout: 45 * time.Minute},
		Cfg:   fcfg,
	}

	if len(os.Args) > 1 {
		var err error

		switch os.Args[1] {
		case "sync":
			err = runOnce(ctx, syncer, os.Args[2:])
		case "match":
			err = runMatch(ctx, db)
		case "reconcile":
			err = runReconcile(ctx, db, os.Args[2:])
		case "rerank":
			err = runRerank(ctx, db)
		case "image-sbom":
			err = runImageSBOM(ctx, db, imagesConfig(), false, os.Args[2:])
		case "image-scan":
			err = runImageSBOM(ctx, db, imagesConfig(), true, os.Args[2:])
		default:
			log.Fatalf("unknown command %q (want no arguments, `sync`, `match`, `reconcile`, `rerank`, `image-sbom` or `image-scan`)", os.Args[1])
		}

		if err != nil {
			log.Fatal(err)
		}

		return
	}

	if guard.AllowPrivate {
		log.Printf("WARNING: %s=true: notifications may reach private/loopback addresses over plain http. Dev only; never set this in production.",
			netguard.EnvAllowPrivate)
	}
	// Report emails: HTML rendered by web's internal route when both are set,
	// plain text otherwise (internal/notify/email/render.go).
	renderURL, renderSecret := os.Getenv("LIMPET_WEB_INTERNAL_URL"), os.Getenv("LIMPET_INTERNAL_RENDER_SECRET")

	reportRenderer := email.NewReportRenderer(renderURL, renderSecret)
	if reportRenderer == nil && (renderURL != "" || renderSecret != "") {
		log.Printf("WARNING: LIMPET_WEB_INTERNAL_URL and LIMPET_INTERNAL_RENDER_SECRET must both be set to render report emails; " +
			"report emails will be plain text")
	}

	registry := notifiers.Registry(guard, reportRenderer)

	keys, err := sealed.New(os.Getenv("LIMPET_SECRETS_KEY"), os.Getenv("LIMPET_SECRETS_KEY_PREVIOUS"))
	if err != nil {
		log.Fatalf("LIMPET_SECRETS_KEY: %v", err)
	}

	if err := db.ConfigureChannelSecrets(ctx, keys, registry.Specs()); err != nil {
		log.Fatal(err)
	}

	jcfg := jobs.Config{
		Hosted:           hosted,
		PeriodicSyncs:    envBool("LIMPET_FEED_SYNC_ENABLED", true),
		OSVEcosystems:    strings.Split(envOr("LIMPET_OSV_ECOSYSTEMS", strings.Join(feeds.OSVEcosystems, ",")), ","),
		OSVInterval:      envDuration("LIMPET_OSV_SYNC_INTERVAL", time.Hour),
		CVEFeedsInterval: envDuration("LIMPET_CVE_FEEDS_SYNC_INTERVAL", 24*time.Hour),
		FeedWorkers:      envInt("LIMPET_FEED_JOB_WORKERS", 1),
		FindingsWorkers:  envInt("LIMPET_FINDINGS_JOB_WORKERS", 4),
		MatcherInterval:  envDuration("LIMPET_MATCHER_INTERVAL", 5*time.Minute),
		Alerting: jobs.AlertingConfig{
			Notifiers:    registry,
			DashboardURL: os.Getenv("LIMPET_DASHBOARD_URL"),
		},
		AlertInterval:   envDuration("LIMPET_ALERT_INTERVAL", time.Minute),
		AlertWorkers:    envInt("LIMPET_ALERT_JOB_WORKERS", 10),
		CleanupInterval: envDuration("LIMPET_CLEANUP_INTERVAL", jobs.DefaultCleanupInterval),
		Images:          imagesConfig(),
	}
	if jcfg.Images.FetchEnabled && jcfg.Images.Scan {
		// Scans a killed worker left behind (the dir is this process's).
		if err := imagescan.SweepDir(jcfg.Images.Scanner.Dir); err != nil {
			log.Printf("WARNING: image scan dir sweep: %v", err)
		}
	}

	client, err := jobs.NewClient(db.Pool, db, syncer, jcfg)
	if err != nil {
		log.Fatalf("river client: %v", err)
	}

	if err := client.Start(ctx); err != nil {
		log.Fatalf("river start: %v", err)
	}

	log.Printf("worker %s started (periodic syncs: %v, osv ecosystems: %v, osv every %s, full every %s, kev/epss every %s, image fetching: %v, image scanning: %v)",
		version, jcfg.PeriodicSyncs, jcfg.OSVEcosystems, jcfg.OSVInterval, fcfg.FullSyncInterval, jcfg.CVEFeedsInterval,
		jcfg.Images.FetchEnabled, jcfg.Images.FetchEnabled && jcfg.Images.Scan)

	<-ctx.Done()
	log.Printf("shutting down: waiting up to 30s for running jobs")

	stopCtx, stopCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer stopCancel()

	if err := client.Stop(stopCtx); err != nil {
		// Jobs still running are cancelled; River retries them later.
		_ = client.StopAndCancel(context.Background())
	}
}

// runOnce runs a single sync synchronously and prints its stats as JSON.
func runOnce(ctx context.Context, s *feeds.Syncer, args []string) error {
	fs := flag.NewFlagSet("sync", flag.ExitOnError)
	full := fs.Bool("full", false, "osv: force a full all.zip import")

	usage := "usage: worker sync osv <Debian|Ubuntu|Alpine|npm|PyPI|Go> [-full] | worker sync kev | worker sync epss"
	if len(args) == 0 {
		return fmt.Errorf("%s", usage)
	}

	var (
		stats any
		err   error
	)

	switch args[0] {
	case "osv":
		if len(args) < 2 {
			return fmt.Errorf("%s", usage)
		}

		_ = fs.Parse(args[2:])
		stats, err = s.SyncOSV(ctx, args[1], *full)
	case "kev":
		stats, err = s.SyncKEV(ctx)
	case "epss":
		stats, err = s.SyncEPSS(ctx)
	default:
		return fmt.Errorf("%s", usage)
	}

	b, _ := json.MarshalIndent(stats, "", "  ")
	fmt.Println(string(b))

	return err
}

// runMatch runs matcher_sweep then advisory_rematch synchronously and
// reconciles the hosts whose matches changed.
func runMatch(ctx context.Context, db *store.Store) error {
	sw, err := db.SweepStaleVersions(ctx)
	if err != nil {
		return err
	}

	log.Printf("sweep: %d versions evaluated in %.2fs, %d changed, %d matches", sw.Evaluated, sw.Seconds, len(sw.Changed), sw.Matches)

	dr, err := db.DrainAdvisoryChanges(ctx, store.DrainOptions{})
	if err != nil {
		return err
	}

	log.Printf("drain: %d keys in %.2fs (%d with versions, %d kept), %d versions evaluated, %d changed",
		dr.Keys, dr.Seconds, dr.KeysWithSW, dr.Kept, dr.Evaluated, len(dr.Changed))

	hosts, err := db.HostsWithSoftware(ctx, append(sw.Changed, dr.Changed...))
	if err != nil {
		return err
	}

	if err := runReconcile(ctx, db, hosts); err != nil {
		return err
	}

	return runImageScores(ctx, db)
}

// runImageScores re-scores the image package lists whose score is stale
// (image_score_sweep's work, e.g. after a matcher.Version bump). Lists
// whose score changes through a version's matches are re-scored by the
// reconcile_image jobs of a running worker; this catches up without one.
func runImageScores(ctx context.Context, db *store.Store) error {
	ids, err := db.StaleImageScores(ctx, 10000)
	if err != nil {
		return err
	}

	scored, pending := 0, 0

	for _, id := range ids {
		r, err := db.ScoreImageSBOM(ctx, id)
		if err != nil {
			return fmt.Errorf("score list %d: %w", id, err)
		}

		if r.Pending > 0 {
			pending++
		} else if r.Found {
			scored++
		}
	}

	log.Printf("image scores: %d stale lists, %d scored, %d still pending", len(ids), scored, pending)

	return nil
}

// runReconcile reconciles the given hosts, or every host when none given.
func runReconcile(ctx context.Context, db *store.Store, hosts []string) error {
	if len(hosts) == 0 && len(os.Args) > 1 && os.Args[1] == "reconcile" {
		rows, err := db.Pool.Query(ctx, `SELECT id::text FROM hosts ORDER BY id`)
		if err != nil {
			return err
		}

		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}

			hosts = append(hosts, id)
		}

		if err := rows.Err(); err != nil {
			return err
		}
	}

	for _, h := range hosts {
		start := time.Now()

		r, err := db.ReconcileHostFindings(ctx, h)
		if err != nil {
			return fmt.Errorf("host %s: %w", h, err)
		}

		log.Printf("reconcile %s in %.2fs: %d opened, %d reopened, %d resolved, %d unchanged (kernel %q)",
			h, time.Since(start).Seconds(), r.Opened, r.Reopened, r.Resolved, r.Kept, r.RunningKernel)
	}

	return nil
}

func runRerank(ctx context.Context, db *store.Store) error {
	r, err := db.RerankFindings(ctx, time.Time{})
	if err != nil {
		return err
	}

	log.Printf("rerank: %d open findings checked, %d updated", r.Checked, r.Updated)

	return nil
}
