package jobs

import (
	"context"
	"log"
	"time"

	"github.com/riverqueue/river"

	"github.com/pippinmole/limpet.sh/server/internal/store"
)

// QueueMaintenance: small periodic housekeeping (credential_cleanup).
const QueueMaintenance = "maintenance"

// DefaultCleanupInterval is the credential_cleanup cadence.
const DefaultCleanupInterval = time.Hour

// CredentialCleanupArgs deletes expired enrollment tokens and clears
// expired post-rotation previous secrets (store.CleanupCredentials).
type CredentialCleanupArgs struct{}

func (CredentialCleanupArgs) Kind() string { return "credential_cleanup" }
func (CredentialCleanupArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueMaintenance, MaxAttempts: 3, UniqueOpts: uniqueWhileActive}
}

type CredentialCleanupWorker struct {
	river.WorkerDefaults[CredentialCleanupArgs]
	Store *store.Store
}

func (w *CredentialCleanupWorker) Timeout(*river.Job[CredentialCleanupArgs]) time.Duration {
	return 5 * time.Minute
}

func (w *CredentialCleanupWorker) Work(ctx context.Context, _ *river.Job[CredentialCleanupArgs]) error {
	r, err := w.Store.CleanupCredentials(ctx)
	if err != nil {
		return err
	}

	if r.EnrollmentTokens+r.PreviousSecrets > 0 {
		log.Printf("credential cleanup: %d expired enrollment tokens deleted, %d expired previous secrets cleared",
			r.EnrollmentTokens, r.PreviousSecrets)
	}

	return nil
}

// maintenanceJobs is the housekeeping schedule. It needs no network, so
// it runs regardless of Config.PeriodicSyncs.
func maintenanceJobs(cfg Config) []*river.PeriodicJob {
	if cfg.DisableMaintenanceSchedule {
		return nil
	}

	every := cfg.CleanupInterval
	if every <= 0 {
		every = DefaultCleanupInterval
	}

	periodic := []*river.PeriodicJob{
		river.NewPeriodicJob(river.PeriodicInterval(every),
			func() (river.JobArgs, *river.InsertOpts) { return CredentialCleanupArgs{}, nil },
			&river.PeriodicJobOpts{ID: "credential_cleanup", RunOnStart: true}),
	}
	if cfg.Hosted {
		periodic = append(periodic, river.NewPeriodicJob(river.PeriodicInterval(24*time.Hour),
			func() (river.JobArgs, *river.InsertOpts) { return UnverifiedSignupsArgs{}, nil },
			&river.PeriodicJobOpts{ID: "unverified_signups", RunOnStart: true}))
	}

	return periodic
}

// UnverifiedSignupsArgs removes abandoned accounts from open sign-up.
type UnverifiedSignupsArgs struct{}

func (UnverifiedSignupsArgs) Kind() string { return "unverified_signups" }
func (UnverifiedSignupsArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: QueueMaintenance, MaxAttempts: 3, UniqueOpts: uniqueWhileActive}
}

type UnverifiedSignupsWorker struct {
	river.WorkerDefaults[UnverifiedSignupsArgs]
	Store  *store.Store
	Hosted bool
}

func (w *UnverifiedSignupsWorker) Timeout(*river.Job[UnverifiedSignupsArgs]) time.Duration {
	return 5 * time.Minute
}

func (w *UnverifiedSignupsWorker) Work(ctx context.Context, _ *river.Job[UnverifiedSignupsArgs]) error {
	// A job that was already queued before switching modes must do nothing.
	if !w.Hosted {
		return nil
	}

	deleted, err := w.Store.DeleteUnverifiedSignups(ctx, 7*24*time.Hour)
	if deleted > 0 {
		log.Printf("unverified sign-up cleanup: %d expired accounts deleted", deleted)
	}

	return err
}
