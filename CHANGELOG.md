# Changelog

## 0.4.1

- `git sap new` starts faster on small repositories. Sap overlaps independent Git queries and can reuse a small index after verifying its contents against the commit. Git still creates the branch and registers the worktree. [See the timings and fallback cases](https://github.com/rtzll/sap/blob/v0.4.1/docs/benchmark.md#reusing-a-verified-index-on-small-repositories).
- Sap now asks Git to write files affected by `git replace`, even when the original file still matches the index. Prewarming pauses while replacement refs exist. If you used replacement refs while prewarming on an older version, run `git sap cool` after upgrading, even if you already removed the refs. Once the refs are gone, run `git sap warm <branch>` to resume prewarming.
- With a custom `GIT_REPLACE_REF_BASE`, Git handles ordinary checkouts. Sap stops operations that require copying, including `fork` and `new --include`.

## 0.4.0

- Save ignored build directories with `git config --local --add sap.include target`. `new`, `add` and `fork` use the saved list. Pass `--include` to replace it for one command or `--no-include` to skip it.
- Create several worktrees from one snapshot with `git sap fork -b try/one -b try/two`. Each starts with the same staged and unstaged changes. `--print-path` prints the paths in order after all succeed. If registration stops partway through, Sap keeps and lists completed worktrees.
- Run `git sap stats` to see logical size, disk allocation, private bytes and shared references across APFS worktrees, including ignored builds. Sap counts hard links once and reports allocation it can’t classify separately.
- On case-sensitive volumes with `core.ignorecase=false`, Sap now accepts a new worktree path that differs only by case from a live worktree.

## 0.3.2

- `git sap new` and `fork` reject paths such as `../missing/../existing` before Git can overwrite files. They also check for stale or locked worktree registrations before creating or resetting a branch.
- `--include` rechecks ignore rules and the source index just before registration. If the copied folder could become untracked in the new worktree, Sap stops.
- Keep sharing files with separate work and personal Git identities. Sap checks branch and Git-directory `includeIf` rules, even inactive ones. If settings could change checkout behavior, `new` lets Git handle the checkout so it applies the right line endings and hooks. `fork`, `--include` and `warm` stop when Sap can’t verify the settings.
- Sap respects Git’s `--end-of-options` and option values. You can use a name like `--print-path` as a literal folder name or lock reason.
- `git sap doctor` distinguishes disabled prewarming from missing Git support and reports hook conflicts. `git sap cool` preserves your explicit `hook.sap-prewarm.enabled` setting, and `warm` works again with `enabled=yes`.

## 0.3.1

- `git sap new` shares files with more Git options, including `-B`, `--track` and `--lock`. You can put the folder before or after `-b`.
- Keep sharing files when an absolute `core.hooksPath` has no `post-checkout` hook or the hook is a regular file without execute permission. Sap checks again before registering the worktree.
- `git sap doctor` explains when submodules or checkout filters at `HEAD` require Git. It exits with status 1 if it finds either or cannot inspect `HEAD`, including on Git versions without `git check-attr --source`. It reports prewarming problems separately.
- Find staging directories left by interrupted checkouts with `git sap doctor`. Inspect them before removing anything: they may hold the only copy of unfinished work.
- `new` and `fork` accept `--include ./target`. In `git sap warm`, you can put `--slots=4` before or after the branch. Bash and Zsh complete branch names in either position.
- If Sap cannot infer a folder in a bare repository, it now explains how to find a linked worktree.

## 0.3.0

- Run `git sap fork -b try/one` to start a new branch at `HEAD` with your unfinished work. Staged and unstaged changes stay separate, even in a partially staged file. Pause edits, staging and builds until the fork finishes.
- Add `--untracked` to copy non-ignored untracked files or `--include target` to reuse an ignored build directory. Check for secrets first.
- Speed up `fork` and `--include` by reading metadata in batches and cloning eligible directories in one APFS call. Sap checks each copied directory and asks Git to verify the new index and worktree registration.

## 0.2.2

- Add `git sap --version`, `git sap doctor` and `--print-path` for scripting worktree creation.
- Install a manual for `git sap --help` and `git help sap`, plus Bash and Zsh completions.
- Keep prewarming active across Homebrew upgrades and cleanup. If you previously ran `warm` with a manually installed binary, run `git sap cool` and enable it again after switching.
- Package a prebuilt executable for Apple Silicon Macs running macOS 15 or later.

## 0.2.1

- Speed up `--include` for directories of build artifacts.
- Coordinate simultaneous worktree registrations and recheck competing paths, symlinks, branch names and starting revisions before registration.

## 0.2.0

- Support multiple prewarmed spares for simultaneous checkouts.
- Reuse matching files from a worktree at the requested revision.
