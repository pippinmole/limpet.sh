package sealed

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"testing"
)

func TestVectors(t *testing.T) {
	raw, err := os.ReadFile("../../../apps/web/src/lib/sealed.vectors.json")
	if err != nil {
		t.Fatal(err)
	}

	var vs []struct{ Key, Workspace, Plain, Sealed string }
	if err := json.Unmarshal(raw, &vs); err != nil {
		t.Fatal(err)
	}

	var none *Sealer
	if plain, err := none.Seal("plain", "w"); err != nil || plain != "plain" {
		t.Fatal(plain, err)
	}

	if plain, err := none.Open("plain", "w"); err != nil || plain != "plain" {
		t.Fatal(plain, err)
	}

	for _, v := range vs {
		if _, err := none.Open(v.Sealed, v.Workspace); err == nil || err.Error() != "LIMPET_SECRETS_KEY is not set" {
			t.Fatal(err)
		}

		s, err := New(v.Key, "")
		if err != nil {
			t.Fatal(err)
		}

		if p, err := s.Open(v.Sealed, v.Workspace); err != nil || p != v.Plain {
			t.Fatal(err)
		}

		if _, err := s.Open(v.Sealed, "other"); err == nil {
			t.Fatal("workspace mismatch accepted")
		}

		r, err := New(base64.StdEncoding.EncodeToString(make([]byte, 32)), v.Key)
		if err != nil {
			t.Fatal(err)
		}

		if p, err := r.Open(v.Sealed, v.Workspace); err != nil || p != v.Plain {
			t.Fatal(err)
		}
	}
}
