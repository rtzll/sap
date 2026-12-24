# Sap

[![Creating a worktree for 14,811 files in pulumi/docs: Git takes 5.11 s, Twig 3.41 s and Sap 1.38 s, including the first git status.](docs/demo.gif)](docs/demo.mp4)

**Git worktrees that share disk space and keep edits separate.** Written in [Blood](https://blood-lang.org/) for Apple Silicon Macs.

[Watch with sound · 10 seconds](docs/demo.mp4) · [Build on macOS](#build-on-macos) · [Commands](#commands) · [Benchmarks](docs/benchmark.md) · [Development](docs/development.md)

> [!NOTE]
> **Sap is early pre-alpha.** Commands and flags may change. Use Sap with [trusted local repositories](docs/development.md#safety-limits).

Give a coding agent a clean checkout while you keep working:

```sh
git sap new -b feature/auth
```

In a repo called `orchard`, this creates `../orchard-feature-auth` on a new branch at `HEAD`. Your uncommitted changes stay in `orchard`.

## Why it uses less space

Git worktrees already share history. Sap uses APFS copy-on-write clones to share the disk blocks behind unchanged files, too. Edit either file and APFS stores the changed blocks separately.

![Git writes two sets of blocks for the same file. With Sap, main and feature/auth have separate files backed by one set of APFS blocks.](docs/worktrees.svg)

Sap checks each clone against the starting commit in parallel. If you’ve edited or deleted a tracked file, Git writes the committed version in the new worktree.

Here’s what a second worktree cost on [Pulumi’s docs](docs/benchmark.md#pulumi-docs) (14,811 files):

| Tool | Create + first `git status` | Extra disk space |
| --- | ---: | ---: |
| Git | 5.11 s | 1,230 MiB |
| [Twig](https://github.com/leostera/git-twig) | 3.41 s | 2.05 MiB |
| **Sap** | **1.38 s** | **2.05 MiB** |

Medians of six runs on an M1 Pro with prewarming off. Git can be faster on [small repositories](docs/benchmark.md#time-to-a-clean-worktree).

## Build on macOS

You’ll need an Apple Silicon Mac running macOS 15 or later, Git, the Xcode Command Line Tools and [Blood](https://github.com/anomalyco/blood#get-started). Sap pins Blood 0.0.19. Run these commands from the `sap` directory:

```sh
make install
export PATH=~/.local/bin:$PATH
git sap -h
```

Add `~/.local/bin` to your shell’s `PATH` to use `git-sap` in new terminals. To try Sap without installing it, run `make` and `export PATH="$PWD:$PATH"` instead.

## Commands

| Task | Command |
| --- | --- |
| Start a branch in a sibling folder | `git sap new -b feature/auth` |
| Choose a folder | `git sap new -b fix/login ../login` |
| Try an idea without a branch | `git sap new --detach ../experiment` |
| List worktrees | `git sap list` |
| Remove a worktree and keep its branch | `git sap remove ../login` |
| Reopen that branch in a worktree | `git sap new ../login fix/login` |

`git sap add` is an alias for `new`. Each checkout is an ordinary Git worktree. Git handles `list` and `remove`, including its usual checks for uncommitted changes.

**For file sharing**, let Sap create a new folder on the same APFS volume. Any start point works, such as `origin/main`. Sap copies from the linked worktree whose commit is closest to it, so the saving depends on having one nearby. Some repositories [still use `git worktree add`](docs/development.md#when-sap-uses-git).

**[Prewarming](docs/development.md#prewarming) is off by default.** With Git 2.54 or later, `git sap warm main` installs a local Git hook to keep one spare checkout of `main` ready. `git sap cool` removes the hook and spare.

Sap was inspired by [git-twig](https://github.com/leostera/git-twig).

## License

[MIT](LICENSE) © 2026 Christian Rotzoll. See [third-party notices](THIRD_PARTY_NOTICES.txt).
