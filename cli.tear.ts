import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

function repository(dir: string, notePath = "note", trace = false) {
  const base = mkdtempSync(`${realpathSync(dir)}/trial-`)
  const cwd = `${base}/orchard`
  mkdirSync(cwd)
  const env = {
    PATH: process.env.PATH!, HOME: cwd, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", SAP_TRACE: trace ? "1" : "0",
    GIT_AUTHOR_NAME: "Sap", GIT_AUTHOR_EMAIL: "sap@example.org",
    GIT_COMMITTER_NAME: "Sap", GIT_COMMITTER_EMAIL: "sap@example.org",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  }
  const run = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd, env })
  const git = (...args: string[]) => {
    const p = run(...args)
    if (!p.success) throw Error(p.stderr.toString())
    return p.stdout.toString()
  }
  git("init", "--template=", "-q", "-b", "main")
  writeFileSync(`${cwd}/asset`, "unchanged")
  return {
    cwd, git, run,
    close() { rmSync(base, { recursive: true }) },
    commit(note: string) {
      writeFileSync(`${cwd}/${notePath}`, note)
      git("add", ".")
      git("commit", "-qm", note)
    },
    dirtySource() {
      writeFileSync(`${cwd}/${notePath}`, "staged")
      git("add", notePath)
      writeFileSync(`${cwd}/${notePath}`, "unstaged")
      const index = readFileSync(`${cwd}/.git/index`)
      return () => readFileSync(`${cwd}/${notePath}`, "utf8") === "unstaged" &&
        readFileSync(`${cwd}/.git/index`).equals(index)
    },
  }
}

// Two valid branches compete for the same path, inferred or explicit.
const branches = ["feature/auth", "feature-auth"]
const path = "../orchard-feature-auth"
type Action = { op: "new" | "add" | "reopen", branch: string } | { op: "edit" | "restore" | "remove" }
type State = { created: string[], active: string, dirty: boolean }

function open(dir: string) {
  const { cwd, git, run, commit, dirtySource, close } = repository(dir)
  commit("committed")
  const sourceIntact = dirtySource()
  return {
    close,
    act(a: Action) {
      switch (a.op) {
        case "new": return run("sap", "new", "-b", a.branch).success
        case "add": return run("sap", "add", "-b", a.branch, path).success
        case "reopen": return run("sap", "new", path, a.branch).success
        case "remove": return run("sap", "remove", path).success
        case "restore": return run("-C", path, "restore", "note").success
        case "edit": writeFileSync(`${cwd}/${path}/note`, "edited"); return true
      }
    },
    observe() {
      const refs = git("for-each-ref", "--format=%(refname:short)", "refs/heads").trim().split("\n")
      const list = git("sap", "list", "--porcelain", "-z")
      const note = `${cwd}/${path}/note`
      return {
        branches: refs.sort(),
        active: list.split("\0").filter(s => s.startsWith("branch refs/heads/"))
          .map(s => s.slice("branch refs/heads/".length)).sort(),
        note: existsSync(note) ? readFileSync(note, "utf8") : null,
        sourceIntact: sourceIntact(),
        stages: readdirSync(`${cwd}/.git`).filter(name => name.startsWith("sap-stage-")),
      }
    },
  }
}

const repo = host({
  open: ctx => open(ctx.dataDir),
  close: app => app.close(),
  act: (app, action: Action) => app.act(action),
  observe: app => app.observe(),
})

export default test<Action, State, { repo: typeof repo }>({
  id: "sap-worktrees", maxSteps: 8, hosts: { repo },
  state: () => ({ created: ["main"], active: "", dirty: false }),
  choices({ state: s }) {
    const options: Choice<Action>[] = []
    for (const branch of branches) {
      options.push(choice({ op: "new", branch }), choice({ op: "add", branch }))
    }
    if (s.active) {
      options.push(choice({ op: "remove" }, 3), choice({ op: s.dirty ? "restore" : "edit" }, 3))
    } else {
      for (const branch of branches) {
        if (s.created.includes(branch)) options.push(choice({ op: "reopen", branch }, 3))
      }
    }
    return options
  },
  act(w, a) { w.hosts.repo.send(a) },
  reply({ state: s }, { action: a }, ok) {
    if (a.op === "new" || a.op === "add") {
      expect(ok, "new-branch").toEqual(!s.active && !s.created.includes(a.branch))
      if (ok) { s.created.push(a.branch); s.active = a.branch }
    } else if (a.op === "remove") {
      expect(ok, "protect-edits").toEqual(!s.dirty)
      if (ok) s.active = ""
    } else {
      assert(ok === true, "valid-command")
      if (a.op === "reopen") s.active = a.branch
      else s.dirty = a.op === "edit"
    }
  },
  check({ state: s, snapshots: { repo: actual }, collect }) {
    expect(actual.branches, "branch-retention").toEqual([...s.created].sort())
    expect(actual.active, "listed-branches").toEqual(s.active ? ["main", s.active].sort() : ["main"])
    expect(actual.note, "worktree-contents").toEqual(s.active ? (s.dirty ? "edited" : "committed") : null)
    assert(actual.sourceIntact, "source-intact")
    expect(actual.stages, "no-leaked-stage").toEqual([])
    if (s.dirty) collect("dirty")
    if (s.created.length > 1 && !s.active) collect("removed")
    if (s.created.length === 3) collect("both-branches")
  },
})

// A branch keeps its starting commit. Each checkout gets a fresh copy of the
// invoking worktree's ignored files, even if the upstream has since moved.
type Tip = "base" | "tip"
type BranchAction =
  | { op: "branch", from: "origin/main" | "HEAD~1" | "HEAD" }
  | { op: "move-origin", to: Tip }
  | { op: "missing" | "remove" | "reopen" | "change-source" | "change-copy" }
type BranchState = {
  origin: Tip
  branch: { at: Tip, upstream: string } | null
  source: number
  copy: string | null
  rejected: boolean
  last: BranchAction["op"] | null
}

function openBranches(dir: string) {
  const { cwd, git, run, commit, dirtySource, close } = repository(dir)
  writeFileSync(`${cwd}/.gitignore`, "cache/\nmissing/\n")
  commit("base")
  commit("tip")
  const ids = { base: git("rev-parse", "HEAD~1").trim(), tip: git("rev-parse", "HEAD").trim() }
  git("remote", "add", "origin", ".")
  git("update-ref", "refs/remotes/origin/main", ids.base)
  const sourceIntact = dirtySource()
  const source = `${cwd}/cache/data`
  const target = path
  const copy = `${cwd}/${target}/cache/data`
  mkdirSync(`${cwd}/cache`)
  let version = 0
  writeFileSync(source, String(version))
  return {
    close,
    act(a: BranchAction) {
      switch (a.op) {
        case "branch": {
          const start = { HEAD: [], "origin/main": ["--from", "origin/main"], "HEAD~1": [target, "HEAD~1"] }[a.from]
          const p = run("sap", "new", "-b", "feature/auth", ...start, "--include", "cache", "--print-path")
          return p.success && p.stdout.toString() === `${resolve(cwd, target)}\n`
        }
        case "move-origin": return run("update-ref", "refs/remotes/origin/main", ids[a.to]).success
        case "missing": {
          const p = run("sap", "new", "-b", "feature/auth", target, "origin/main", "--include=cache", "--include=missing", "--print-path")
          return p.exitCode === 1 && !p.stdout.length && p.stderr.toString().includes("--include") && p.stderr.toString().includes("missing")
        }
        case "remove": return run("sap", "remove", target).success
        case "reopen": return run("sap", "add", "--include=cache/", target, "feature/auth").success
        case "change-source": writeFileSync(source, String(++version)); return true
        case "change-copy": writeFileSync(copy, "local"); return true
      }
    },
    observe() {
      const present = existsSync(`${cwd}/${target}`)
      return {
        ids, present,
        refs: git("for-each-ref", "--format=%(refname:short):%(objectname):%(upstream:short)").trim().split("\n"),
        registered: git("sap", "list", "--porcelain", "-z").split("\0").filter(s => s.startsWith("branch ")),
        note: present ? readFileSync(`${cwd}/${target}/note`, "utf8") : null,
        status: present ? git("-C", target, "status", "--porcelain") : "",
        sourceIntact: sourceIntact(),
        source: readFileSync(source, "utf8"),
        copy: existsSync(copy) ? readFileSync(copy, "utf8") : null,
        stages: readdirSync(`${cwd}/.git`).filter(name => name.startsWith("sap-stage-")),
      }
    },
  }
}

const history = host({
  open: ctx => openBranches(ctx.dataDir),
  close: app => app.close(),
  act: (app, action: BranchAction) => app.act(action),
  observe: app => app.observe(),
})

export const branching = test<BranchAction, BranchState, { repo: typeof history }>({
  id: "sap-branches", maxSteps: 12, hosts: { repo: history },
  state: () => ({ origin: "base", branch: null, source: 0, copy: null, rejected: false, last: null }),
  choices({ state: s }) {
    const options: Choice<BranchAction>[] = [
      choice({ op: "move-origin", to: s.origin === "base" ? "tip" : "base" }, 2),
      choice({ op: "change-source" }, 2),
    ]
    if (s.copy !== null) {
      options.push(choice({ op: "remove" }, 4))
      if (s.copy !== "local") options.push(choice({ op: "change-copy" }, 3))
    } else if (s.branch) {
      options.push(choice({ op: "reopen" }, 5))
    } else {
      options.push(choice({ op: "branch", from: "origin/main" }, 5),
        choice({ op: "branch", from: "HEAD~1" }, 2), choice({ op: "missing" }, 4),
        choice({ op: "branch", from: "HEAD" }, 2))
    }
    return options
  },
  act(w, a) { w.hosts.repo.send(a) },
  reply({ state: s }, { action: a }, ok) {
    assert(ok === true, a.op)
    s.last = a.op
    switch (a.op) {
      case "branch":
        s.branch = a.from === "origin/main" ? { at: s.origin, upstream: a.from }
          : { at: a.from === "HEAD" ? "tip" : "base", upstream: "" }
        s.copy = String(s.source)
        break
      case "move-origin": s.origin = a.to; break
      case "missing": s.rejected = true; break
      case "remove": s.copy = null; break
      case "reopen": s.copy = String(s.source); break
      case "change-source": s.source++; break
      case "change-copy": s.copy = "local"; break
    }
  },
  check({ state: s, snapshots: { repo: actual }, collect }) {
    const { ids } = actual
    const refs = [`main:${ids.tip}:`, `origin/main:${ids[s.origin]}:`]
    if (s.branch) refs.unshift(`feature/auth:${ids[s.branch.at]}:${s.branch.upstream}`)
    expect(actual.refs, "branch-tips-and-upstreams").toEqual(refs)
    const active = s.copy !== null
    const main = "branch refs/heads/main"
    expect(actual.registered, "registrations").toEqual(active ? [main, "branch refs/heads/feature/auth"] : [main])
    expect(actual.present, "destination").toEqual(active)
    expect(actual.note, "selected-commit").toEqual(active && s.branch ? s.branch.at : null)
    expect(actual.status, "clean-checkout").toEqual("")
    assert(actual.sourceIntact, "source-intact")
    expect(actual.source, "source-cache").toEqual(String(s.source))
    expect(actual.copy, "included-cache").toEqual(s.copy)
    expect(actual.stages, "no-leaked-stage").toEqual([])
    if (s.last === "branch" && s.branch) {
      if (s.branch.upstream) collect("remote")
      else collect(s.branch.at === "tip" ? "head" : "ancestor")
    }
    if (s.last === "branch" && s.rejected) collect("created-after-rejection")
    if (s.last === "reopen" && s.branch?.upstream && s.branch.at !== s.origin) collect("reopened-after-move")
    if (s.last === "change-source" && active) collect("updated-source")
    if (s.last === "change-copy") collect("edited-copy")
  },
})

// Each successful fork freezes two distinct layers. A later source edit
// must leave every existing copy alone, including its untracked selection.
type Layers = { staged: string, working: string, extra: string | null, cache: boolean, branch: string }
type ForkAction =
  | { op: "fork", slot: number, extra: boolean }
  | { op: "batch", slots: number[], extra: boolean, cache: boolean }
  | { op: "write" | "write-extra" | "stage" | "restore" | "remove", slot: number }
type ForkState = { slots: (Layers | null)[], writes: number }

function openForks(dir: string) {
  // Four tracked files allow a directory clone only when the untracked
  // sibling is selected too. Exercise both paths with the same edits.
  const note = "src/note"
  const { cwd, git, run, commit, dirtySource, close } = repository(dir, note)
  mkdirSync(`${cwd}/src`)
  writeFileSync(`${cwd}/.gitignore`, "cache/\n")
  for (const name of ["a", "b", "c"]) writeFileSync(`${cwd}/src/${name}`, name)
  commit("base")
  dirtySource()
  writeFileSync(`${cwd}/src/extra`, "private")
  mkdirSync(`${cwd}/cache`)
  writeFileSync(`${cwd}/cache/data`, "build")
  git("config", "--local", "sap.include", "cache")
  const dirs = [cwd, ...[1, 2, 3].map(i => `${cwd}-agent-${i}`)]
  let version = 0
  let unchanged = true
  return {
    close,
    act(a: ForkAction) {
      if (a.op === "batch") {
        const index = readFileSync(`${cwd}/.git/index`)
        const branches = a.slots.flatMap(i => ["-b", `agent/${i}`])
        const result = run("sap", "fork", ...branches, "--print-path",
          ...(a.extra ? ["--untracked"] : []), ...(a.cache ? [] : ["--no-include"]))
        const paths = a.slots.map(i => `${dirs[i]}\n`).join("")
        unchanged &&= readFileSync(`${cwd}/.git/index`).equals(index) &&
          result.stdout.toString() === (result.success ? paths : "")
        return result.success
      }
      const target = dirs[a.slot]
      switch (a.op) {
        case "fork": {
          const index = readFileSync(`${cwd}/.git/index`)
          const result = run("sap", "fork", "-d", target, "--print-path", ...(a.extra ? ["--untracked"] : []))
          unchanged &&= readFileSync(`${cwd}/.git/index`).equals(index) &&
            result.stdout.toString() === (result.success ? `${target}\n` : "")
          return result.success
        }
        case "write": writeFileSync(`${target}/${note}`, `edit-${++version}`); return true
        case "write-extra": writeFileSync(`${target}/src/extra`, `extra-${++version}`); return true
        case "stage": return run("-C", target, "add", note).success
        case "restore": return run("-C", target, "restore", note).success
        case "remove": {
          const branch = git("-C", target, "branch", "--show-current").trim()
          git("sap", "remove", "--force", target)
          if (branch) git("branch", "-D", branch)
          return true
        }
      }
    },
    observe() {
      const stats = git("sap", "stats").split("\n").slice(0, 3)
      return {
        unchanged,
        stats,
        slots: dirs.map(root => existsSync(root) ? {
          working: readFileSync(`${root}/${note}`, "utf8"),
          staged: git("-C", root, "show", `:${note}`),
          extra: existsSync(`${root}/src/extra`) ? readFileSync(`${root}/src/extra`, "utf8") : null,
          cache: existsSync(`${root}/cache/data`) && readFileSync(`${root}/cache/data`, "utf8") === "build",
          branch: git("-C", root, "branch", "--show-current").trim(),
        } : null),
        heads: git("for-each-ref", "--format=%(refname:short)", "refs/heads").trim().split("\n"),
        registered: git("worktree", "list", "--porcelain", "-z").split("\0").filter(s => s.startsWith("worktree ")).length,
        stages: readdirSync(`${cwd}/.git`).filter(name => name.startsWith("sap-stage-")),
      }
    },
  }
}

const forkRepo = host({
  open: ctx => openForks(ctx.dataDir),
  close: app => app.close(),
  act: (app, action: ForkAction) => app.act(action),
  observe: app => app.observe(),
})

export const forks = test<ForkAction, ForkState, { repo: typeof forkRepo }>({
  id: "sap-forks", maxSteps: 14, hosts: { repo: forkRepo },
  state: () => ({ slots: [{ staged: "staged", working: "unstaged", extra: "private", cache: true, branch: "main" }, null, null, null], writes: 0 }),
  choices({ state: s }) {
    const options: Choice<ForkAction>[] = []
    for (const slots of [[2, 1], [1, 3], [3, 2, 1]]) {
      for (const extra of [true, false]) for (const cache of [true, false]) {
        options.push(choice({ op: "batch", slots, extra, cache }, slots.every(i => !s.slots[i]) ? 4 : 1))
      }
    }
    s.slots.forEach((current, slot) => {
      if (slot) {
        for (const extra of [true, false]) options.push(choice({ op: "fork", slot, extra }, current ? 1 : 5))
        if (current) options.push(choice({ op: "remove", slot }, 2))
      }
      if (current) {
        options.push(choice({ op: "write", slot }, 3))
        if (current.extra !== null) options.push(choice({ op: "write-extra", slot }, 2))
        if (current.working !== current.staged) {
          options.push(choice({ op: "stage", slot }, 2), choice({ op: "restore", slot }))
        }
      }
    })
    return options
  },
  act(w, a) { w.hosts.repo.send(a) },
  reply({ state: s }, { action: a }, ok) {
    if (a.op === "batch") {
      expect(ok, "all-destinations-free").toEqual(a.slots.every(i => s.slots[i] === null))
      const source = s.slots[0]!
      if (ok) for (const i of a.slots) {
        s.slots[i] = { ...source, extra: a.extra ? source.extra : null, cache: a.cache, branch: `agent/${i}` }
      }
      return
    }
    const slot = s.slots[a.slot]
    if (a.op === "fork") {
      expect(ok, "only-new-paths").toEqual(slot === null)
      const source = s.slots[0]!
      if (ok) s.slots[a.slot] = { ...source, extra: a.extra ? source.extra : null, branch: "" }
      return
    }
    assert(ok === true, a.op)
    if (a.op === "remove") s.slots[a.slot] = null
    else if (a.op === "write") slot!.working = `edit-${++s.writes}`
    else if (a.op === "write-extra") slot!.extra = `extra-${++s.writes}`
    else if (a.op === "stage") slot!.staged = slot!.working
    else slot!.working = slot!.staged
  },
  check({ state: s, snapshots: { repo: actual }, collect }) {
    expect(actual.slots, "copies-and-indexes").toEqual([...s.slots])
    // The fixture only writes short ASCII strings. Derive lengths from
    // modeled contents independently of the filesystem and APFS block size.
    const files = s.slots.flatMap(slot => slot ? [
      "unchanged", "cache/\n", "a", "b", "c", slot.working,
      ...(slot.extra === null ? [] : [slot.extra]), ...(slot.cache ? ["build"] : []),
    ] : [])
    expect(actual.stats, "worktree-usage").toEqual([
      `Worktrees: ${s.slots.filter(Boolean).length}`, `Regular files: ${files.length}`,
      `Logical size: ${files.join("").length} B`,
    ])
    expect(actual.heads, "no-stray-branches").toEqual(s.slots.flatMap(slot => slot?.branch ? [slot.branch] : []).sort())
    if (s.slots.slice(1).filter(slot => slot?.branch).length >= 2) collect("batch")
    expect(actual.registered, "registrations").toEqual(s.slots.filter(Boolean).length)
    assert(actual.unchanged, "source-index-and-print-path")
    expect(actual.stages, "no-leaked-stage").toEqual([])
    if (actual.registered === 4) collect("three-agents")
    if (s.slots.some(slot => slot && slot.staged !== s.slots[0]!.staged)) collect("diverged")
    if (s.slots.some(slot => slot && slot.extra !== null && slot.extra !== s.slots[0]!.extra)) collect("independent-extra")
  },
})

// Each edit changes a rule that is inactive on main. The bytes written at
// checkout must stay put even when a later edit changes the effective config.
const settings = {
  identity: "[user]\n email = topic@example.org\n",
  windows: "[core]\n autocrlf = true\n",
  nested: "[include]\n path = windows\n",
  missing: null,
}
type Setting = keyof typeof settings
type Checkout = "new" | "include" | "fork"
type ConfigAction = { op: "configure", setting: Setting } | { op: Checkout | "remove" }
type ConfigState = {
  setting: Setting
  checkout: Checkout | null
  note: string | null
  refused: boolean
}

function openConfig(dir: string) {
  const { cwd, git, run, commit, dirtySource, close } = repository(dir, "note", true)
  writeFileSync(`${cwd}/.gitignore`, "cache/\n")
  commit("clean\n")
  const intact = dirtySource()
  mkdirSync(`${cwd}/cache`)
  writeFileSync(`${cwd}/cache/data`, "build")
  const file = `${cwd}/.git/conditional`
  writeFileSync(file, settings.identity)
  writeFileSync(`${cwd}/.git/windows`, settings.windows)
  git("config", "includeIf.onbranch:topic.path", "conditional")
  const target = resolve(cwd, "../trial")
  return {
    close,
    act(a: ConfigAction) {
      if (a.op === "configure") {
        const value = settings[a.setting]
        if (value === null) rmSync(file, { force: true })
        else writeFileSync(file, value)
        return "configured"
      }
      if (a.op === "remove") {
        git("worktree", "remove", "--force", target)
        git("branch", "-D", "topic")
        return "removed"
      }
      const extra = a.op === "include" ? ["--include", "cache"] : []
      const p = run("sap", a.op === "fork" ? "fork" : "new", "-b", "topic", target, ...extra)
      const log = p.stderr.toString()
      if (!p.success) return p.exitCode === 1 && log.includes("conditional") ? "refused" : "error"
      return log.includes("sap: APFS:") ? "shared" : "delegated"
    },
    observe() {
      const present = existsSync(target)
      const cache = `${target}/cache/data`
      return {
        present, intact: intact(),
        note: present ? readFileSync(`${target}/note`, "utf8") : null,
        staged: present ? git("-C", target, "show", ":note") : null,
        cache: existsSync(cache) ? readFileSync(cache, "utf8") : null,
        branches: git("for-each-ref", "--format=%(refname:short)", "refs/heads").trim().split("\n"),
        registered: git("worktree", "list", "--porcelain", "-z").split("\0").filter(s => s.startsWith("branch ")),
        stages: readdirSync(`${cwd}/.git`).filter(name => name.startsWith("sap-stage-")),
      }
    },
  }
}

const configRepo = host({
  open: ctx => openConfig(ctx.dataDir),
  close: app => app.close(),
  act: (app, action: ConfigAction) => app.act(action),
  observe: app => app.observe(),
})

export const config = test<ConfigAction, ConfigState, { repo: typeof configRepo }>({
  id: "sap-config", maxSteps: 14, hosts: { repo: configRepo },
  state: () => ({ setting: "identity", checkout: null, note: null, refused: false }),
  choices({ state: s }) {
    const options: Choice<ConfigAction>[] = []
    for (const setting of Object.keys(settings) as Setting[]) {
      if (setting !== s.setting) options.push(choice({ op: "configure", setting }))
    }
    if (s.checkout) options.push(choice({ op: "remove" }, 5))
    else for (const op of ["new", "include", "fork"] as const) options.push(choice({ op }, 2))
    return options
  },
  act(w, a) { w.hosts.repo.send(a) },
  reply({ state: s }, { action: a }, result) {
    if (a.op === "configure") {
      expect(result, "config-edit").toEqual("configured")
      s.setting = a.setting
    } else if (a.op === "remove") {
      expect(result, "cleanup").toEqual("removed")
      s.checkout = s.note = null
    } else {
      const expected = s.setting === "identity" ? "shared" : a.op === "new" ? "delegated" : "refused"
      expect(result, "checkout-policy").toEqual(expected)
      if (expected === "refused") { s.refused = true; return }
      s.checkout = a.op
      const crlf = s.setting === "windows" || s.setting === "nested"
      s.note = a.op === "fork" ? "unstaged" : crlf ? "clean\r\n" : "clean\n"
    }
  },
  check({ state: s, snapshots: { repo: actual }, collect }) {
    const refs = s.checkout ? ["main", "topic"] : ["main"]
    expect(actual.branches, "branch-creation").toEqual(refs)
    expect(actual.registered, "registrations").toEqual(refs.map(name => `branch refs/heads/${name}`))
    expect(actual.present, "destination").toEqual(!!s.checkout)
    expect(actual.note, "checkout-bytes").toEqual(s.note)
    expect(actual.staged, "index-bytes").toEqual(s.checkout === "fork" ? "staged" : s.checkout ? "clean\n" : null)
    expect(actual.cache, "ignored-build").toEqual(s.checkout === "include" ? "build" : null)
    expect(actual.stages, "no-leaked-stage").toEqual([])
    assert(actual.intact, "source-intact")
    if (s.checkout && s.refused) collect("retry-after-refusal")
    if (s.note === "clean\r\n") collect("converted")
    if (s.checkout) collect(s.checkout)
  },
})
