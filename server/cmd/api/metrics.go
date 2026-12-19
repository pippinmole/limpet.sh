package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/pippinmole/limpet.sh/server/internal/store"
)

type loadCounts func(context.Context, string) ([]store.HostFindingCounts, error)

var escapeLabel = strings.NewReplacer(`\`, `\\`, "\n", `\n`, `"`, `\"`)

func registerMetrics(mux *http.ServeMux, workspace, token string, load loadCounts) {
	if workspace == "" && token == "" {
		return
	}

	if workspace == "" || strings.TrimSpace(token) == "" {
		log.Fatal("metrics requires both LIMPET_METRICS_WORKSPACE_ID and LIMPET_METRICS_TOKEN")
	}

	mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")

		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+token)) != 1 {
			w.Header().Set("WWW-Authenticate", "Bearer")
			http.Error(w, "unauthorized", http.StatusUnauthorized)

			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()

		hosts, err := load(ctx, workspace)
		if err != nil {
			log.Printf("load host metrics: %v", err)
			http.Error(w, "metrics unavailable", http.StatusServiceUnavailable)

			return
		}

		var out bytes.Buffer
		out.WriteString("# HELP limpet_host_open_package_findings Open vulnerable package findings by host, patch availability and severity.\n# TYPE limpet_host_open_package_findings gauge\n")

		for _, h := range hosts {
			name := escapeLabel.Replace(h.Hostname)
			for _, sample := range [...]struct {
				severity string
				count    int64
			}{
				{"critical", h.Critical}, {"high", h.High}, {"medium", h.Medium}, {"low", h.Low}, {"negligible", h.Negligible}, {"unknown", h.Unknown},
			} {
				fmt.Fprintf(&out, `limpet_host_open_package_findings{host_id="%s",hostname="%s",patchable="%t",severity="%s"} %d`+"\n", h.ID, name, h.Patchable, sample.severity, sample.count)
			}
		}

		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		_, _ = w.Write(out.Bytes())
	})
}
