# Packaging Sap

The macOS package contains `git-sap`, its manual, Bash and Zsh completions and license notices. The binary targets macOS 15+ on Apple Silicon. It links only system libraries and carries the linker's ad hoc signature. It has no Developer ID signature or Apple notarization.

## Check a candidate

1. Update `version` in `package.blood` and `VERSION` in `src/cli/main.blood` together in a dedicated commit. The integration suite and packager check that they match. Record user-facing changes in the [changelog](../CHANGELOG.md).
2. In a clean checkout, run `just check`, `just stress 731` and `just package`. The packager needs Python 3.9+, Xcode Command Line Tools and network access to fetch two checksum-pinned license notices for the Blood toolchain. Review those files and digests when updating Blood.
3. Check `dist/SHA256SUMS` and the matching `dist/git-sap-<version>-macos-arm64.tar.gz`. The compressed budget is 1 MiB. The [archive test](../scripts/test-package.sh) checks the exact binary, manual, completions, diagnostics, explicit and saved includes, batch forks and disk usage.

The [Test workflow](../.github/workflows/test.yml) packages the binary that passed integration tests. Successful builds on `main` retain the archive and checksum as `git-sap-macos-arm64-<commit>` for 14 days. The workflow has read-only repository access. It never creates a tag, a release or a tap commit.

## Publish an approved version

Pushing a new `vMAJOR.MINOR.PATCH` tag starts [Release](../.github/workflows/release.yml). Only tag a reviewed commit that has passed CI on `main`. For example, after preparing 0.2.3:

```sh
git fetch origin main
git show --stat origin/main
git tag -a v0.2.3 origin/main -m 'Sap 0.2.3'
git push origin refs/tags/v0.2.3
```

1. Release checks that the tagged commit is on `main`, the version matches `package.blood` and the changelog has exactly one entry for it. It accepts stable versions only.
2. The same Test workflow runs on the tagged commit, including the macOS integration suite and archive checks. Release downloads this run's artifact. The release step checks the tag again, verifies the checksum and checks the proposed formula update.
3. Only the publish job has `contents: write` in Sap. It uses GitHub's short-lived token to publish the archive and `SHA256SUMS` with the changelog entry as release notes. It downloads both files anonymously and compares them byte for byte with the tested files.
4. The Homebrew job updates just the URL and SHA-256 in [`git-sap.rb`](https://github.com/rtzll/homebrew-tap/blob/main/git-sap.rb) and pushes a commit to the tap. The tap runs [Test git-sap](https://github.com/rtzll/homebrew-tap/actions/workflows/git-sap.yml) on that push. Check **both** workflows before announcing the release.

The tap job uses the `HOMEBREW_TAP_SSH_KEY` secret in Sap's `homebrew-tap` environment. Allow only **tags** matching `v*.*.*` in that environment. The matching write deploy key belongs to `rtzll/homebrew-tap` and can write any file there. Treat permission to push Sap release tags or change the workflow as release authority. For rotation, install a fresh write deploy key on the tap, replace the environment secret with its private key and remove the previous deploy key. Never check either private key into Git.

### Recover a failed run

Use **Re-run failed jobs** in the original run. If a release already exists, the workflow checks its downloads and leaves them in place. The tap update skips an identical formula and rejects downgrades and changed checksums for the same version. A simultaneous tap commit can cause the push to fail; retry the failed job so it starts from the new tip. Never move a published tag or replace release assets. Ship a new patch version if the binary needs fixing.

## Check the public install

With a fresh Homebrew installation:

```sh
brew install rtzll/tap/git-sap
brew style rtzll/tap/git-sap
brew audit --strict --formula rtzll/tap/git-sap
brew test rtzll/tap/git-sap
git sap --version
git sap --help
```

For upgrades, start with the previous formula and run `git sap warm main` in a disposable repository with at least one tracked file. Upgrade, clean up the old keg, commit a change to `main` and verify `git sap doctor` reports a ready spare at the new tip. Run `git sap cool` before uninstalling. Confirm the worktree remains usable with Git. After publishing the tap, repeat the fresh install from the public formula.
