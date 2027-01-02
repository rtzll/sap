# Sap benchmarks

[Pulumi demo](#pulumi-docs) · [Rust builds](#reusing-a-rust-build) · [Eight worktrees](#eight-worktrees-from-one-edit) · [Other repositories](#time-to-a-clean-worktree) · [Disk space](#disk-space) · [CPU and first status](#creation-and-first-status) · [Profiles](#where-the-time-goes) · [Optimizing Sap](#optimizing-sap) · [Reproduce](../twig-results/README.md)

## Pulumi docs

The [demo](demo.mp4) shows one worktree per tool at `HEAD` in [pulumi/docs](https://github.com/pulumi/docs/tree/430261138aa08539cd598b9269bfe8f82fd49b78) (14,811 files). Each clock includes creation and the first `git status --porcelain --untracked-files=no`. The tools ran separately on an M1 Pro with APFS. The animation lines up their start times and scrolls a sample of filenames to illustrate the pace.

| Tool | Median | Range | Extra disk space |
| --- | ---: | ---: | ---: |
| Git 2.98.0 | 5.11 s | 4.48–5.21 s | 1,230.14 MiB |
| Twig 0.9.0 | 3.41 s | 3.36–3.53 s | 2.05 MiB |
| Sap `aa1b66a0` | **1.38 s** | 1.36–1.42 s | 2.05 MiB |

After one warm-up per tool, we rotated the order for **six rounds** with warm filesystem caches. Sap’s optional prewarming was disabled. Sap finished first in all six rounds. All 21 checkouts passed the [correctness checks](../twig-results/README.md#what-the-harness-checks).

Extra disk space counts private file data, including Git’s worktree administration files. It excludes shared Git history, directory metadata and symlinks. Results vary by repository, machine and run.

[Raw samples](../twig-results/pulumi-demo.json) · [Reproduce the demo](../twig-results/README.md#run-on-macos)

## Reusing a Rust build

How long does it take to get the first test result in a new worktree? We built [ripgrep at `669cb4c`](https://github.com/BurntSushi/ripgrep/tree/669cb4c755db20b26c3af3d923c042ae224c7496) once before timing. Each trial created a fresh worktree at the same commit, added a test and ran `cargo test --offline --locked --bin rg`. All 119 tests passed in every worktree.

| Workflow | Checkout including copy | Crates compiled | Through test exit |
| --- | ---: | ---: | ---: |
| `git worktree add -b fix ../work` | 66 ms | 43 | 6.17 s |
| Git plus `cp -cRp target ../work/target` | 605 ms | 9 | 3.52 s |
| `git sap new -b fix ../work --include target` | 179 ms | 1 | 2.11 s |

These are independent medians from six rounds on an M1 Pro with APFS, Git 2.98.0, Cargo and Rust 1.101.0, and [Sap `22c07c4`](https://github.com/rtzll/sap/commit/22c07c40dd9261e0f696609dfdb4d8274bc47952). Prewarming was off. We ran one warm-up per workflow, then tried each of the six possible orders once, running one checkout at a time. Git created the directory first in every round. Sap reached the test result first in every round.

To try the same change, start with a clean build of that revision using the command above. After each checkout, append this test to `crates/core/flags/defs.rs` in the new worktree and run the same Cargo command there:

```rust
#[cfg(test)]
#[test]
fn last_max_count_can_be_zero() {
    let args = parse_low_raw(["-m7", "--max-count=0"]).unwrap();
    assert_eq!(Some(0), args.max_count);
}
```

Cargo reused all the dependencies in this particular build. Other projects may invalidate artifacts after a path, toolchain or environment change.

## Eight worktrees from one edit

On [ripgrep at `669cb4c`](https://github.com/BurntSushi/ripgrep/tree/669cb4c755db20b26c3af3d923c042ae224c7496), we staged a comment in `crates/core/flags/defs.rs`, appended another without staging it and kept a local Cargo build in `target/`. Each workflow created eight branches at `HEAD` with both edits and an independent copy of the build.

| Workflow | Create all eight | Through first status in all eight | Range through status |
| --- | ---: | ---: | ---: |
| Git + two patches + APFS `clonefile` | 1.13 s | 1.31 s | 1.22–1.63 s |
| Eight `git sap fork` commands | 1.44 s | 1.80 s | 1.78–2.31 s |
| One `git sap fork` with eight `-b` options | 0.93 s | 1.30 s | 1.21–1.60 s |

Batching cut the median through first status by **28%** compared with separate forks. The batch created the worktrees faster than the Git script in all six rounds. Its first status took longer, leaving the two effectively tied through status. The Git script assumes the patches apply and `target/` is safe to copy. Sap checks the source, paths and ignore rules.

These are independent medians of six runs on an M1 Pro with APFS, Git 2.98.0, Cargo 1.101.0 and Sap `254bc6a`, with prewarming disabled. We ran one warm-up per workflow, then all six orders once, with warm filesystem caches. For each trial:

1. For Git, save `git diff --cached --binary` and `git diff --binary` once. For each branch, run `git worktree add -b <branch> <path> HEAD`, apply the first patch with `git apply --index`, apply the second with `git apply`, and clone `target/` with macOS `clonefile(2)`. For Sap, set `git config --local sap.include target` before timing and run the release binary with branches `agent/0` through `agent/7`. Only the batch used `--print-path`.
2. Stop the creation clock, then run `git status --porcelain --untracked-files=no` in each worktree in order. Stop the second clock.
3. Outside the timed interval, compare `git ls-files --stage -z` and both binary diffs with the source, check for the build directory and run `git sap stats`. Remove the worktrees and branches and check the source index byte for byte.

After first status, `stats` counted 23,746 regular files across the source and eight worktrees. It reported 2.6 GiB allocated across those nine worktrees, including repeated references to shared blocks. APFS reported 33.9 MiB private for the Git workflow and zero private file bytes for both Sap workflows. Shared data still occupies disk space. These totals exclude `.git` and directory metadata.

In a separate batch we ran `cargo test --offline --locked --bin rg` in each new worktree. All 118 tests passed in each, and combined private allocation across all nine worktrees rose to 289.8 MiB.

<details>
<summary>Samples in milliseconds (creation / through first status)</summary>

| Order | Git | Separate | Batch |
| --- | ---: | ---: | ---: |
| Git, separate, batch | 1045 / 1222 | 1431 / 1784 | 946 / 1420 |
| Git, batch, separate | 1049 / 1237 | 1431 / 1795 | 915 / 1300 |
| Separate, Git, batch | 1179 / 1354 | 1446 / 1808 | 935 / 1294 |
| Separate, batch, Git | 1090 / 1270 | 1440 / 1793 | 910 / 1275 |
| Batch, Git, separate | 1209 / 1390 | 1459 / 1809 | 1183 / 1596 |
| Batch, separate, Git | 1446 / 1631 | 1952 / 2305 | 859 / 1213 |

</details>

## Time to a clean worktree

This earlier comparison used Git 2.98.0, Twig 0.9.0 and Sap `e47f1df2`, before the [LF optimization](#avoiding-a-second-read-of-lf-text). Git won the two smallest tests and OpenClaw. Sap won Axo, Pulumi and the Linux kernel. Twig kept sharing files when we asked for a specific commit.

The first six rows use the exact trees in [Twig’s macOS benchmark](https://github.com/leostera/git-twig/blob/4dc8826dd209516cb5a1cbc37642151dbebc84d5/bench/results/readme.json). The last row is `playground`, the local repository where Sap was developed.

Each time covers creation at `HEAD` and the first `git status --porcelain --untracked-files=no`. These are **medians of three warm-cache rounds** on the same M1 Pro. The first two rows time ten worktrees in a row. The others time one. Each repository name links to the samples.

| Checkout | Files | Git | Twig | Sap |
| --- | ---: | ---: | ---: | ---: |
| [Workers starter](../twig-results/workers-starter.json) × 10 | 6 | **494 ms** | 3.01 s | 981 ms |
| [git-twig](../twig-results/git-twig.json) × 10 | 45 | **494 ms** | 3.19 s | 968 ms |
| [Axo](../twig-results/axo.json) | 2,083 | 522 ms | 929 ms | **374 ms** |
| [OpenClaw](../twig-results/openclaw.json) | 65,500 | **11.77 s** | 15.96 s | 15.26 s |
| [Pulumi docs](../twig-results/pulumi.json) | 14,811 | 5.14 s | 3.82 s | **1.70 s** |
| [Linux kernel](../twig-results/linux.json) | 97,371 | 18.20 s | 27.93 s | **11.50 s** |
| [playground](../twig-results/playground.json) | 4,779 | 2.24 s | 1.74 s | **761 ms** |

**How to read the timings.** With three rounds on one Mac, small differences can fall within normal run-to-run variation. Hardware, filesystem caches and background activity can all affect the result. [Try your own repository](#run-the-local-benchmark) for a better estimate.

Sap finished ahead of Twig in **17 of 18 paired rounds** on the six reference trees. OpenClaw was close: Sap ranged from 13.59 to 19.67 s and Twig from 14.66 to 18.27 s. Twig won the third round. The kernel ran on a case-sensitive APFS disk image because some filenames differ only in case.

## Disk space

The figures count private data in regular files, including the new index, after the first status. They exclude directory metadata, symlink storage and shared Git history. The last column counts distinct files with matching nonzero APFS clone IDs. Empty files may have no shared blocks.

| Checkout | Git | Twig | Sap | Shared files, Twig / Sap |
| --- | ---: | ---: | ---: | ---: |
| Workers starter × 10 | 520 KiB | 280 KiB | 240 KiB | 60 / 60 |
| git-twig × 10 | 5,040 KiB | 320 KiB | 280 KiB | 450 / 450 |
| Axo | 29.71 MiB | 280 KiB | 276 KiB | 2,081 / 2,081 |
| OpenClaw | 886.44 MiB | 7.20 MiB | 7.20 MiB | 65,493 / 65,492 |
| Pulumi docs | 1.20 GiB | 2.05 MiB | 2.05 MiB | 14,802 / 14,801 |
| Linux kernel | 1.79 GiB | 10.05 MiB | 10.05 MiB | 97,224 / 97,223 |
| playground | 360.79 MiB | 560 KiB | 580 KiB | 4,699 / 4,693 |

Sap lets Git write `.gitattributes` and paths that need checkout conversions. Twig can verify and share more of those files. In the six-file Workers starter both tools shared every file. The extra 4 KiB per Twig worktree came from `ORIG_HEAD`.

### What changes with a commit ID?

Twig’s [benchmark worker](https://github.com/leostera/git-twig/blob/4dc8826dd209516cb5a1cbc37642151dbebc84d5/crates/twig-bench/src/bin/twig-real-bench.rs#L1173-L1198) invokes the extension directly and passes a full commit ID. We repeated Pulumi that way, then tried the parent commit on `playground` using the regular CLI. Each cell shows **time to a clean worktree / private file data**.

| Checkout | Git | Twig | Sap |
| --- | ---: | ---: | ---: |
| [Pulumi docs by ID](../twig-results/pulumi-sha.json) | 5.19 s / 1.20 GiB | 4.89 s / 2.05 MiB | 5.56 s / 1.20 GiB |
| [playground `HEAD~1`](../twig-results/previous.json) | 1.36 s / 360.64 MiB | 1.48 s / 556 KiB | 1.44 s / 360.64 MiB |

**The benchmarked Sap build handed both requests to Git**, even though the Pulumi ID pointed to the same commit as `HEAD`. Twig [checks up to five worktrees](https://github.com/leostera/git-twig/blob/4dc8826dd209516cb5a1cbc37642151dbebc84d5/crates/git-twig/src/donor.rs#L83-L123) for matching files. It shared 14,802 files on Pulumi and 4,678 on the older `playground` checkout. Current Sap builds [share matching files from the invoking worktree](development.md#when-sap-uses-git) for both forms.

## Creation and first status

Each cell under a tool shows **create / first status** in milliseconds. Each median is calculated independently, so the two numbers needn’t add up to the median total. The last column shows CPU seconds during creation, including child processes. Parallel work can use more CPU time than elapsed time.

| Checkout | Git | Twig | Sap | CPU seconds, Twig / Sap |
| --- | ---: | ---: | ---: | ---: |
| Workers starter × 10 | 325 / 169 | 2,867 / 133 | 845 / 160 | 2.39 / 0.69 |
| git-twig × 10 | 341 / 140 | 3,071 / 127 | 849 / 119 | 2.50 / 0.82 |
| Axo | 387 / 134 | 908 / 20 | 343 / 31 | 0.63 / 0.64 |
| OpenClaw | 11,568 / 221 | 15,858 / 99 | 15,107 / 133 | 18.79 / 27.57 |
| Pulumi docs | 4,839 / 323 | 3,779 / 38 | 1,650 / 47 | 6.33 / 4.84 |
| Linux kernel | 17,674 / 528 | 27,828 / 98 | 11,339 / 165 | 18.67 / 21.16 |
| playground | 1,503 / 686 | 1,710 / 31 | 718 / 33 | 2.32 / 1.79 |
| playground `HEAD~1` | 1,292 / 80 | 1,460 / 25 | 1,355 / 45 | 2.20 / 1.27 |
| Pulumi docs by ID | 5,136 / 81 | 4,828 / 49 | 5,270 / 284 | 6.87 / 4.90 |

Twig generally had a faster first status. It [refreshes the installed index and records the reset](https://github.com/leostera/git-twig/blob/4dc8826dd209516cb5a1cbc37642151dbebc84d5/crates/git-twig/src/lib.rs#L703-L714) during creation. On Linux, Twig also used less CPU despite taking more than twice as long to finish.

## Where the time goes

These are separate diagnostic runs with Git Trace2 enabled. Commands can overlap, so adding their times would count some work twice.

**Small repositories.** On [Workers starter](../twig-results/workers-starter-trace.json), Git launched 2 Git processes, Sap 9 and Twig 39, including the extension launcher. Twig made 13 `rev-parse`, 9 `config` and 4 `check-attr` calls. Sap combined repository queries into two `rev-parse` calls, ran one configuration query alongside the first and read attributes once. That fixed cost repeats for every worktree.

**Large repositories.** Twig can [clone a whole tracked subtree](https://github.com/leostera/git-twig/blob/4dc8826dd209516cb5a1cbc37642151dbebc84d5/crates/git-twig/src/snapshot.rs#L89-L114), then [balance files by size](https://github.com/leostera/git-twig/blob/4dc8826dd209516cb5a1cbc37642151dbebc84d5/crates/git-twig/src/objects.rs#L50-L87) across four Git hash processes. In these runs Sap batched flat directories and used eight workers and CommonCrypto. Current builds [clone eligible subtrees](../src/checkout/plan.blood), use [Blood’s pool width](development.md#profile-a-checkout) and [hash blobs with Blood’s standard library](../src/checkout/blob.blood). The [SHA-1 safety trade-off](development.md#safety-limits) is unchanged.

| Trace | Twig snapshot | Twig `hash-object`, each of four concurrent processes | Sap planning and directory clones | Sap file workers |
| --- | ---: | ---: | ---: | ---: |
| [Pulumi docs](../twig-results/pulumi-trace.json) | 610 ms | 2.06 s | 230 ms | 970 ms |
| [Linux kernel](../twig-results/linux-trace.json) | 3.04 s | 19.2 s | 1.21 s | 8.02 s |

**Why OpenClaw was different.** Its `* text=auto eol=lf` rule covers virtually every path. In this comparison, both tools verified clones against raw Git blobs, then left Git to decide whether cleaning the files would change their contents. Sap `e47f1df2` spent a median **7.91 s** refreshing the index. [A later change](#avoiding-a-second-read-of-lf-text) addresses that cost.

We recorded a [normal checkout](../twig-results/openclaw-trace.json), then [disabled text conversion](../twig-results/openclaw-raw-trace.json) in a disposable copy. The harness compared both against the original Git checkout. All bytes and modes matched.

| First `git update-index` | Twig | Sap |
| --- | ---: | ---: |
| Repository rules | 6.62 s | 6.66 s |
| `* -text !eol` override | 105 ms | 101 ms |

Sap’s file workers also took 10.59 s in the second run, up from 4.84 s. The total time fell by only 0.60 s in this pair. Disabling conversion changes Git’s behavior and can produce incorrect checkouts in other repositories.

The [inputs and reproduction guide](../twig-results/README.md) includes the pins, invocation styles, checks and commands for all nine workloads and five diagnostic runs.

## Optimizing Sap

### Reusing a verified index on small repositories

With the Mac’s usual Git configuration, creating a branch and reaching the first status took **20–22% less time** on the two smallest repositories with no other linked worktrees. On Sap’s own repository the reduction was 7%. Git was faster on all three. Sap kept APFS sharing: the warm-up traces showed all 6 and 45 files cloned on the two smallest trees.

Each cell gives two medians in milliseconds: **creation / creation plus first status**. The second clock ends when `git status --porcelain --untracked-files=no` exits. A sibling is a detached checkout of `HEAD` that already exists when timing starts.

| Repository | Siblings | Git 2.98.0 | Sap `762255e` | Sap `c2200e7` |
| --- | ---: | ---: | ---: | ---: |
| Workers starter (6 files) | 0 | 34.0 / 45.1 | 80.1 / 90.5 | 59.3 / 70.4 |
| Workers starter | 1 | 33.8 / 44.8 | 77.5 / 88.4 | 58.5 / 68.8 |
| git-twig (45 files) | 0 | 38.8 / 51.1 | 80.5 / 91.6 | 62.9 / 73.6 |
| git-twig | 1 | 39.9 / 52.8 | 84.3 / 95.7 | 63.3 / 73.7 |
| Sap (107 files, full history) | 0 | 61.1 / 96.1 | 98.4 / 110.2 | 90.8 / 102.6 |
| Sap | 1 | 60.5 / 95.8 | 94.4 / 105.6 | 88.2 / 99.6 |

The [verified inventory](development.md#how-sap-creates-a-worktree) saves a `read-tree` call. On the first two trees, Sap also verified the finished index itself and ruled out checkout attributes. Sap’s own tree has `.gitattributes`, so Git still checked attributes, wrote that file and compared the finished index. Git handled registration and verified the new `HEAD` in every case.

In 24 separate [profiled runs](development.md#profile-a-checkout) on Workers starter without a sibling, preparing the files and index took a median **1.7 ms**. The other phase medians were 9.4 ms for preflight, 8.0 ms for the locked recheck, 19.0 ms for Git registration and 8.9 ms for verification and installation. These internal timers exclude the Git extension launcher and the first status.

**When the source changes.** We repeated the no-sibling test with one edit, then with the edit staged, then with a clean v4 index. Each checkout requested the committed contents. An unstaged edit let Sap reuse the inventory and have Git write one file. Staging the edit or changing the index format sent Sap through `read-tree`. In those four fallback comparisons the new build took 0.1–1.5 ms longer through status, winning 5–7 of 12 rounds.

| Repository | Source | Git | Sap `762255e` | Sap `c2200e7` |
| --- | --- | ---: | ---: | ---: |
| Workers starter | Unstaged | 33.3 / 44.6 | 86.8 / 98.1 | 74.0 / 85.2 |
| Workers starter | Staged | 33.1 / 43.8 | 88.6 / 99.7 | 88.4 / 99.9 |
| Workers starter | v4 | 34.6 / 45.8 | 81.6 / 92.6 | 83.0 / 93.8 |
| git-twig | Unstaged | 37.6 / 50.2 | 87.7 / 98.6 | 73.8 / 84.3 |
| git-twig | Staged | 37.3 / 49.3 | 84.3 / 95.6 | 85.7 / 97.1 |
| git-twig | v4 | 35.8 / 47.3 | 75.1 / 85.4 | 75.6 / 85.5 |

**With global and system Git configuration disabled**, the no-sibling medians through status fell from 82.2 to 63.9 ms on Workers starter and from 90.4 to 71.1 ms on git-twig. With a sibling, they fell from 90.1 to 69.4 ms and from 91.1 to 72.3 ms. Axo’s 2,083 files used the ordinary index path: 219.4 to 221.3 ms without a sibling, with each build faster in six rounds.

**Method.** On an M1 Pro with APFS and Blood 0.0.30 release builds, we ran `git sap new -b fix` and `git worktree add -b fix <path>`. Git received the absolute path to the same `repo-fix` folder Sap inferred. We used the [pinned input trees](../twig-results/README.md#inputs-and-samples) with shallow object stores and a separate full clone of Sap reset to `762255e`. The edited files were `cloudflare.config.ts` and `AGENTS.md`. Prewarming was off. We ran one warm-up per tool with Sap tracing enabled, then rotated all six orders with warm caches and tracing off for 24 rounds per clean small checkout and 12 per other case.

All 972 measured checkouts and 51 warm-ups passed. Outside the timer we checked the commit, branch, staged entries, contents, modes, symlinks and distinct file identities. We required nonzero shared references from `git sap stats` for each Sap run, removed each worktree and branch, and checked that the source files and index stayed unchanged within each case.

### Overlapping Git queries on small repositories

Sap `8df255b` read `sap.include` while inspecting the source. When creating a clean worktree on a branch, it also checked for an existing registration while rechecking the source under the registration lock. In these runs Git verified the private index before that lock and the new worktree’s `HEAD` after registration.

Median milliseconds to create **one new branch and worktree**, including the first `git status --porcelain --untracked-files=no`:

| Repository | Other linked worktrees | Git | Sap 0.4.0 | Sap `8df255b` |
| --- | ---: | ---: | ---: | ---: |
| Workers starter (6 files) | 0 | 41.6 | 92.8 | 88.1 |
| Workers starter | 1 | 41.7 | 98.9 | 85.5 |
| git-twig (45 files) | 0 | 50.6 | 99.0 | 90.8 |
| git-twig | 1 | 49.6 | 105.4 | 90.7 |
| Axo (2,083 files) | 0 | 478.1 | 213.1 | 209.9 |
| Axo | 1 | 484.9 | 220.0 | 209.0 |

With one linked worktree, Sap took about **14% less time** on both small repositories. Git still had the lowest median on those two trees. With no sibling, Sap already skips `git worktree list`, so only the first overlap helps. The new build beat 0.4.0 in nine of twelve rounds on git-twig without a sibling and seven of twelve on Axo without a sibling.

We used the [same input trees](../twig-results/README.md#inputs-and-samples) on an M1 Pro with APFS, Git 2.98.0 and Blood 0.0.30 release builds. We disabled global and system Git configuration, prewarming and profiling. From a clean `repo` on `main`, we ran `git sap new -b fix` and `git worktree add -b fix <path>`, passing Git the absolute path to the same `repo-fix` folder. The optional sibling was a detached checkout of `HEAD`. With warm filesystem caches, we ran one warm-up per tool, then all six orders twice.

Outside the timer we checked the commit, branch, staged entries, file contents, modes, symlinks and independent file identities. For Sap we also required `stats` to report nonzero shared references across the repository. We removed the worktree and branch after each trial.

### Spreading file work across directories

On Pulumi docs, eight consecutive file claims used to span 1.94 directories on average. With [interleaving](development.md#profile-a-checkout), all 14,803 groups of eight consecutive claims spanned eight directories. This may reduce contention on APFS. Workers can still finish in any order.

The table compares directory order with interleaving. Both Blood 0.0.23 release builds used eight workers on the same M1 Pro with the [same inputs](../twig-results/README.md). We alternated which build ran first over eight warm-cache rounds per repository, with profiling on and prewarming off. On Pulumi we ran 12 more rounds, adding a third build and testing all six orders twice.

| Checkout | Median creation plus first status, before → after | Median time saved per pair | Faster rounds |
| --- | ---: | ---: | ---: |
| Pulumi docs | 1,472.6 ms → 1,369.1 ms | 100.5 ms | 19/20 |
| Axo | 261.8 ms → 248.5 ms | 9.1 ms | 6/8 |
| `playground` | 592.4 ms → 574.7 ms | 12.4 ms | 7/8 |

We calculated savings within each round before taking the median. On Pulumi the file worker phase alone saved a median 96.1 ms per pair. On Axo one of the six wins was less than 0.1 ms.

The third build was a prototype that copied jobs into a second list, interleaving 12 sections. Computing each position as needed with one section per worker was faster in 9 of 12 rounds and avoids that allocation.

All 84 timed worktrees and nine warm-ups passed the [same checks](../twig-results/README.md#what-the-harness-checks). All builds shared the same number of files and used the same private space on each repository.

### Avoiding a second read of LF text

Sap used to leave the index’s stat fields empty for every clone subject to LF normalization. That made `git update-index` read those files again. Sap now checks for carriage returns while [hashing the clone](../src/checkout/blob.blood). If the bytes match the commit and there are no carriage returns, LF normalization can’t change the file. Sap fills the stat fields. In the runs below Git checked every file containing a carriage return. Current builds can also [recognize binary data](development.md#how-sap-creates-a-worktree) under `text=auto`.

We compared release builds before and after this change on the same M1 Pro. Each row gives the median of four warm-cache rounds, alternating which build went first. **Ready** includes `git sap new --detach <path> HEAD` and the first `git status --porcelain --untracked-files=no`. The refresh is part of that time.

| Checkout | Index refresh, before → after | Ready, before → after | Speedup | Private file data, both |
| --- | ---: | ---: | ---: | ---: |
| OpenClaw | 6.51 s → 323 ms | 12.01 s → 5.76 s | 2.09× | 7.20 MiB |
| Pulumi docs | 180 ms → 35 ms | 1.55 s → 1.40 s | 1.10× | 2.05 MiB |
| Synthetic LF-only CSV | 1.36 s → 7.8 ms | 1,497 ms → 147 ms | 10.21× | 32 KiB |

The synthetic case isolates the cost of the second read: 64 generated CSV files of 5.5 MiB each, in two directories, with `* text=auto eol=lf`. The refresh took 91% of the original time. On OpenClaw it took 54%, and on Pulumi just 12%. The two real repositories used the [same pinned commits and checkout checks](../twig-results/README.md#what-the-harness-checks) as above. All 24 timed worktrees and six warm-ups matched Git. The number of shared files stayed the same in every pair.

### Earlier worker and cloning changes

An earlier experiment compared Git, the original Sap binary and the optimized build. It used `playground` at `93f86f2d` and `git status --porcelain=v1 -z`, which includes untracked files. The tables above use a newer `playground` commit for `HEAD` and skip the untracked scan.

The original Sap divided the file count evenly among six workers. On `playground`, the busiest got 97 MiB and the lightest got 33 MiB. Each finished cloning its batch before starting Git to verify it. The new workers take one file at a time and verify it as they go.

### Creation plus first status

Medians in milliseconds over six rounds, one for each possible ordering of the three commands.

| Checkout | Git | Original Sap | Sap | Reduction vs original |
| --- | ---: | ---: | ---: | ---: |
| 32 × 1 KiB | **36.0** | 113.8 | 77.3 | 32% |
| 2,048 × 4 KiB | 409.3 | 379.6 | **194.1** | 49% |
| 64 × 2 MiB | 479.3 | 235.0 | **110.2** | 53% |
| `playground` at `93f86f2d` | 1,954.6 | 1,268.9 | **612.3** | 52% |

### Creation alone

Both Sap builds shared the same number of files and used the same private space on every fixture. Creation times are in milliseconds. Space was measured after status.

| Checkout | Git | Original Sap | Sap | Private file data, Git → Sap | Shared files |
| --- | ---: | ---: | ---: | ---: | ---: |
| 32 × 1 KiB | **25.7** | 102.0 | 67.7 | 156 → 24 KiB | 32 |
| 2,048 × 4 KiB | 333.0 | 361.9 | **173.9** | 8,392 → 196 KiB | 2,048 |
| 64 × 2 MiB | 127.3 | 224.1 | **98.0** | 131,104 → 28 KiB | 64 |
| `playground` | 1,216.3 | 1,199.0 | **540.7** | 369,292 → 572 KiB | 4,673 |

On `playground`, almost all the improvement came during creation. First status took 69.8 ms before and 71.1 ms after. Creation CPU fell 44%, from 3.19 to 1.78 CPU-seconds. Git used 1.19. Sap spent 238 ms in user code and 1,549 ms in the kernel (separate medians).

### What helped

These exploratory trials ran the executables directly with profiling enabled. Each median includes the first status.

- **Work distribution and hashing.** Streaming paths to eight Git processes took 1,018 ms on `playground`. Blood workers claiming one file at a time and using CommonCrypto took 799 ms in the same three-round trial. User CPU during creation fell from 1,065 to 248 ms.
- **Directory cloning.** In four rounds with eight workers, individual clones took 284 ms for the 2,048-file fixture. Batching eligible directories took 175 ms. On `playground` the same change reduced 788 ms to 673 ms. Sap also overlaps the repository and config queries and skips an extra disk flush for the intermediate index that Git replaces.
- **Tuning.** The 128 MiB fixture took 121 ms with memory mapping and 101 ms with buffered reads. Raising the requested thread count from 8 to 12 or 16 gave no consistent benefit. `--opt 3 --lto thin` gave mixed results, so we kept the ordinary Blood release build.

### Run the local benchmark

After [building locally](development.md#build-locally), run these from `sap/` on APFS:

```sh
cd tools
blood run --release
blood run --release -- --rounds 6 --repo /path/to/your/repo --json my-runs.json
```

The default run covers only the synthetic fixtures. `--repo` adds a temporary clone of the supplied repository’s current `HEAD`. To compare two releases, save the old executable as `git-sap` in another directory and pass `--baseline /path/to/old/git-sap`. Choose a new file for `--json`. The [saved results](../benchmarks.json) include both binary checksums.

The [harness](../tools/bench/local.blood) uses deterministic pseudorandom file contents and the same APFS allocation method as the [Twig comparison](../twig-results/README.md). It starts a fresh process for every command, checks the source and destination and rejects Sap runs that fall back or share nothing. Filesystem caches stay warm. The initial `playground` run took 652 ms and was excluded. Measured runs ranged from 594 to 634 ms.
