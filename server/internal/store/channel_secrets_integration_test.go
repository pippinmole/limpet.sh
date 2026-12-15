package store

import (
	"encoding/base64"
	"strings"
	"testing"

	"github.com/pippinmole/upkeep.sh/server/internal/notify"
	"github.com/pippinmole/upkeep.sh/server/internal/sealed"
)

func TestChannelSecretRotation(t *testing.T) {
	f := newAgentFixture(t)
	ctx := t.Context()

	var delivery string

	err := f.s.Pool.QueryRow(ctx, `
 WITH c AS(INSERT INTO notification_channels(workspace_id,name,type,config,secrets)
 VALUES ($1,'channel','webhook','{"url":"endpoint"}','{"secret":"test"}') RETURNING id),
 n AS(INSERT INTO notifications(workspace_id,kind) VALUES($1,'test') RETURNING id)
 INSERT INTO notification_deliveries(workspace_id,channel_id,notification_id,channel_type,channel_name)
 SELECT $1,c.id,n.id,'webhook','channel' FROM c,n RETURNING id`, f.workspaceID).Scan(&delivery)
	if err != nil {
		t.Fatal(err)
	}

	specs := []notify.Spec{{Type: "webhook", Fields: []notify.Field{{Key: "url", Sealed: true}}}}
	key := base64.StdEncoding.EncodeToString(make([]byte, 32))

	next := base64.StdEncoding.EncodeToString([]byte(strings.Repeat("x", 32)))
	for _, pair := range [][2]string{{key, ""}, {next, key}, {next, ""}} {
		keys, err := sealed.New(pair[0], pair[1])
		if err != nil {
			t.Fatal(err)
		}

		if err := f.s.configureChannelSecrets(ctx, keys, specs, &f.workspaceID); err != nil {
			t.Fatal(err)
		}

		var encrypted bool
		if err := f.s.Pool.QueryRow(ctx, "SELECT config->>'url' LIKE 'sealed:v1:%' AND secrets->>'secret' LIKE 'sealed:v1:%' FROM notification_channels WHERE workspace_id=$1", f.workspaceID).Scan(&encrypted); err != nil || !encrypted {
			t.Fatalf("not encrypted: %v", err)
		}

		d, err := f.s.LoadDelivery(ctx, delivery)
		if err != nil || d.Config["secret"] != "test" || d.Config["url"] != "endpoint" {
			t.Fatalf("delivery did not decrypt: %v", err)
		}
	}
}
