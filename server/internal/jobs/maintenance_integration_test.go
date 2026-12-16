package jobs

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/pippinmole/limpet.sh/server/internal/store"
)

func TestUnverifiedSignups(t *testing.T) {
	dsn := os.Getenv("LIMPET_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("LIMPET_TEST_DATABASE_URL not set")
	}

	ctx := context.Background()

	st, err := store.Open(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(st.Close)

	prefix := fmt.Sprintf("signup-%d", time.Now().UnixNano())

	var workspace string
	if err := st.Pool.QueryRow(ctx, "INSERT INTO workspaces (name) VALUES ($1) RETURNING id", prefix).Scan(&workspace); err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() {
		_, _ = st.Pool.Exec(ctx, "DELETE FROM workspaces WHERE id=$1", workspace)
		_, _ = st.Pool.Exec(ctx, "DELETE FROM users WHERE email LIKE $1", prefix+"%")
	})

	for _, tc := range []struct {
		name     string
		age      int
		verified bool
		member   bool
	}{
		{"expired", 8, false, false},
		{"recent", 6, false, false},
		{"verified", 8, true, false},
		{"member", 8, false, true},
		{"legacy", 0, false, false},
	} {
		var id string

		err := st.Pool.QueryRow(ctx, `
			INSERT INTO users(email,created_at,open_signup_at,email_verified)
			VALUES ($1,now()-interval '10 days', now()-NULLIF($2::int,0)*interval '1 day', $3)
			RETURNING id`, prefix+"-"+tc.name+"@test.example", tc.age, tc.verified).Scan(&id)
		if err != nil {
			t.Fatal(err)
		}

		if tc.member {
			if _, err := st.Pool.Exec(ctx, "INSERT INTO workspace_members(user_id,workspace_id,role) VALUES ($1,$2,'owner')", id, workspace); err != nil {
				t.Fatal(err)
			}
		}
	}

	worker := UnverifiedSignupsWorker{Store: st}
	if err := worker.Work(ctx, nil); err != nil {
		t.Fatal(err)
	}

	var count int
	if err := st.Pool.QueryRow(ctx, "SELECT count(*) FROM users WHERE email LIKE $1", prefix+"%").Scan(&count); err != nil || count != 5 {
		t.Fatalf("self-hosted worker changed account count to %d, err=%v", count, err)
	}

	worker.Hosted = true
	if err := worker.Work(ctx, nil); err != nil {
		t.Fatal(err)
	}

	var expired bool
	if err := st.Pool.QueryRow(ctx, "SELECT count(*), coalesce(bool_or(email=$2),false) FROM users WHERE email LIKE $1", prefix+"%", prefix+"-expired@test.example").Scan(&count, &expired); err != nil || count != 4 || expired {
		t.Fatalf("got %d retained sign-ups, expired=%t, err=%v", count, expired, err)
	}
}

func TestUnverifiedSignupsSchedule(t *testing.T) {
	if count := len(maintenanceJobs(Config{})); count != 1 {
		t.Fatalf("self-hosted scheduled %d maintenance jobs, want 1", count)
	}

	if count := len(maintenanceJobs(Config{Hosted: true})); count != 2 {
		t.Fatalf("hosted scheduled %d maintenance jobs, want 2", count)
	}
}
