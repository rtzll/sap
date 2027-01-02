# Developing Sap

[Build on macOS](../README.md#build-on-macos) · [Prewarming](#prewarming) · [Safety limits](#safety-limits) · [Profile a checkout](#profile-a-checkout) · [Tests](#test) · [Benchmarks](benchmark.md)

## Build locally

From `sap/` with the [macOS build tools](../README.md#build-on-macos):

```sh
blood pkg fetch
blood build --release -o git-sap
export PATH="$PWD:$PATH"
git sap -h
```

The first build needs network access to fetch Blood’s `verify` package. Rebuild `git-sap` after changing the source.

### Shell completions

Homebrew installs completion files in its `share` directory. For Zsh, put `$(brew --prefix)/share/zsh/site-functions` in `fpath` before running `compinit`. Homebrew's `shellenv` normally handles this. For Bash, enable Git's completion and `bash-completion` to load Sap on demand.

For `just install`, the default prefix is `~/.local`. In Zsh, add `fpath=("$HOME/.local/share/zsh/site-functions" $fpath)` before `compinit`. In Bash, source `~/.local/share/bash-completion/completions/git-sap` after Git's completion. Restart the shell after setup.

### Scripting and diagnostics

`git sap new`, `git sap add` and `git sap fork` accept `--print-path` with the checkout forms in `git sap -h`. The flag reserves stdout for one absolute path per line, in branch order. Check for exit status zero before using the paths. Git and hook output on stdout is suppressed, and diagnostics on stderr remain visible. Sap rejects paths with line breaks and options for which it cannot determine the destination.

`git sap doctor` reports the Git and Sap versions, the worktree's filesystem and whether its Git directory shares the volume. It checks named hook support and counts spares marked ready for the watched branch tip. A checkout validates the spare again. Optional prewarming can be unavailable while regular checkouts still work.

Doctor checks the paths and attributes at `HEAD` without changing the index or running a checkout. If a submodule, checkout filter or Git setting sends `git sap new` to Git, doctor reports the reason and exits with status 1. It also exits with status 1 if it cannot inspect the repository, including when Git lacks `git check-attr --source`. That option is needed only for the diagnostic.

### Disk usage

`git sap stats` reads `git worktree list --porcelain -z`. It skips bare entries and reports missing registrations separately. It checks each root against the common Git directory and walks real directories without following symlinks or crossing mount points. Nested worktrees count once. The scan includes ignored and untracked regular files, excludes `.git` entries and the common Git directory, and counts hard links once by device and inode. It reads metadata only. For consistent measurements, pause edits and builds during the scan.

The APFS query requests `ATTR_FILE_DATALENGTH`, `ATTR_FILE_ALLOCSIZE`, `ATTR_FILE_DATAALLOCSIZE` and `ATTR_CMNEXT_PRIVATESIZE` in batches. File lengths may be smaller than allocation due to block rounding, or larger for sparse files. Sap compares private bytes with data fork allocation. Resource forks, compressed files and inconsistent private sizes appear under `Sharing unknown`. The remaining allocation after subtracting unknown and private bytes counts shared references across files, including sharing with external clones and snapshots. APFS doesn't expose a count of distinct shared blocks here. The [checkout benchmarks](benchmark.md#disk-space) also count worktree administration files, which `stats` excludes.

With `--separate-git-dir` or a submodule, run `stats` from the main worktree so Sap can identify it. An unreadable directory, an unsupported path or a worktree replaced with an unrelated directory stops the scan without printing partial totals.

## Design principle

**Maximize performance while preserving the Git semantics users depend on.** Git is the reference for correctness. Sap gets to choose the fastest safe implementation.

For a clean `new`, compare the result with `git worktree add`: file contents and permissions, the index, branch and upstream, worktree registration and hook effects. A clean `git status` alone can miss a difference in line endings. If Sap can’t verify a clean checkout before registration, it [leaves the checkout to Git](#when-sap-uses-git).

For behavior specific to Sap, test the promise each command makes. `fork` keeps staged and unstaged edits separate. `--include` keeps copied builds ignored. Sap can also stop earlier than Git to protect existing work, such as refusing to reset a branch when the destination is already occupied.

When proposing an optimization, show both the [correctness checks](#test) and the [benchmark](benchmark.md). Include the first `git status` in checkout timings so moving work to the next command shows up in the result.

## How Sap creates a worktree

Suppose you’ve edited `README.md` and left a large `assets` folder untouched. A new worktree needs the committed README and an independent copy of the assets. Git supplies the README. APFS lets both copies of the assets use the same disk blocks until someone writes to them.

When you start from another revision (for example, `--from main`), Sap can borrow tracked files from a registered worktree already at that commit on the same volume. It still verifies each clone. Local edits stay in their own worktree, and `--include` always copies from the worktree where you invoked Sap.

1. **Read the commit.** Git resolves the start point (default `HEAD`). For ordinary checkouts at `HEAD`, Sap can build a [private index](../src/checkout/tree.blood) from the source’s v2 entries if their paths, modes and blob IDs reproduce Git’s root tree ID. Sap checks the checksum and ordering, drops cached metadata and extensions, and rechecks the tree and absence of replacement refs under the registration lock. Staged edits, unsupported indexes and uncertain results use Git’s `read-tree` instead. Indexes over 128 KiB also use `read-tree` to retain Git’s cached subtrees for later status calls. Set `SAP_NO_INDEX_REUSE=1` to force `read-tree` and `check-attr`. Sap leaves the source index untouched.

   A tree match alone cannot tell whether Git would accept the paths today. For example, a file named `git~1` may have been committed with `core.protectNTFS` off. Sap uses `read-tree` for potential aliases of protected paths. Sap normally requests a v2 private index even when `index.version` is configured. An explicit `GIT_INDEX_VERSION` disables reuse. With `GIT_INDEX_VERSION=4` and no prewarmed spare, Git handles the whole checkout.

   For a verified inventory without `.gitattributes`, Sap checks Git’s system attributes path, the user’s default attributes path, `info/attributes` and configuration overrides. Any possible source of attributes or an inconclusive check requires `git check-attr --cached`. Only the standard Homebrew layouts qualify: Apple Git can read Xcode attributes outside the path reported by `git var GIT_ATTR_SYSTEM`. If Sap skipped `check-attr`, it rechecks the external files and overrides before registration.
2. **Prepare the directories.** Sap [splits large trees across workers](../src/checkout/plan.blood). A subtree with at least four eligible files can use one [`fclonefileat`](../src/checkout/darwin.blood) call. Sap checks exact names and types at every level before and after cloning. If an extra entry prevents a directory clone, Sap tries the subdirectories independently. It clones other files individually from open descriptors and never follows symlinks to find a source file.
3. **Verify the bytes.** [Blood workers](../src/checkout/checkout.blood) take the next file as they finish. Each worker reads the private clone in chunks of up to 256 KiB and [computes its Git blob ID](../src/checkout/blob.blood) with Blood’s `std.crypto.Sha1` or `std.crypto.Sha256`, depending on the repository’s object format. It compares the digest with the index and checks that the file stayed unchanged. Git writes missing files, mismatches, symlinks, `.gitattributes` and paths that need special checkout conversions.
4. **Update the index.** Once workers finish, Sap records timestamps and file identity for verified clones. Git records the same information for files it writes with `checkout-index -u`. If all entries are ready, Sap computes the index checksum itself. A timestamp outside Git’s range or a possible LF conversion triggers a full Git refresh. When Sap reused the inventory and cloned every file without a refresh, it reads back the private index, compares every byte and recomputes the tree ID. During the locked revision check, Git resolves the pinned commit’s tree and each nested tree. For more than 64 subtrees or any index Git wrote, Sap uses `git diff-index` for the final comparison.
5. **Register the worktree.** Git runs `worktree add --no-checkout`. Sap [checks the registration and `HEAD`](../src/cli/worktree.blood), takes the index lock and moves top-level entries into place. It rechecks lock ownership before moving the index last. Exclusive renames prevent Sap from overwriting files another process created.

LF normalization requires a carriage return. Workers look for one while hashing. For `text=auto`, a NUL in the first chunk containing a carriage return identifies binary data and avoids a second read. Otherwise Git checks the conversion. Explicit `text` keeps the check even with a NUL; `-text` and `binary` disable normalization even with an inherited `eol=lf`.

### Forking unfinished work

```sh
git sap fork -b try/search                       # new sibling at HEAD
git sap fork -b try/index ../index --include target
git sap fork --detach ../scratch --untracked
```

Each invocation copies the worktree you ran it from. `-b` creates a fresh branch and uses the same folder naming as `new`. `--detach` (or `-d`) requires a path. Choose a new folder outside the source and Git directories on the same APFS volume. `--from`, other start points, existing branches and prewarmed spares don't apply.

For several agents, run `git sap fork -b try/one -b try/two -b try/three`. Sap checks the names and sibling paths first, prepares the index, working files and selected builds once, then clones the private tree and index for the other branches. Sap rechecks the source files and index under the lock before the first registration. Later edits leave those copies alone. Sap still checks HEAD, configuration, hooks, ignore rules and the destination before each registration.

A late failure stops the batch and lists completed worktrees on stderr. Sap discards unused copies and keeps any uncertain installation for inspection. Git may have created a branch before failing. Inspect `git branch`, `git sap list` and any reported stage before retrying.

1. **Staged changes.** [Fork preparation](../src/checkout/fork.blood) asks Git for the paths, modes and object IDs in the current index. Sap writes a [private v2 index](../src/checkout/index.blood) with empty stat fields while it clones the working files. It hands records the writer cannot encode to `git update-index --index-info`. Git reads the private index back, checks attributes and local blob availability, and compares both cached diffs with intent-to-add entries hidden. These checks use an empty private worktree so Git never sees a partial copy. Sap never stages working bytes, runs a stash or creates a commit.
2. **Working files.** Sap can clone an entire directory if it contains at least four selected regular files and every entry at every level matches the selected paths and metadata. One extra file, even an ignored one, rules out that directory. Sap then tries its children independently and clones remaining files from open descriptors. This preserves further edits to staged files, including binary files and executable-bit changes. It recreates direct relative symlinks and leaves deleted files absent. Empty directories are omitted. Directories use the source permissions subject to your umask.
3. **Optional files.** `--untracked` adds the files from `git ls-files --others --exclude-standard` and leaves them untracked. This includes a file kept on disk after `git rm --cached`. Check that list for secrets. Ignored builds require [explicit directory selection](#including-ignored-directories). Git may remove ignored files when deleting the worktree.
4. **Registration.** After waiting for other adds, Sap checks the selected paths, file metadata, source index, destination and `HEAD` again. It passes the verified commit ID to Git and uses the same exclusive installation as `new`. Git history and refs are shared. Each checkout has its own files and index. In-progress Git operations such as a merge or rebase stay in the source.

**Pause edits, builds and staging until all forks finish.** The checks can catch concurrent changes, but a writer can race the last check. Multiple invocations take separate snapshots. Wait for a successful exit before starting work in a copy.

Fork requires a committed `HEAD`, a readable index, Git with `--no-lazy-fetch` support and a configuration Sap can handle locally. It stops on conflicts, intent-to-add, skip-worktree or assume-unchanged entries, submodules, sparse checkouts, unsupported hooks or filters, unsafe paths, indirect or escaping links, non-UTF-8 paths, special files and unsupported metadata. A direct relative link may dangle if its target was deleted or left out. A file replaced by a directory, or a filename whose spelling differs from the index on a case-insensitive volume, can also stop the copy. Sap never substitutes a clean checkout. See [recovery](#if-creation-stops) if registration already started.

### Simultaneous checkouts

Git can discover another worktree while its `commondir` file is still empty. A second `git worktree add` can then fail after creating its branch. Sap coordinates adds with an advisory lock on the common Git directory, shared by linked worktrees. It prepares files in parallel, waits before the final revision and hook checks, and releases the lock when Git exits, before installing files. When Sap delegates the entire checkout to Git, it holds the lock for that command.

`SAP_TRACE=1` reports a wait. Interrupting a waiting add discards its private stage. A synchronous Git hook can call Sap again in the same repository: the Git child inherits a repository-specific `SAP_REGISTERING_*` variable identifying the waiting parent. Preserve that variable in synchronous hooks and avoid launching parallel adds inside them. Direct Git commands and older Sap binaries do not take the lock.

## When Sap uses Git

`git sap new -b feature/auth` picks a folder beside the checkout root, even if you run it from a subdirectory. Slashes become hyphens, so `feature/auth` and `feature-auth` pick the same folder. If it already exists, Sap stops before creating the branch. To choose another folder, use `git sap new -b feature/auth ../auth`.

Use `--from` with `-b` to choose a start point and let Sap name the folder. From the root of `orchard`, either command creates the same new worktree:

```sh
git sap new -b fix/ui --from main
git sap new -b fix/ui ../orchard-fix-ui main
```

Sap accepts the folder before or after `-b`, as Git does, and shares files with `-B`, `--track`, `--no-track`, `--lock` and `--quiet` too. With an explicit folder, Git’s argument order applies: `git sap new -b fix/ui main` creates a folder called `main` and starts at `HEAD`. Both `new` and `add` accept `--from <start-point>` or `--from=<start-point>` once, without a path. You can combine either form with `--include`.

For sharing, choose a **new folder on the same APFS volume**. For example, `git sap new -b feature/ui --from origin/main` starts at your local `origin/main` without fetching. Sap looks for matching files in the worktree you ran it from. It passes `origin/main` through to Git so your usual branch tracking settings apply.

Sap rechecks the start point just before registration, including the default `HEAD`. With only a path, it also checks whether a branch named after the folder has appeared. If the branch exists, a name is ambiguous or the revision has moved, Sap hands the original request to `git worktree add`. Git also handles existing empty destinations, sparse checkouts, submodules, custom filters, active post-checkout hooks and some Git settings. With [`--include`](#including-ignored-directories), Sap stops instead of falling back to Git.

Sap checks the default hooks directory or an absolute `core.hooksPath` before preparation and again before registration. Sharing still works if `post-checkout` is missing or is a regular file without execute permission. Git handles relative hook paths, symlink hooks, named post-checkout hooks and any hook the checkout itself could create. Sap ignores a leftover `config.worktree` file when `extensions.worktreeConfig` is off.

Sap uses the last value of `core.autocrlf`, `core.eol`, `core.sparseCheckout` and `worktree.guessRemote`. For example, a repository can turn off a global `core.autocrlf` setting and still share files.

With `git replace`, the index can retain a blob’s original ID even though Git checks out different bytes. Sap asks Git to read the tree and write all paths that reference a replaced blob. It checks the replacement refs again under the registration lock. While replacement refs exist, Sap skips prewarming and discards any spare it claims. If you used replacement refs while prewarming before 0.4.1, run `git sap cool` after upgrading, even if you already removed the refs. Once the refs are gone, run `git sap warm <branch>` to resume prewarming. With a custom `GIT_REPLACE_REF_BASE`, Git handles ordinary checkouts; operations that require Sap’s copying stop.

You can keep separate work and personal identities with `includeIf`. For `onbranch`, `gitdir` and `gitdir/i` rules, Sap checks the included files even when a rule is inactive in the source. It allows sharing when those files set only `user.name`, `user.email` or `user.signingKey`. Git decides which identity applies in each worktree.

Sap checks up to 16 such rules. Each target must be a readable, regular UTF-8 file of at most 8 KiB. Sap resolves absolute paths, `~/` and paths relative to the declaring file. It asks Git to parse the contents without following nested includes. Before registration it reads the files again under the lock. Only byte-identical contents can reuse a parse from the same checkout.

Other settings, nested includes, symlink targets and files Sap cannot verify send a clean `new` to Git. `fork`, `--include` and prewarming stop. Unconditional includes and `hasconfig:remote.*.url` rules using shared remote URLs still follow the usual checkout checks. Run `git sap doctor` to see which rule caused a fallback.

To see how many files Sap cloned or why it used Git, run `SAP_TRACE=1 git sap new --detach ../scratch`.

## Including ignored directories

Save defaults with `git config --local --add sap.include target`. Sap reads direct entries from the shared repository config, ignoring system, global, included, worktree-specific and command-line values. Repeating the same directory is harmless. Sap checks the saved list again before registration. Like explicit includes, defaults require sharing: a missing build or a checkout that would otherwise fall back to Git stops the command. Use `--no-include` to skip defaults, pass `--include` to replace the entire list once, or clear it with `git config --local --unset-all sap.include`.

```sh
git sap new -b fix/ui ../ui origin/main --include node_modules
git sap new --detach ../scratch --include web/node_modules --include api/node_modules
```

Each `--include` selects one literal directory relative to the current worktree’s root, even from a subdirectory. Choose non-overlapping directories and a destination outside them. Both the current worktree and the new checkout must ignore each directory itself. A rule like `cache/*` that only ignores its contents is insufficient.

Sap scans the selected folders while Git runs three checks in parallel: `check-ignore` in the source and staged checkout and `ls-files` in the source. Even identical `.gitignore` files can give different results if `core.excludesFile` points to a relative path. Copying begins only after all three checks succeed. Sap repeats the checks under the registration lock. Tracked files inside the selection, including staged additions, stop the checkout. Both `new` and `fork` stop if conditional Git configuration could change the destination’s ignore rules.

**Check the source first.** The first example checks out tracked files from `origin/main` and copies `node_modules` from your current worktree. That directory can contain local secrets or dependencies that don’t match the target commit. Sap runs no installer and checks no dependency versions. Use a clean install if you’re unsure. Generated files with embedded absolute paths can still refer to the original checkout.

Sap [clones the selected files](../src/checkout/include.blood) into private staging before registration. Regular files get independent APFS clones, including separate copies of hard-linked files. Relative symlinks such as `.bin/tsc` must point directly to an existing entry inside the same selected directory. Links to other workspaces, absolute links, symlink chains, nested `.git` entries, special files and unsupported metadata such as custom file attributes stop the checkout. Directory permissions are subject to your umask.

For example, `--include target` can clone `target/debug` and all its subdirectories in one APFS call. Sap reads metadata in batches with `getattrlistbulk`. A subtree needs at least four regular files, no symlinks and compatible permissions and metadata throughout. If a folder is ineligible, Sap tries its children independently. It verifies each cloned directory’s exact names and types, plus file sizes, modification times, permissions, extended attributes and independent file identities. A failed verification stops creation. `SAP_TRACE=1` reports how many working files and included files used directory clones separately. `SAP_NO_BULK=1` disables both.

Finish installs and builds before starting Sap. It rechecks source metadata after copying, but a directory can change between checks. With prewarming, only tracked files come from the spare. Sap always reads included directories from the invoking worktree at creation time. They stay ignored: Git can delete them when removing the worktree, even if you changed them.

With `--include`, Sap rechecks the start point after copying, even for `HEAD`. If the commit changed or preparation failed, Sap reports the problem and stops before asking Git to create a branch. The [same recovery steps](#if-creation-stops) apply once registration begins.

## Prewarming

**Prewarming trades CPU time and disk space for a shorter wait at `git sap new`.** It’s off by default. Ordinary use creates no pool, installs no hook and starts no refill worker.

```sh
git sap warm main                      # prepare one private checkout of local main
git sap new -b fix/search --from main  # use it even while working on a different branch
git sap cool                           # remove the hook and unused spares
```

`warm` accepts any existing local branch and waits for initial preparation. It requires Git with named hook support (`git hook list`, introduced in [Git 2.54](https://github.com/git/git/blob/v2.54.0/Documentation/RelNotes/2.54.0.adoc)).

`git sap doctor` reports disabled hook settings separately from missing Git support. An explicit `hook.sap-prewarm.enabled=yes` survives `cool` and lets you run `warm` again. A false value keeps prewarming off. For a conflicting or edited hook, inspect `git config --show-origin --get-regexp '^hook\.sap-prewarm\.'` before changing anything.

`--slots <n>` or `--slots=<n>` accepts a positive integer, before or after the branch, and defaults to one. For example, `git sap warm main --slots 8` keeps eight spares for agents that start together. Run `git sap cool` before changing the count or branch.

Choose the count based on how many checkouts you need at once. Sap prepares each spare independently, one at a time, so an edit in one spare cannot spread to another. Larger pools take more disk space and more time to build. Each update to the watched branch can require rebuilding the entire pool.

### When it saves time

The benefit depends on what happens between checkouts. If you pull changes, review a diff and then start an agent, Sap can prepare the new commit while you read. If you run `git sap new` immediately after the pull, the spare may still be rebuilding. Each ready slot serves one agent. Extra agents start ordinary checkouts immediately.

In one local run on an M1 Pro with [Pulumi’s docs](https://github.com/pulumi/docs/tree/430261138aa08539cd598b9269bfe8f82fd49b78), an ordinary checkout took **1.52 s**. `warm` spent **1.49 s** preparing the spare. The next checkout took **0.24 s**. After a local commit, the background refresh took **3.85 s** and the next checkout took **0.28 s**.

These are individual observations. Checkout times include the first `git status --porcelain --untracked-files=no` and exclude time spent preparing a spare. The [Git, Twig and Sap comparison](benchmark.md) uses full checkouts without prewarming.

### What runs in the background

Sap checks for named hook support with `git hook list` (tested with Git 2.98.0). It registers [one named `reference-transaction` hook](../src/prewarm/warm.blood) as `hook.sap-prewarm` in local Git configuration. It leaves files in `.git/hooks` alone and refuses a name collision. The hook records the executable’s absolute path. Git invokes a short shell check on reference updates, including unrelated ones. Only a **committed** update to the selected `refs/heads/…` launches Sap. A fetch that only advances `origin/main` leaves the spare alone. The hook exits successfully even if the executable is missing or fails.

After an update or a successful matching checkout, a [short-lived worker](../src/prewarm/pool.blood) checks the latest local branch tip and prepares any missing replacement. It uses up to two Blood threads and exits when it finishes. Refills take a repository lock and recheck the branch before publishing. `new` never waits for the lock.

Git can advance the branch between that check and publication. A reader checks the requested commit again inside its private stage. The next refill replaces stale slots. A failed Git lookup leaves the spares alone unless Git confirms the branch is gone.

When a spare supplies a detached worktree or a new, unrelated branch, Sap already schedules the refill itself. If Git lists only Sap’s original, unmodified reference hook, Sap skips that hook for the registration command alone. If another named or traditional reference hook is present, or either check fails, Git runs with its usual configuration. This preserves the settings seen by Git commands inside user hooks.

Sap asks Git about hooks while it validates a claimed spare. With `--include`, it waits until copying finishes. Before registration, Sap discards the result if the repository’s config file changed or a traditional reference hook appeared. Keep Git configuration and hooks stable during creation: these checks cannot lock global or included configuration files.

### Storage and safety

The private spare lives in `sap-pool-v1` under Git’s common directory, shared by linked worktrees. It has its own files and index and stays out of `git worktree list`. APFS shares unchanged file data; directory metadata, the index and files written by Git still cost space. A valid spare has no time limit. `new` can use it only when the requested commit, selected branch tip and spare all agree.

`new` claims a matching spare by exclusive rename into its private stage. Sap checks the directory, current umask and saved index fingerprint. It then [runs three checks concurrently](../src/prewarm/spare.blood): compare the checkout attributes with those saved at preparation, ask Git to compare the index with the requested commit, and inspect every file and ancestor. Local attributes and replacement refs can change even when the branch tip stays put.

The file checks use APFS identity, type, permissions, size, nanosecond modification and change times, and link counts. This catches extra entries even in ignored directories. For 512 or more paths, Sap splits the sorted index into up to four ranges and combines their metadata in index order. This produces the same fingerprint as the single pass used during preparation. The checks rely on private storage in a trusted local repository; they don’t rehash each file’s contents. A missing or rejected spare takes the ordinary preparation path. Registration and installation use the same safeguards either way.

### Turning it off

`git sap cool` waits for any active refill, removes Sap’s local hook and discards unused private stages. It leaves registered worktrees and branches alone. Run it before changing the watched branch, changing the slot count or moving the executable. Use `SAP_NO_POOL=1` to bypass prewarming for one invocation.

Homebrew hooks use the stable `opt/git-sap/bin/git-sap` path after verifying that it resolves to the running executable. Upgrading and cleaning up old kegs keeps the hook working. When switching installations, run `git sap cool` and then `git sap warm <branch>` with the new executable. If the hook was edited, inspect `git config --local --get-regexp '^hook\.sap-prewarm\.'` before making any changes. Sap leaves modified hooks alone.

## Safety limits

Sap targets trusted local repositories on Apple Silicon Macs. It uses copy-on-write clones, so the two checkouts have distinct files. No background service or persistent cache is required.

- **Git compatibility.** Sap [delegates unsupported clean checkouts to Git](#when-sap-uses-git) unless you requested `--include`. `fork` always stops on unsupported configurations. When Sap handles the checkout itself, it omits the initial reset reflog entry and `ORIG_HEAD`.
- **Directory cloning.** Apple’s `clonefile(2)` manual discourages directory cloning. Sap limits it to checked trees of directories and regular files and abandons the stage if the copy fails validation. Set `SAP_NO_BULK=1` to disable directory cloning and bypass the pool.
- **Object IDs.** In SHA-1 repositories, Sap computes standard Git blob and tree IDs without Git’s optional SHA1DC collision detection. Set `SAP_NO_CLONE=1` to let Git handle the entire checkout.

### If creation stops

Sap rejects a path like `../missing/../existing` if a directory before `..` is missing. Creating that directory could lead Git into an existing folder and overwrite files. Use the intended destination directly.

Moving a folder by hand can leave a Git registration at its old path. Sap checks registrations under the same lock before creating or resetting a branch. Inspect `git sap list --porcelain` and use `git worktree repair` for a moved checkout. Git’s explicit override still works for `new`: `-f` for a missing registration or `-ff` if it is also locked. A force flag never permits overwriting an occupied folder.

Git can create a branch before it rejects an occupied destination. For `new -b <branch> [<path> [<start-point>]]` and `new <path>`, Sap checks the path before preparation and again under the registration lock. If two Sap commands choose the same folder, the second discards its private stage and leaves its branch name available. An inferred path must be new. An explicit path can also be an empty directory. Sap rejects symlinks in either case. Other programs can still create the path. If that happens, check `git sap list` and `git branch --list` before retrying.

Wait for `git sap new` or `git sap fork` to finish before starting an agent. Installation takes several renames. A crash or `SIGKILL` can leave a partial worktree or a `sap-stage-*` directory inside the source Git directory.

Run `git sap doctor` from any worktree. It lists `sap-stage-<pid>-<nonce>` directories in the common Git directory and under `worktrees/<id>` when macOS confirms the process is gone. A reused PID can hide a leftover. Where possible, doctor sums the logical bytes of regular files without following symlinks. APFS can share blocks, so this total doesn't tell you how much disk space you could recover.

Before registration, Sap can discard its staging directory and let Git take over. After registration, Sap never retries the add or deletes a partial checkout. Wait for other checkouts to finish, run `git worktree list` and inspect the destination and each reported stage before retrying. Save any files and index you need: a stage may hold the only copy of unfinished work. Neither `doctor` nor `cool` removes these leftovers.

## Profile a checkout

```sh
SAP_TRACE=1 git sap new -b demo          # pool hit, refill PID, clone count or Git fallback
SAP_PROFILE=1 git sap new -b timings     # elapsed microseconds per foreground phase
SAP_PROFILE=1 git sap fork -b parallel --include target
SAP_NO_POOL=1 git sap new -b fresh       # do all preparation in the foreground
SAP_NO_INDEX_REUSE=1 git sap new -b read # build the foreground index with Git
SAP_NO_BULK=1 git sap new -b files       # clone files individually
SAP_NO_CLONE=1 git sap new -b plain      # use Git for the entire checkout
```

The [timer](../src/profile.blood) uses a monotonic clock and writes to stderr. `preflight` includes naming an inferred sibling: Sap checks the new branch name while inspecting the source and uses the reported worktree root to derive the path. `revision` includes waiting for the registration lock and checking the destination and start point again. For a fork, `fork-scan` covers collecting the source paths and metadata, and `fork-index-and-files` covers both parallel tasks through the last completion. `include` covers the optional build copy and its checks. For a clean checkout, `plan` includes directory clones. The worker times overlap and are already included in `workers`. To compare elapsed time, use the phase totals.

The `read-tree` and `diff-index` phase names also cover Sap’s own checks when it skips those Git commands. With `SAP_TRACE=1`, look for `verified source index` and `verified private index`, respectively. `no checkout attributes` means Sap could skip `check-attr`.

Sap uses Blood’s pool width, which defaults to one worker per available logical CPU. It starts at most one file worker per eligible file. Set `BLOOD_THREADS=4` before `git sap new` or the [local benchmark](benchmark.md#run-the-local-benchmark) to override the width. Background refills still use at most two workers.

The plan groups files by directory. Sap divides the list into as many sections as there are file workers, then takes one file from each section in turn. With eight folders of eight files and eight workers, the first eight claims look like this:

```text
Directory order   A1  A2  A3  A4  A5  A6  A7  A8
Interleaved       A1  B1  C1  D1  E1  F1  G1  H1
```

This spreads filesystem work across directories when the layout allows. All workers share one cursor. A worker can claim its next file while another is still verifying a large file. A fatal worker error closes the queue. Workers finish outstanding jobs before Sap discards the stage. A regular blob mismatch still leaves the file for Git to write.

## Test

From `sap/` on APFS with the [local build tools](#build-locally) and Git 2.54 or later:

```sh
python3 -B scripts/test_release.py
blood check
blood lint --dead --entry sap.main sap
blood test
blood test --guard --skip-tag fuzz,simulation
blood test --asan --skip-tag fuzz,simulation
blood test --engine vm --tag simulation --seeds 64
blood test --engine vm --fuzz 1024 --tag fuzz
blood build --release -o git-sap
(
  cd tools || exit
  blood check
  blood lint --dead --entry tools.main tools
  BLOOD_NO_VERDICT_CACHE=1 blood test
)
```

With [`just`](https://github.com/casey/just) installed, `just setup` fetches the locked dependencies, `just lint` lints both packages and `just run doctor` builds and runs a command. Blood has no formatter yet, so there is no `just fmt`. `just check` runs the steps above with the fixed seeds CI uses. `just stress 42` runs many more simulation seeds and fuzz cases, taking seeds from 42 upward; the coverage-guided `--fuzz` pass takes no seed. Plan on several minutes. `just package` builds and [checks the installable archive](release.md).

- [Blood tests](../src/sap_tests.blood) exercise index parsing, path checks, blob verification and the exclusive rename syscall. Generated properties in [CLI arguments](../src/argument_tests.blood), [indexes](../src/index_tests.blood), [checkout policy](../src/policy_tests.blood) and [scheduling](../src/scheduling_tests.blood) also run as `fuzz`-tagged VM targets. Test-only budgets pin zero allocations for path checks, request parsing, link containment, slot names, job scheduling, record reads and attribute-path reuse. [Layer tests](../src/layers_tests.blood) use `MemFs`, `Env.Test` and `Stdio.Capture` for staging, pool records, locks, tracing and destination checks.
- Run `--guard` and `--asan` as separate native test invocations. CI runs the tape fuzzers and virtual-time simulations separately on the VM. Native deterministic forks run inline.
- [Integration tests](../tools/tests) exercise `./git-sap` in disposable repositories. The [fork tests](../tools/tests/fork_tests.blood) compare Sap’s v2 index byte for byte with Git’s for SHA-1 and SHA-256 repositories. They also change files while a fork waits for registration and check which folders APFS cloned. Rebuild the executable first. Disable cached test results because the binary and Git can change independently of the tests.
- [Differential tests](../tools/tests/differential_tests.blood) start with identical dirty repositories. They compare Sap with `git worktree add` on file bytes, symlinks, permissions, the index, ignored and untracked paths, refs, registrations, effective configuration and hook output. For `fork` and `--include`, the tests replay the requested edits on Git’s checkout. For unsafe paths they compare against the untouched repository because Git itself can change refs before rejecting an add. Run just these cases after rebuilding with `BLOOD_NO_VERDICT_CACHE=1 blood test -k differential` in `tools/`.
- [Benchmark tests](../tools/bench) check the fixtures, workload selection, medians and traces. The benchmarks run separately with `blood run --release` in `tools/`.

### Deterministic simulation

The `simulation` tests run Sap’s coordination code on Blood VM fibers. The tape picks inputs and delays. `SimClock` advances when tasks park, including between inspecting a path and moving it. In memory, the destination check and rename run without yielding. The Git/APFS suite covers actual `renamex_np` flags, ownership, permissions, Git hooks, processes and signals.

- [Claims](../src/claim_tests.blood): four readers race for one to four slots. For a stable pool, `verify.linearizable` checks that the observed results admit a serial order respecting call times. Separate tests race a reader with cooling or replacement. `verify.simulate` also checks 64 histories of 24 operations against an independent inventory, resetting `SimDisk` for every trial.
- [Refill](../src/refill_tests.blood): controlled Git responses and a simulated checkout builder exercise pruning, cancellation, rechecks, publication and retry. Disk faults cover space exhaustion, short writes and I/O errors during pool creation.
- [Conditional configuration](../src/policy_tests.blood): another task replaces or removes an identity file while Git parses it. A changed file must pass a fresh check before registration. The fuzz test covers malformed records, multiline values and unexpected keys.
- [Installation](../src/install_tests.blood): fail after every prefix of moves, lose or replace the lock, introduce a competing file or start a build while installing `target/`. Check the actual contents of the private stage, destination and index after each outcome.
- [Workers](../src/worker_tests.blood): `verify.conform` checks the atomic cursor against a seven-file reference order. Three workers with different completion times check unique claims, full coverage on success and the end of new claims on failure.

The [installation model](../src/lifecycle_tests.blood) and [one-slot pool model](../src/pool_tests.blood) explore bounded state spaces. Unsafe variants must produce counterexamples for overwrite, double claims, skipping a failed tip check, wrong commits and damaged trees. Progress assumes weak fairness: each continuously runnable participant eventually gets a turn. Removing that assumption must expose starvation. These checks cover pending operations; they cannot guarantee a successful refill during continuous branch changes or persistent disk errors.

To reproduce a seeded schedule, use the failed test’s name and seed, for example:

```sh
blood test --engine vm --seed 731 -k 'four readers'
blood test --engine vm --tag simulation --seeds 1024
```

For the separate `slot_history` campaign, rerun `blood test -k 'replayable pool'` with the same campaign seed and trial count. `verify.simulate` shrinks a failing trial to a `bt1_` token for `verify.replay_simulate`. Keep the smallest reproducer as a regression test.

### Try different command sequences with Tear

The optional [Tear tests](../cli.tear.ts) create a disposable repository per trial. Tear chooses the command order. macOS schedules the processes and file operations.

- `sap-worktrees` makes `feature/auth` and `feature-auth` compete for one folder. It mixes `new`, `add`, edits, restores, removals and reopens.
- `sap-branches` uses `--include` with three start points: the default `HEAD`, `--from origin/main` and an explicit path at `HEAD~1`. It moves the remote-tracking ref and edits ignored files in either worktree. Reopening must preserve the branch tip and upstream while `--include` copies the current source files. A missing directory must leave no branch, destination or private stage.
- `sap-forks` mixes edits, staging, restores, removals, detached forks and batches of two or three branches. After each step the model checks staged, working and untracked bytes, saved builds and opt-outs, branch names and the source index. It derives file counts and logical size from the expected contents and compares them with `stats`. A collision must leave no extra branches or worktrees.
- `sap-config` changes a destination-only include between identity settings, CRLF conversion, a nested include and a missing file. It checks when Sap shares, delegates or refuses, including on retries. It compares checkout bytes, staged edits, ignored builds and branch registrations after each action.

All four models check the registered worktrees, file contents and absence of leftover private stages after every step.

From `sap/` with Node.js, npm and Bun installed:

```sh
blood build --release -o git-sap
suite=$(mktemp -d)
npm install --prefix "$suite" --ignore-scripts --no-audit --no-fund @anomaly/tear@0.4.0
cp cli.tear.ts "$suite/"
PATH="$PWD:$PATH" "$suite/node_modules/.bin/tear" test "$suite/cli.tear.ts" --seed 731 --runs 64
```

For longer histories, add `--max-steps 32`. That gives each model up to 2,048 steps across 64 trials. To run one model, add `--test <id>`, for example `--test sap-config`. To replay a failure, replace `--seed 731 --runs 64` with `--test <id> --replay <token> --twice`. The [Tear CLI](https://github.com/anomalyco/tear) prints the ID and token with the failing steps. The integration suite runs without Tear.
