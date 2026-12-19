package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/pippinmole/limpet.sh/server/internal/store"
)

func TestMetrics(t *testing.T) {
	mux := http.NewServeMux()
	scrape := func(auth string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/metrics", http.NoBody)
		req.Header.Set("Authorization", auth)

		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)

		return rec
	}

	registerMetrics(mux, "", "", nil)

	if got := scrape("").Code; got != http.StatusNotFound {
		t.Fatalf("disabled status %d", got)
	}

	calls := 0

	var dbErr error

	registerMetrics(mux, "workspace", "secret", func(ctx context.Context, w string) ([]store.HostFindingCounts, error) {
		calls++

		if _, ok := ctx.Deadline(); !ok || w != "workspace" {
			t.Fatal("missing timeout or wrong workspace")
		}

		return []store.HostFindingCounts{{ID: "id", Hostname: "a\"b\\c\nd", Patchable: true, High: 2}, {ID: "id", Hostname: "a\"b\\c\nd"}}, dbErr
	})

	for _, auth := range []string{"", "Bearer wrong", "secret"} {
		if got := scrape(auth).Code; got != http.StatusUnauthorized || calls != 0 {
			t.Fatalf("unauthorized status %d, calls %d", got, calls)
		}
	}

	rec := scrape("Bearer secret")

	body := rec.Body.String()
	if rec.Code != http.StatusOK || strings.Count(body, "limpet_host_open_package_findings{") != 12 ||
		!strings.Contains(body, `hostname="a\"b\\c\nd",patchable="true",severity="high"} 2`) || !strings.Contains(body, `patchable="false",severity="high"} 0`) || strings.Count(body, "} 0\n") != 11 {
		t.Fatalf("unexpected response %d: %s", rec.Code, body)
	}

	dbErr = errors.New("private detail")

	rec = scrape("Bearer secret")
	if rec.Code != http.StatusServiceUnavailable || strings.Contains(rec.Body.String(), "private detail") {
		t.Fatalf("database failure: %v", rec)
	}
}
