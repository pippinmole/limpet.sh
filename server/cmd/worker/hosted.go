package main

import "encoding/base64"

func hostedProblems(hosted, allowPrivate bool, key string) []string {
	if !hosted {
		return nil
	}
	var problems []string
	decoded, err := base64.StdEncoding.DecodeString(key)
	if err != nil || len(decoded) != 32 {
		problems = append(problems, "Set SW_SECRETS_KEY to a base64-encoded 32-byte key for hosted mode.")
	}
	if allowPrivate {
		problems = append(problems, "Turn off SW_NOTIFY_ALLOW_PRIVATE_NETWORKS in hosted mode.")
	}
	return problems
}
