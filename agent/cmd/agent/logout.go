package main

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/transport"
)

const logoutComplete = "Logged out. Credentials revoked and cleared."

const loginHint = "To log back in, open Limpets > Install a limpet in the dashboard, generate a new enrollment token, run sudo limpet up and paste the token."

func logout(client *transport.Client, path string, creds storedCredentials, localOnly bool) control.Response {
	if !localOnly {
		if err := client.Logout(creds.AgentID, creds.AgentSecret); err != nil {
			return control.Response{Error: "revocation unconfirmed. Credentials retained. Retry logout or revoke in the dashboard and run sudo limpet logout --local-only"}
		}
	}

	dir := filepath.Dir(path)
	if err := savePaused(dir, false); err != nil {
		return control.Response{Error: "cannot clear pause state. Check local storage and retry logout"}
	}

	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return control.Response{Error: "cannot clear local credentials. Check local storage and retry logout"}
	}

	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}

	if localOnly {
		return control.Response{State: "Logged out locally. The credential may still work. Revoke this agent in the dashboard."}
	}

	return control.Response{State: logoutComplete}
}
