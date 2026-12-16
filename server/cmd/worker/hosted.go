package main

import "github.com/pippinmole/limpet.sh/server/internal/sealed"

func hostedProblems(hosted, allowPrivate bool, key string) []string {
	if !hosted {
		return nil
	}

	var problems []string

	sealer, err := sealed.New(key, "")
	if err != nil || sealer == nil {
		problems = append(problems, "Set LIMPET_SECRETS_KEY to a base64-encoded 32-byte key for hosted mode.")
	}

	if allowPrivate {
		problems = append(problems, "Turn off LIMPET_NOTIFY_ALLOW_PRIVATE_NETWORKS in hosted mode.")
	}

	return problems
}
