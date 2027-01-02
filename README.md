# Sap

[![Creating a worktree for 14,811 files in pulumi/docs: Git takes 5.11 s, Twig 3.41 s and Sap 1.38 s, including the first git status.](docs/demo.gif)](docs/demo.mp4)

**Git worktrees that share disk space and keep edits separate.** Sap uses APFS copy-on-write on macOS. You can also bring an existing build into the new worktree.

[Watch with sound · 10 seconds](docs/demo.mp4) · [Install](#install) · [Commands](#commands) · [Benchmarks](docs/benchmark.md) · [Development](docs/development.md) · [Changelog](CHANGELOG.md)

## Install

The Homebrew package targets **Apple Silicon Macs running macOS 15 or later**. You'll need Git. Homebrew installs a prebuilt executable, a manual and completions for Bash and Zsh.

```sh
brew install rtzll/tap/git-sap
git sap --version
```

You can also [build from source](#build-on-macos). If you're switching from a manual installation, run `git sap cool` in any repositories you prewarmed first. Check `type -a git-sap` for an older copy on your `PATH`.

The examples using saved directories, multiple branches in one `fork`, and `stats` require the development build. With 0.3.2, run `fork` once per branch and pass `--include` each time.

## Try it

In a [trusted local repository](docs/development.md#safety-limits), give a coding agent a clean checkout while you keep working:

```sh
git sap new -b feature/auth
```

In a repo called `orchard`, this creates `../orchard-feature-auth` on a new branch at `HEAD`. Your uncommitted changes stay in `orchard`.

To enter a new worktree from a script or shell, capture its absolute path:

```sh
dir=$(git sap new -b fix/ui --print-path) && cd "$dir"
```

## Fork unfinished work

Try three approaches to the same unfinished fix. Pause edits, staging and builds until the command finishes. Run it from your original worktree:

```sh
git sap fork -b try/one -b try/two -b try/three
```

Sap prepares one snapshot at your current `HEAD` and creates a sibling worktree for each new branch. If you staged part of a file and kept editing, each copy starts with the same `git diff --cached` and `git diff`. You can edit, stage or commit independently. Your original files and index stay in place.

With multiple branches, omit the path. `--print-path` prints one absolute path per branch in order after all succeed. If registration fails partway through, Sap keeps completed worktrees and lists them on stderr. Inspect `git sap list` and `git branch` before retrying.

On [ripgrep with a built `target/`](docs/benchmark.md#eight-worktrees-from-one-edit), one eight-branch fork took **1.30 s** through first status. Eight separate forks took **1.80 s**. A Git script using two patches and APFS `clonefile` took **1.31 s**.

Use `--untracked` to bring along non-ignored untracked files, or `--include target` for an ignored build. Check for secrets first. Choose a new folder outside the original worktree on the same APFS volume. [Fork safety and limitations](docs/development.md#forking-unfinished-work)

## Reuse your existing build

Already built a Rust project? Finish the build, then clone its ignored `target/` directory into a new worktree:

```sh
git sap new -b fix --include target
```

On [ripgrep](docs/benchmark.md#reusing-a-rust-build), Cargo compiled **1 crate instead of 43**. Creating a worktree, adding a test and passing all 119 tests took **2.11 s** with Sap and **6.17 s** with Git. These are medians of six offline runs on an M1 Pro with a local build available.

Both worktrees must ignore the directory. Check for secrets, stale dependencies and absolute paths before [including a directory](docs/development.md#including-ignored-directories). Build tools decide which files they can reuse.

To bring the same build along on every `new` or `fork` in this repository:

```sh
git config --local --add sap.include target
```

Repeat for more directories. Sap reads only entries directly in the repository’s shared config. Each directory must exist in the worktree you start from. Use `--no-include` to skip the saved list once, or pass `--include` to replace it for one command. Clear the list with `git config --local --unset-all sap.include`.

## Why it uses less space

Git worktrees already share history. Sap uses APFS copy-on-write clones to share the disk blocks behind unchanged files, too. Edit either file and APFS stores the changed blocks separately.

![Git writes two sets of blocks for the same file. With Sap, main and feature/auth have separate files backed by one set of APFS blocks.](docs/worktrees.svg)

[Sap’s goal](docs/development.md#design-principle) is to create worktrees as fast as possible while preserving the Git behavior you rely on. For `new`, Sap checks each clone against the requested commit [in parallel](docs/benchmark.md#spreading-file-work-across-directories). Git supplies any files that differ or are missing from your current worktree.

Here’s what a second worktree cost on [Pulumi’s docs](docs/benchmark.md#pulumi-docs) (14,811 files):

| Tool | Create + first `git status` | Extra disk space |
| --- | ---: | ---: |
| Git | 5.11 s | 1,230 MiB |
| [Twig](https://github.com/leostera/git-twig) | 3.41 s | 2.05 MiB |
| **Sap** | **1.38 s** | **2.05 MiB** |

Medians of six runs on an M1 Pro with prewarming off. Git can be faster on [small repositories](docs/benchmark.md#time-to-a-clean-worktree).

### Measure your worktrees

Run `git sap stats` to see totals for the repository’s registered APFS worktrees, including ignored builds and untracked files. Sap counts hard links once and skips `.git`, symlinks and directory metadata. With a separate Git directory, run it from the main worktree.

- **Logical size** sums file lengths. **Allocated** sums disk allocation for those files.
- **Private** is the allocation APFS marks exclusive to each file.
- **Shared references** counts a block referenced by three files three times. Other clones and snapshots can also share those blocks, so this figure can’t tell you exactly how much disk space Sap saved.
- **Sharing unknown** appears when Sap can’t classify some allocation, such as resource forks or compressed files.

## Build on macOS

Sap is written in [Blood](https://blood-lang.org/). To build from source, install the Xcode Command Line Tools (Apple Clang 17 or later) and [Blood](https://github.com/anomalyco/blood#get-started) on an Apple Silicon Mac running macOS 15 or later. Sap pins Blood 0.0.30. Run these commands from the `sap` directory:

```sh
blood pkg fetch
blood build --release -o git-sap
sh scripts/install.sh "$HOME/.local"
export PATH=~/.local/bin:$PATH
git sap -h
```

With [just](https://github.com/casey/just), `just install` builds and installs the same files. Add `~/.local/bin` to your shell’s `PATH` to use `git-sap` in new terminals. See [shell completions](docs/development.md#shell-completions) or [try a local build](docs/development.md#build-locally).

If linking fails with `tapi error: malformed file`, update the Xcode Command Line Tools. If you have the macOS 26 SDK installed, you can also build with that:

```sh
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.sdk \
  blood build --release -o git-sap
sh scripts/install.sh "$HOME/.local"
```

## Commands

| Task | Command |
| --- | --- |
| Start a branch in a sibling folder | `git sap new -b feature/auth` |
| Keep staged and unstaged changes on a new branch | `git sap fork -b try/auth` |
| Copy unfinished work and untracked files without a branch | `git sap fork --detach ../experiment --untracked` |
| Start from `main` while on another branch | `git sap new -b fix/ui --from main` |
| Start from `origin/main` in `../ui` | `git sap new -b feature/ui ../ui origin/main` |
| [Clone an ignored directory](docs/development.md#including-ignored-directories) | `git sap new -b fix/ui --include node_modules` |
| Choose a folder | `git sap new -b fix/login ../login` |
| Try an idea without a branch | `git sap new --detach ../experiment` |
| List worktrees | `git sap list` |
| Measure APFS allocation across worktrees | `git sap stats` |
| Remove a worktree and keep its branch | `git sap remove ../login` |
| Reopen that branch in a worktree | `git sap new ../login fix/login` |
| Check Git, APFS and prewarming | `git sap doctor` |
| Show quick help or the manual | `git sap -h` or `git sap --help` |

`git sap add` is an alias for `new`. Each checkout is an ordinary Git worktree. Git handles `list` and `remove`, including its usual checks for uncommitted changes.

**For file sharing**, let Sap create a new folder on the same APFS volume. `new` can start from `HEAD` (the default), a branch, a tag or a commit ID. Sap [leaves unsupported clean checkouts to Git](docs/development.md#when-sap-uses-git). `fork` always starts at `HEAD` and stops if it cannot carry your changes across.

Set `SAP_TRACE=1` to see how many files Sap cloned or why it fell back to Git.

`--include` always copies from your current worktree, even when starting from another commit. Check for secrets and stale dependencies. Repeat the flag for more directories. If Sap can’t include them all, it stops before registration.

**[Prewarming](docs/development.md#prewarming) is off by default.** With Git 2.54 or later, `git sap warm main` installs a local Git hook to keep one spare checkout of `main` ready. Set `--slots` to the number of agents you expect to start together, e.g. `git sap warm main --slots 8`. Each spare takes time and disk space to prepare. `git sap cool` removes the hook and unused spares.

Sap was inspired by [git-twig](https://github.com/leostera/git-twig).

## Compatibility and updates

Sap is a 0.x CLI. We aim to keep documented commands compatible across patch updates and record changes in the [changelog](CHANGELOG.md). Use `--print-path` for a successful checkout and `git sap list --porcelain -z` for scripts. Diagnostics and trace output may change.

Use `brew upgrade rtzll/tap/git-sap` to update. Before `brew uninstall rtzll/tap/git-sap`, run `git sap cool` once in each repository where you enabled prewarming. Your Git worktrees and branches remain usable with Git.

## License

[MIT](LICENSE) © 2026 Christian Rotzoll. See [third-party notices](THIRD_PARTY_NOTICES.txt).
