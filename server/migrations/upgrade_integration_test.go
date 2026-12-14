package migrations

// Upgrade test against a real Postgres. Skipped unless SW_TEST_DATABASE_URL
// is set. Each test creates its own empty database next to the test one,
// migrates it to 28, seeds it, and drops it afterwards.

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/golang-migrate/migrate/v4"
	"github.com/golang-migrate/migrate/v4/source/iofs"
	"github.com/jackc/pgx/v5"

	"github.com/pippinmole/upkeep.sh/server/internal/store"
)

// newDatabaseAt28 creates an empty database next to the test one, migrates
// it to version 28 and returns a connection to it and its URL.
func newDatabaseAt28(t *testing.T) (*pgx.Conn, string) {
	t.Helper()
	base := os.Getenv("SW_TEST_DATABASE_URL")
	if base == "" {
		t.Skip("SW_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, base)
	if err != nil {
		t.Fatal(err)
	}
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	name := "swtest_upgrade_" + hex.EncodeToString(b)
	if _, err := admin.Exec(ctx, `CREATE DATABASE `+name); err != nil {
		_ = admin.Close(ctx)
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec(context.Background(), `DROP DATABASE IF EXISTS `+name+` WITH (FORCE)`)
		_ = admin.Close(context.Background())
	})

	u, err := url.Parse(base)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	dsn := u.String()

	migrateTo(t, dsn, 28)
	db, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close(context.Background()) })
	return db, dsn
}

// migrateTo moves the database at dsn to exactly version v, up or down.
func migrateTo(t *testing.T, dsn string, v uint) {
	t.Helper()
	if err := tryMigrateTo(t, dsn, v); err != nil {
		t.Fatalf("migrate to %d: %v", v, err)
	}
}

// tryMigrateTo is migrateTo for a migration that may be refused.
func tryMigrateTo(t *testing.T, dsn string, v uint) error {
	t.Helper()
	src, err := iofs.New(files, ".")
	if err != nil {
		t.Fatal(err)
	}
	m, err := migrate.NewWithSourceInstance("iofs", src, migrateURL(dsn))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = m.Close() }()
	if err := m.Migrate(v); err != nil && !errors.Is(err, migrate.ErrNoChange) {
		return err
	}
	return nil
}

func queryString(t *testing.T, db *pgx.Conn, sql string) string {
	t.Helper()
	var s string
	if err := db.QueryRow(context.Background(), sql).Scan(&s); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
	return s
}

func mustExec(t *testing.T, db *pgx.Conn, sql string, args ...any) {
	t.Helper()
	if _, err := db.Exec(context.Background(), sql, args...); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func TestUpgradeToOrganizations(t *testing.T) {
	cases := []struct{ name, slug string }{
		{"Default workspace", "default"},
		{"Acme Ltd.", "acme-ltd"},
		{"  ", "default"},
		{"API", "default"},
		{"No organization", "default"},
		{"ab", "default"},
		{"Über Café", "ber-caf"},
		{strings.Repeat("a", 60), strings.Repeat("a", 40)},
		{"default-workspace", "default"},
		{"---Acme---Ltd---", "acme-ltd"},
		{strings.Repeat("a", 39) + " b", strings.Repeat("a", 39)},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			db, dsn := newDatabaseAt28(t)
			mustExec(t, db, `UPDATE workspaces SET name = $1`, c.name)
			migrateTo(t, dsn, 29)
			if got := queryString(t, db, `SELECT slug FROM workspaces`); got != c.slug {
				t.Fatalf("slug = %q, want %q", got, c.slug)
			}
		})
	}
}

func TestUpgradeToOrganizationsDuplicateSlugs(t *testing.T) {
	db, dsn := newDatabaseAt28(t)
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	mustExec(t, db, `UPDATE workspaces SET name = 'Acme', created_at = $1`, t0)
	long := strings.Repeat("a", 40)
	for i, name := range []string{
		"acme", "ACME!", "Acme 2", "acme", // acme-2 is the natural slug of "Acme 2", so the others skip it
		long, long, // a*40 and a*38-2
		"api", "Default", // reserved then default; 'default' plain
		"x" + strings.Repeat("y", 38) + "-", // 'xyyyy...' (39 chars)
	} {
		mustExec(t, db, `INSERT INTO workspaces (name, created_at) VALUES ($1, $2)`, name, t0.Add(time.Duration(i+1)*time.Hour))
	}
	migrateTo(t, dsn, 29)

	rows, err := db.Query(context.Background(), `SELECT slug FROM workspaces ORDER BY created_at, id`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			t.Fatal(err)
		}
		got = append(got, s)
	}
	want := []string{
		"acme", "acme-3", "acme-4", "acme-2", "acme-5",
		long, strings.Repeat("a", 38) + "-2",
		"default", "default-2", "x" + strings.Repeat("y", 38),
	}
	if len(got) != len(want) {
		t.Fatalf("slugs = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("workspace %d slug = %q, want %q", i, got[i], want[i])
		}
		if len(got[i]) > 40 {
			t.Errorf("workspace %d slug is %d characters", i, len(got[i]))
		}
	}
}

func TestUpgradeToOrganizationsMembers(t *testing.T) {
	db, dsn := newDatabaseAt28(t)
	ctx := context.Background()
	disabledAt := time.Date(2026, 2, 3, 4, 5, 6, 0, time.UTC)

	mustExec(t, db, `INSERT INTO workspaces (name) VALUES ('Later')`)
	mustExec(t, db, `INSERT INTO users (email, role) VALUES ('admin@test.invalid', 'admin'), ('member@test.invalid', 'member')`)
	mustExec(t, db, `INSERT INTO users (email, role, disabled_at) VALUES ('off@test.invalid', 'admin', $1)`, disabledAt)
	var oldest string
	if err := db.QueryRow(ctx, `SELECT id FROM workspaces ORDER BY created_at, id LIMIT 1`).Scan(&oldest); err != nil {
		t.Fatal(err)
	}

	migrateTo(t, dsn, 29)

	roles := func() map[string]string {
		rows, err := db.Query(ctx, `
			SELECT u.email, m.role, m.workspace_id::text
			  FROM users u JOIN workspace_members m ON m.user_id = u.id ORDER BY 1`)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		out := map[string]string{}
		for rows.Next() {
			var email, role, ws string
			if err := rows.Scan(&email, &role, &ws); err != nil {
				t.Fatal(err)
			}
			if ws != oldest {
				t.Errorf("%s joined workspace %s, want the oldest %s", email, ws, oldest)
			}
			out[email] = role
		}
		return out
	}
	want := map[string]string{"admin@test.invalid": "owner", "member@test.invalid": "member", "off@test.invalid": "owner"}
	assertRoles := func(got map[string]string) {
		t.Helper()
		if len(got) != len(want) {
			t.Fatalf("memberships = %v, want %v", got, want)
		}
		for k, v := range want {
			if got[k] != v {
				t.Errorf("%s role = %q, want %q", k, got[k], v)
			}
		}
	}
	assertRoles(roles())

	var disabled *time.Time
	if err := db.QueryRow(ctx, `SELECT disabled_at FROM users WHERE email = 'off@test.invalid'`).Scan(&disabled); err != nil {
		t.Fatal(err)
	}
	if disabled == nil || !disabled.Equal(disabledAt) {
		t.Errorf("disabled_at = %v, want %v", disabled, disabledAt)
	}
	if n := queryString(t, db, `SELECT count(*)::text FROM information_schema.columns
		WHERE table_name = 'users' AND column_name = 'role'`); n != "0" {
		t.Errorf("users.role still exists")
	}
	// The columns the organization plugin needs.
	mustExec(t, db, `UPDATE sessions SET active_workspace_id = NULL`)
	mustExec(t, db, `INSERT INTO workspace_invitations (workspace_id, email, role, status, inviter_id, expires_at)
		SELECT $1, 'x@test.invalid', 'member', 'pending', id, now() FROM users LIMIT 1`, oldest)
	mustExec(t, db, `UPDATE workspaces SET logo = 'l', metadata = 'm'`)
	if _, err := db.Exec(ctx, `INSERT INTO workspace_members (workspace_id, user_id, role)
		SELECT workspace_id, user_id, 'admin' FROM workspace_members LIMIT 1`); err == nil {
		t.Error("duplicate membership was accepted")
	}
	if _, err := db.Exec(ctx, `UPDATE workspace_members SET role = 'viewer'`); err == nil {
		t.Error("unknown role was accepted")
	}
	// A fixture that inserts only a name still gets a unique slug.
	mustExec(t, db, `INSERT INTO workspaces (name) VALUES ('a'), ('b')`)

	// Down: owners and admins are admins again, the old constraints are back.
	migrateTo(t, dsn, 28)
	got := map[string]string{}
	rows, err := db.Query(ctx, `SELECT email, role FROM users`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var email, role string
		if err := rows.Scan(&email, &role); err != nil {
			t.Fatal(err)
		}
		got[email] = role
	}
	rows.Close()
	if got["admin@test.invalid"] != "admin" || got["off@test.invalid"] != "admin" || got["member@test.invalid"] != "member" {
		t.Errorf("roles after down = %v", got)
	}
	if _, err := db.Exec(ctx, `INSERT INTO users (email, role) VALUES ('bad@test.invalid', 'owner')`); err == nil {
		t.Error("users.role accepted 'owner' after down")
	}
	if d := queryString(t, db, `SELECT column_default FROM information_schema.columns
		WHERE table_name = 'users' AND column_name = 'role'`); !strings.Contains(d, "member") {
		t.Errorf("users.role default = %q", d)
	}

	// And up again: the same result.
	mustExec(t, db, `DELETE FROM workspaces WHERE name IN ('a', 'b')`)
	migrateTo(t, dsn, 29)
	assertRoles(roles())
}

// Nobody could be given a membership, and dropping users.role would lose who
// the administrators were.
func TestUpgradeToOrganizationsNeedsWorkspace(t *testing.T) {
	db, dsn := newDatabaseAt28(t)
	mustExec(t, db, `DELETE FROM workspaces`)
	mustExec(t, db, `INSERT INTO users (email, role) VALUES ('admin@test.invalid', 'admin')`)

	err := tryMigrateTo(t, dsn, 29)
	if err == nil {
		t.Fatal("migrated users without a workspace to put them in")
	}
	if !strings.Contains(err.Error(), "there are users but no workspace") {
		t.Errorf("error = %v, want it to say there is no workspace", err)
	}
	if role := queryString(t, db, `SELECT role FROM users`); role != "admin" {
		t.Errorf("role = %q after the refused upgrade, want admin", role)
	}

	// The way out that the message gives.
	mustExec(t, db, `INSERT INTO workspaces (name) VALUES ('Default workspace')`)
	mustExec(t, db, `UPDATE schema_migrations SET version = 28, dirty = false`)
	migrateTo(t, dsn, 29)
	if role := queryString(t, db, `SELECT role FROM workspace_members`); role != "owner" {
		t.Errorf("role = %q after the repaired upgrade, want owner", role)
	}
}

// Without users there is nothing to lose.
func TestUpgradeToOrganizationsEmptyInstall(t *testing.T) {
	db, dsn := newDatabaseAt28(t)
	mustExec(t, db, `DELETE FROM workspaces`)
	migrateTo(t, dsn, 29)
}

// Version 28 shows the workspace to every enabled account, so rolling back
// disables the ones that had no membership.
func TestDowngradeFromOrganizationsDisablesNonMembers(t *testing.T) {
	db, dsn := newDatabaseAt28(t)
	ctx := context.Background()
	disabledAt := time.Date(2026, 2, 3, 4, 5, 6, 0, time.UTC)
	mustExec(t, db, `INSERT INTO users (email, role) VALUES
		('admin@test.invalid', 'admin'), ('member@test.invalid', 'member'), ('removed@test.invalid', 'admin')`)
	mustExec(t, db, `INSERT INTO users (email, disabled_at) VALUES ('removed-off@test.invalid', $1)`, disabledAt)
	migrateTo(t, dsn, 29)
	mustExec(t, db, `DELETE FROM workspace_members m USING users u
		WHERE u.id = m.user_id AND u.email LIKE 'removed%'`)
	migrateTo(t, dsn, 28)

	disabled := func(email string) *time.Time {
		t.Helper()
		var at *time.Time
		if err := db.QueryRow(ctx, `SELECT disabled_at FROM users WHERE email = $1`, email).Scan(&at); err != nil {
			t.Fatal(err)
		}
		return at
	}
	for _, email := range []string{"admin@test.invalid", "member@test.invalid"} {
		if at := disabled(email); at != nil {
			t.Errorf("%s was disabled at %v, want it left enabled", email, at)
		}
	}
	if disabled("removed@test.invalid") == nil {
		t.Error("an account with no membership is enabled after down")
	}
	if at := disabled("removed-off@test.invalid"); at == nil || !at.Equal(disabledAt) {
		t.Errorf("disabled_at = %v, want the original %v", at, disabledAt)
	}
	if role := queryString(t, db, `SELECT role FROM users WHERE email = 'removed@test.invalid'`); role != "member" {
		t.Errorf("role without a membership = %q, want member", role)
	}
}

func TestUpgradeImageSBOMSharing(t *testing.T) {
	db, dsn := newDatabaseAt28(t)
	migrateTo(t, dsn, 30)
	mustExec(t, db, `INSERT INTO hosts(workspace_id,hostname) SELECT id,'test' FROM workspaces;
		INSERT INTO container_images(image_id,os,arch) VALUES ('mixed','linux','amd64'),('official','linux','amd64');
		INSERT INTO host_images(host_id,image_id,repo_digests,os,arch,variant,row_key,row_hash,detail_hash,live_hash,first_seen_at)
		SELECT h.id,c.image_id,ARRAY['docker.io/library/postgres@sha256:' || repeat('a',64)] ||
			CASE WHEN c.image_id='mixed' THEN ARRAY['docker.io/evil/x@sha256:' || repeat('b',64)] ELSE '{}'::text[] END,
			c.os,c.arch,c.variant,c.image_id,'','','',now() FROM hosts h CROSS JOIN container_images c;
		INSERT INTO image_sbom_state(image_id,os,arch,variant,status,source,generated_at)
			SELECT image_id,os,arch,variant,'ok','attestation',now() FROM container_images`)
	migrateTo(t, dsn, 31)
	if got := queryString(t, db, `SELECT string_agg(image_id, ',' ORDER BY image_id) FROM image_sbom_state WHERE owner_workspace_id=(SELECT id FROM workspaces)`); got != "mixed,official" {
		t.Errorf("owned %q", got)
	}
	if got := queryString(t, db, `SELECT count(*)::text FROM image_sbom_state WHERE owner_workspace_id IS NULL`); got != "0" {
		t.Errorf("shared %q", got)
	}
	s, err := store.Open(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	keys, err := s.ImageSBOMSweep(t.Context(), 10, true)
	if err != nil || len(keys) != 2 || keys[0].ImageID != "mixed" || keys[1].ImageID != "official" {
		t.Fatalf("sweep %+v, %v", keys, err)
	}
	migrateTo(t, dsn, 30)
	if got := queryString(t, db, `SELECT count(*)::text FROM image_sbom_state`); got != "0" {
		t.Errorf("downgrade kept %s rows", got)
	}
}

// The only remaining report names an official image, but the old list
// could have come from the other workspace's removed repository.
func TestUpgradeImageSBOMRemovedPublisher(t *testing.T) {
	db, dsn := newDatabaseAt28(t)
	migrateTo(t, dsn, 30)
	mustExec(t, db, `INSERT INTO hosts(workspace_id, hostname) SELECT id, 'removed' FROM workspaces;
		INSERT INTO workspaces(name, slug) VALUES ('Current', 'current');
		INSERT INTO hosts(workspace_id, hostname) SELECT id, 'current' FROM workspaces WHERE slug='current';
		INSERT INTO container_images(image_id, os, arch) VALUES ('image', 'linux', 'amd64');
		INSERT INTO host_images(host_id, image_id, repo_digests, os, arch, variant, row_key, row_hash,
			detail_hash, live_hash, first_seen_at, removed_at)
		SELECT id, 'image', ARRAY[CASE hostname WHEN 'removed' THEN 'docker.io/evil/x@sha256:' || repeat('a',64)
			ELSE 'docker.io/library/postgres@sha256:' || repeat('b',64) END],
			'linux', 'amd64', '', 'image', '', '', '', now() - interval '1 day',
			CASE WHEN hostname='removed' THEN now() END FROM hosts;
		INSERT INTO image_sbom_state(image_id, os, arch, variant, status, source, generated_at)
			VALUES ('image', 'linux', 'amd64', '', 'ok', 'attestation', now() - interval '1 hour')`)
	migrateTo(t, dsn, 31)
	if got := queryString(t, db, `SELECT count(*)::text FROM image_sbom_state WHERE image_id='image'`); got != "0" {
		t.Fatalf("kept %s lists with unknown publisher", got)
	}
	s, err := store.Open(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	keys, err := s.ImageSBOMSweep(t.Context(), 10, true)
	if err != nil || len(keys) != 1 || keys[0].ImageID != "image" {
		t.Fatalf("sweep %+v, %v", keys, err)
	}
}

func TestUpgradeMCPOrganizations(t *testing.T) {
	db, dsn := newDatabaseAt28(t)
	mustExec(t, db, `INSERT INTO users(email) VALUES ('member@test.invalid');
		INSERT INTO api_tokens(user_id, key) SELECT id, 'key' FROM users;
		INSERT INTO oauth_clients(client_id, redirect_uris) VALUES ('client', '[]');
		INSERT INTO oauth_consents(user_id, client_id, scopes) SELECT id, 'client', '[]' FROM users;
		INSERT INTO oauth_refresh_tokens(user_id, client_id, scopes, token, expires_at)
			SELECT id, 'client', '[]', 'refresh', now() FROM users;
		INSERT INTO oauth_access_tokens(user_id, client_id, scopes, token, expires_at)
			SELECT id, 'client', '[]', 'access', now() FROM users`)
	workspace := queryString(t, db, `SELECT id::text FROM workspaces`)
	migrateTo(t, dsn, 32)
	for _, query := range []string{
		"SELECT workspace_id::text FROM api_tokens",
		"SELECT reference_id FROM oauth_consents",
		"SELECT reference_id FROM oauth_refresh_tokens",
		"SELECT reference_id FROM oauth_access_tokens",
	} {
		if got := queryString(t, db, query); got != workspace {
			t.Errorf("%s = %q, want %q", query, got, workspace)
		}
	}
	migrateTo(t, dsn, 31)
	if got := queryString(t, db, "SELECT count(*)::text FROM oauth_consents WHERE reference_id IS NULL"); got != "1" {
		t.Error("downgrade did not restore the original consent")
	}
	migrateTo(t, dsn, 32)
	mustExec(t, db, "DELETE FROM workspaces")
	if got := queryString(t, db, "SELECT count(*)::text FROM api_tokens"); got != "0" {
		t.Error("deleting a workspace left an API token")
	}
}
