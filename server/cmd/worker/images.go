package main

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/pippinmole/limpet.sh/server/internal/imagesbom"
	"github.com/pippinmole/limpet.sh/server/internal/imagescan"
	"github.com/pippinmole/limpet.sh/server/internal/jobs"
	"github.com/pippinmole/limpet.sh/server/internal/netguard"
	"github.com/pippinmole/limpet.sh/server/internal/registry"
	"github.com/pippinmole/limpet.sh/server/internal/store"
)

// registryUserAgent identifies registry requests (image SBOM attestations
// and image pulls).
const registryUserAgent = "limpet.sh-worker/1 (container image SBOM fetch; +https://limpet.sh)"

// imagesConfig reads the image_sbom / image_scan settings from the
// environment.
func imagesConfig() jobs.ImagesConfig {
	scan := imagescan.Config{
		Dir:                  envOr("LIMPET_IMAGE_SCAN_DIR", ""),
		MaxCompressedBytes:   int64(envInt("LIMPET_IMAGE_SCAN_MAX_COMPRESSED_BYTES", imagescan.DefaultMaxCompressedBytes)),
		MaxUncompressedBytes: int64(envInt("LIMPET_IMAGE_SCAN_MAX_UNCOMPRESSED_BYTES", imagescan.DefaultMaxUncompressedBytes)),
		Timeout:              envDuration("LIMPET_IMAGE_SCAN_TIMEOUT", imagescan.DefaultTimeout),
		CPUs:                 envInt("LIMPET_IMAGE_SCAN_CPUS", imagescan.DefaultCPUs),
		MemoryBytes:          int64(envInt("LIMPET_IMAGE_SCAN_MEMORY_BYTES", imagescan.DefaultMemoryBytes)),
	}

	return jobs.ImagesConfig{
		FetchEnabled:  envBool("LIMPET_IMAGE_FETCH_ENABLED", true),
		Workers:       envInt("LIMPET_IMAGE_JOB_WORKERS", jobs.DefaultImageWorkers),
		SweepInterval: envDuration("LIMPET_IMAGE_SBOM_SWEEP_INTERVAL", jobs.DefaultImageSweepInterval),
		Registry: registry.Config{
			Guard:             netguard.FromEnv(),
			UserAgent:         registryUserAgent,
			DockerHubUsername: envOr("LIMPET_DOCKERHUB_USERNAME", ""),
			DockerHubToken:    envOr("LIMPET_DOCKERHUB_TOKEN", ""),
			MaxBlobBytes:      int64(envInt("LIMPET_IMAGE_SBOM_MAX_BYTES", registry.DefaultMaxBlobBytes)),
			MaxManifestBytes:  int64(envInt("LIMPET_IMAGE_MANIFEST_MAX_BYTES", registry.DefaultMaxManifestBytes)),
			// One layer may take the whole image's wall clock.
			LayerTimeout: scan.Timeout,
		},
		Scan:        envBool("LIMPET_IMAGE_SCAN_ENABLED", true),
		Scanner:     scan,
		ScanWorkers: envInt("LIMPET_IMAGE_SCAN_WORKERS", jobs.DefaultImageScanWorkers),
	}
}

// runImageSBOM runs one image_sbom attempt (scan: one image_scan attempt)
// in the foreground and prints its outcome. Matching of newly interned
// versions is left to the running worker's matcher_sweep (there is no
// River client here), and a hand-over to the scan isn't queued: run
// `worker image-scan` for that.
func runImageSBOM(ctx context.Context, db *store.Store, cfg jobs.ImagesConfig, scan bool, args []string) error {
	cmd := "image-sbom"
	if scan {
		cmd = "image-scan"
	}

	if len(args) < 3 || len(args) > 4 {
		return fmt.Errorf("usage: worker %s <image_id> <os> <arch> [variant]", cmd)
	}

	key := store.ImageKey{ImageID: args[0], OS: args[1], Arch: args[2]}
	if len(args) == 4 {
		key.Variant = args[3]
	}

	f := &imagesbom.Fetcher{Store: db, Cfg: jobs.ImagesFetcherConfig(cfg)}

	run := f.Run
	if scan {
		run = f.Scan
	}

	out, err := run(ctx, key)
	if err != nil {
		return err
	}

	if out.Err != nil {
		fmt.Println("error:", out.Err)
	}

	b, _ := json.MarshalIndent(out, "", "  ")
	fmt.Println(string(b))

	return nil
}
