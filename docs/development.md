# Developing Sap

[Build on macOS](../README.md#build-on-macos) · [Prewarming](#prewarming) · [Safety limits](#safety-limits) · [Profile a checkout](#profile-a-checkout) · [Tests](#test) · [Benchmarks](benchmark.md)

## How Sap creates a worktree

Suppose you’ve edited `README.md` and left a large `assets` folder untouched. A new worktree needs the committed README and an independent copy of the assets. Git supplies the README. APFS lets both copies of the assets use the same disk blocks until someone writes to them.

1. **Read the commit.** Git builds a [private index](../index.blood) from the starting commit. Sap reads the paths, modes and blob IDs from this index and asks Git for the checkout attributes. It leaves the source index alone.
2. **Choose a donor.** A linked worktree at the same commit lends its files. Otherwise Sap [counts changed paths](../plan.blood) and takes the closest one. It skips worktrees that are on another volume, have their own config or have no index yet.
3. **Prepare the directories.** Sap [creates directories in parallel](../plan.blood), one level at a time. A flat directory with at least four eligible files can use one [`fclonefileat`](../darwin.blood) call. Sap checks names and types against the plan before and after the clone. It clones other files individually from open descriptors and never follows symlinks to find a source file.
4. **Verify the bytes.** Up to eight [Blood workers](../checkout.blood) each take the next file as they finish. Each worker reads the private clone in chunks of up to 256 KiB and [computes its Git blob ID](../blob.blood) with Apple’s CommonCrypto. It compares the digest with the index and checks that the file stayed unchanged. Git writes missing files, mismatches, symlinks, `.gitattributes` and paths that need special checkout conversions.
5. **Update the index.** Workers borrow the index read-only. Once they finish, Sap records timestamps and file identity for verified plain files. For paths subject to LF normalization, workers also look for carriage returns while hashing. If they find one, Sap leaves the stat fields empty so Git can check the conversion. Otherwise Git can skip a second read. Git still refreshes and rewrites the index and checks it against the commit.
6. **Register the worktree.** Git runs `worktree add --no-checkout`. Sap [checks the registration and `HEAD`](../worktree.blood), takes the index lock and moves top-level entries and the index into place. Exclusive renames prevent Sap from overwriting files another process created.

## When Sap uses Git

`git sap new -b feature/auth` picks a folder beside the checkout root, even if you run it from a subdirectory. Slashes become hyphens, so `feature/auth` and `feature-auth` pick the same folder. If it already exists, Sap stops before creating the branch. To choose another folder, use `git sap new -b feature/auth ../auth`.

For sharing, choose a **new folder on the same APFS volume**. Sap lets Git handle an existing empty directory, a start point that names both a branch and a different tag, and one that moves while Sap copies. If a fetch moves it in the short moment before registration, creation stops as described [below](#if-creation-stops). Sparse checkouts, submodules, custom filters, `post-checkout` or `post-index-change` hooks and some Git settings also trigger `git worktree add`.

To see how many files Sap cloned or why it used Git, run `SAP_TRACE=1 git sap new --detach ../scratch`.

## Prewarming

**Prewarming trades CPU time and disk space for a shorter wait at `git sap new`.** It’s off by default. Ordinary use creates no pool, installs no hook and starts no refill worker.

```sh
git sap warm main          # prepare one private checkout of local main
git sap new -b fix/search  # use the spare if HEAD matches main
git sap cool               # remove the hook and unused spare
```

`warm` accepts any existing local branch and waits for initial preparation. It requires Git with named hook support (`git hook list`, introduced in [Git 2.54](https://github.com/git/git/blob/v2.54.0/Documentation/RelNotes/2.54.0.adoc)).

### When it saves time

The benefit depends on what happens between checkouts. If you pull changes, review a diff and then start an agent, Sap can prepare the new commit while you read. If you run `git sap new` immediately after the pull, the spare may still be rebuilding. If three agents start at once, only one can claim the waiting spare. The others create their worktrees normally.

In one local run on an M1 Pro with [Pulumi’s docs](https://github.com/pulumi/docs/tree/430261138aa08539cd598b9269bfe8f82fd49b78), an ordinary checkout took **1.52 s**. `warm` spent **1.49 s** preparing the spare. The next checkout took **0.24 s**. After a local commit, the background refresh took **3.85 s** and the next checkout took **0.28 s**.

These are individual observations. Checkout times include the first `git status --porcelain --untracked-files=no` and exclude time spent preparing a spare. The [Git, Twig and Sap comparison](benchmark.md) uses full checkouts without prewarming.

### What runs in the background

Sap checks for named hook support with `git hook list` (tested with Git 2.98.0). It registers [one named `reference-transaction` hook](../warm.blood) as `hook.sap-prewarm` in local Git configuration. It leaves files in `.git/hooks` alone and refuses a name collision. The hook records the executable’s absolute path. Git invokes a short shell check on reference updates, including unrelated ones. Only a **committed** update to the selected `refs/heads/…` launches Sap. A fetch that only advances `origin/main` leaves the spare alone. The hook exits successfully even if the executable is missing or fails.

After an update or a successful matching checkout, a [short-lived worker](../pool.blood) checks the latest local branch tip and prepares any missing replacement. It uses up to two Blood threads and exits when it finishes. If `main` changes again before you use the spare, the work spent preparing it goes to waste. Refills take a repository lock and recheck the branch before publishing. `new` never waits for the lock.

### Storage and safety

The private spare lives in `sap-pool-v1` under Git’s common directory, shared by linked worktrees. It has its own files and index and stays out of `git worktree list`. APFS shares unchanged file data; directory metadata, the index and files written by Git still cost space. A valid spare has no time limit. `new` can use it only when the requested `HEAD`, selected branch tip and spare all agree.

`new` claims a matching spare by exclusive rename into its private stage. Sap [checks the index and checkout attributes](../spare.blood) against fingerprints saved at preparation, checks the current umask and asks Git to compare the index with `HEAD`. It checks every file and ancestor for changes using APFS identity, type, permissions, size, nanosecond modification and change times, and link counts. This catches extra entries even in ignored directories. The checks rely on private storage in a trusted local repository; they don’t rehash each file’s contents. A missing or rejected spare takes the ordinary preparation path. Registration and installation use the same safeguards either way.

### Turning it off

`git sap cool` waits for any active refill, removes Sap’s local hook and discards unused private stages. It leaves registered worktrees and branches alone. Run it before changing the watched branch or moving the executable. Use `SAP_NO_POOL=1` to bypass prewarming for one invocation.

## Safety limits

Sap targets trusted local repositories on Apple Silicon Macs. It uses copy-on-write clones, so the two checkouts have distinct files. No background service or persistent cache is required.

- **Git compatibility.** Sap [delegates unsupported checkouts to Git](#when-sap-uses-git). When Sap handles the checkout itself, it omits the initial reset reflog entry and `ORIG_HEAD`.
- **Directory cloning.** Apple’s `clonefile(2)` manual discourages directory cloning. Sap limits it to checked flat directories, clones individual files when a directory is ineligible and abandons the stage if the copied directory fails validation. Set `SAP_NO_BULK=1` to disable directory cloning and bypass the pool.
- **Blob verification.** CommonCrypto calculates standard Git blob IDs for SHA-1 and SHA-256 repositories. It lacks Git’s optional SHA1DC collision detection. Set `SAP_NO_CLONE=1` to let Git handle the entire checkout.

### If creation stops

Git can create a branch before it rejects an occupied destination. For `new -b <branch> [<path> [<start-point>]]`, Sap checks the path first. An inferred path must be new. An explicit path can also be an empty directory. Sap rejects symlinks in either case. This check doesn’t reserve the path: if two adds race, check `git sap list` and `git branch --list` before retrying.

Wait for `git sap new` to finish before starting an agent. Installation takes several renames. A crash or `SIGKILL` can leave a partial worktree or a `sap-stage-*` directory inside the source Git directory.

Before registration, Sap can discard its staging directory and let Git take over. After registration, Sap never retries the add or deletes a partial checkout. If installation fails, run `git worktree list` and inspect the destination and staging paths Sap prints before retrying.

## Profile a checkout

```sh
SAP_TRACE=1 git sap new -b demo          # pool hit, refill PID, clone count or Git fallback
SAP_PROFILE=1 git sap new -b timings     # elapsed microseconds per foreground phase
SAP_NO_POOL=1 git sap new -b fresh       # do all preparation in the foreground
SAP_NO_BULK=1 git sap new -b files       # clone files individually
SAP_NO_CLONE=1 git sap new -b plain      # use Git for the entire checkout
```

The [timer](../profile.blood) uses a monotonic clock and writes to stderr. `plan` includes directory clones. The worker times overlap and are already included in `workers`. To compare elapsed time, use the phase totals.

Set `BLOOD_THREADS=1`, `4` or `8` before `git sap new` or `python3 bench.py` to vary concurrency. Sap uses Blood’s pool width with a cap of eight file workers. See [what changed the timings](benchmark.md#optimizing-sap).

## Test

From `sap/`, run `make test` on APFS with Python 3.11 or later and Git with named hook support. This checks and lints the package, runs the Blood tests, builds the release executable and runs the Git/APFS tests. The Python scripts use only the standard library.

The first build needs network access to fetch Blood’s `verify` package. Both `make` and `make test` run `blood pkg fetch` for you. If you use `blood check` or `blood test` directly, run `blood pkg fetch` once in a fresh checkout.

- [Blood tests](../sap_tests.blood) exercise index parsing, path checks, blob verification and the exclusive rename syscall.
- The [finite model](../lifecycle_tests.blood) explores a racing writer, cleanup and failed installation for one destination entry. Replacing exclusive rename with ordinary rename must produce a counterexample.
- [Integration tests](../test_sap.py) exercise the release executable against real Git repositories, including both object formats, dirty checkouts, conversions, interrupts, competing claims and damaged spares.

### Try different command sequences with Tear

The optional [Tear model](../cli.tear.ts) uses `feature/auth` and `feature-auth` to make two branches compete for one folder. It creates a disposable repository per trial, then mixes `new`, `add`, edits, restores, removals and reopens. After each step it checks the branch list, registered worktrees, file contents and original index. Tear chooses the command order. macOS schedules the processes and file operations.

From `sap/` with Node.js, npm and Bun installed:

```sh
make
suite=$(mktemp -d)
npm install --prefix "$suite" --ignore-scripts --no-audit --no-fund @anomaly/tear@0.4.0
cp cli.tear.ts "$suite/"
PATH="$PWD:$PATH" "$suite/node_modules/.bin/tear" test "$suite/cli.tear.ts" --seed 731 --runs 64
```

To replay a failure, replace `--seed 731 --runs 64` with `--replay <token> --twice`. The [Tear CLI](https://github.com/anomalyco/tear) prints the token with the failing steps. The regular `make test` suite includes the collision regression and runs without Tear.
