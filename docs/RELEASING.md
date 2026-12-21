# Releasing

Choose [stable](#stable-release) or [release candidate](#release-candidate-rc), then pick one method.
Replace the example version with yours.

For a local preflight, append `--dry-run` to either Bash tag command, e.g.
`bash scripts/release.sh tag 0.4.0-rc.1 "$sha" --dry-run`.
It fetches `main`, checks the commit, tag availability and pins, then stops before signing or pushing.

The tag goes on the commit you name, which can be any commit on `main`. Later merges don't block a release
or end up in it.

After pushing the tag, watch [the release workflow](https://github.com/pippinmole/limpet.sh/actions/workflows/release.yml).
Approve the image jobs and then the binaries job if prompted. **Run workflow** only does a dry run.

## Stable release

**Merge only when ready to tag.** New installs can fail between merging the pin PR and publishing the release.

### Claude Code skill

1. Run `/release 0.4.0` to update the pins, run checks and open a PR.
2. Review and merge the PR once CI passes.
3. Run `/release tag 0.4.0` immediately. Claude pushes the tag, watches the
   workflow, verifies the artifacts and adds image digests to the release notes.

### Bash script

Start from a clean checkout with the dev tools installed and `gh` signed in.
Use Git Bash on Windows.

```sh
bash scripts/release.sh prepare 0.4.0
```

Review and merge the PR once CI passes. Replace `123` with the PR number.

```sh
sha=$(gh pr view 123 --json mergeCommit --jq '.mergeCommit.oid')
bash scripts/release.sh tag 0.4.0 "$sha"
```

Once published, run the following with Docker Buildx and cosign v3 installed.
Paste the printed digests into the GitHub release notes.

```sh
bash scripts/release.sh verify 0.4.0
```

### Manual release

From a clean checkout, prepare the pin PR.

```sh
git fetch origin main
git switch -c releases/0.4.0 origin/main
bash scripts/check-version-pins.sh --set 0.4.0
bash scripts/check-version-pins.sh 0.4.0
(cd apps/web && bun test src/lib/agent-image.test.ts)
git commit -am "chore(release): pin 0.4.0"
git push -u origin releases/0.4.0
gh pr create --base main --fill
```

Merge once CI passes, then check out the PR's merge commit. Replace `123` with the PR number.

```sh
git fetch origin main
git switch --detach "$(gh pr view 123 --json mergeCommit --jq '.mergeCommit.oid')"
git log -1 --oneline
bash scripts/check-version-pins.sh 0.4.0
```

```sh
git tag -a v0.4.0 -m "v0.4.0"
git push origin refs/tags/v0.4.0
```

[Verify the images](RELEASE-REFERENCE.md#verifying-an-image) and
[agent binaries](RELEASE-REFERENCE.md#verifying-an-agent-binary).
Add the three image digests from the run summary to the release notes.

### Stable smoke test

On a disposable Debian or Ubuntu VM with cosign v3, try both [README](../README.md) install commands.
Check the agent reports a verified signature and the platform prompts work in a terminal.

## Release candidate (RC)

An RC publishes signed images and binaries as a GitHub pre-release. Skip the pin PR.
Install defaults, `latest` and the minor version tag stay unchanged.

### Claude Code skill

Run `/release tag 0.4.0-rc.1` and confirm the reviewed commit on `main`.
Claude watches the run, verifies the artifacts and updates the release notes.

### Bash script

Fetch `main` and review the commit to tag, usually the tip.

```sh
git fetch origin main
sha=$(git rev-parse origin/main)
git show --stat "$sha"
```

```sh
bash scripts/release.sh tag 0.4.0-rc.1 "$sha"
```

After publication, run `bash scripts/release.sh verify 0.4.0-rc.1` with Docker Buildx and cosign v3.
Paste the printed digests into the pre-release notes.

### Manual release

From a clean checkout, review the commit and check that the existing stable pins agree.

```sh
git fetch origin main
git switch --detach origin/main
git log -1 --oneline
bash scripts/check-version-pins.sh
```

```sh
git tag -a v0.4.0-rc.1 -m "v0.4.0-rc.1"
git push origin refs/tags/v0.4.0-rc.1
```

[Verify the images](RELEASE-REFERENCE.md#verifying-an-image) and
[agent binaries](RELEASE-REFERENCE.md#verifying-an-agent-binary) using `0.4.0-rc.1`.
Add the three image digests from the run summary to the pre-release notes.

### RC smoke test

On a disposable Debian or Ubuntu VM with cosign v3, explicitly select the RC for both installs.
Set `LIMPET_SERVER` to the API URL and `LIMPET_TOKEN` to a one-time dashboard token before installing the agent.

```sh
base=https://raw.githubusercontent.com/pippinmole/limpet.sh/main/install
curl -fsSL "$base/platform.sh" | sudo sh -s -- --version 0.4.0-rc.1
curl -fsSL "$base/agent.sh" | sudo sh -s -- --version 0.4.0-rc.1 \
  --server "${LIMPET_SERVER:?}" --token "${LIMPET_TOKEN:?}"
```

Check the platform prompts and the agent signature. When ready to ship, follow the [stable release](#stable-release)
steps with `0.4.0`.

## Reference

[Failed releases](RELEASE-REFERENCE.md#failed-releases) · [Rollback](RELEASE-REFERENCE.md#rolling-back) ·
[Repository setup](RELEASE-REFERENCE.md#owner-checklist-account-settings-by-hand)
