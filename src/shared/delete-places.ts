// Where each kind of deletion lands: the words of one command turned into the folders, branches or
// repositories it would touch, from what the shell may hold there (see delete-scope.ts).
import { base, commandKinds, gitSub, shellActions, SHELLS } from './actions'
import type { DeleteScope } from './delete-scope'
import { HIDDEN_DELETE, plain, raw, text, unsure, type Word } from './shell-words'

// The folders of the agent's own computer whose insides can be wiped.
const ROOTS = ['/work', '/tmp', '/var/tmp']
// Branches and tags nobody deletes on their own.
const KEPT_BRANCH = /^(head|main|master|develop|dev|staging|trunk|prod|production|releases?|homolog|hotfix)$|^(releases?|hotfix)[/-]|^(production|prod)\//i
// A version, as a tag or a release branch is named: "v1", "1.2.3", "2026.12.18".
const VERSION = /^(v\d+(\.\d+)*|\d+(\.\d+)+)([-+].*)?$/i
export const MAX_WORDS = 64

export interface Var {
  values: string[] | null // null: not known
  sure: boolean // false: it may also be empty
}
export interface State {
  cwd: Set<string | null> // every folder the shell may be in; null: not known
  vars: Map<string, Var>
  errexit: boolean
}
export interface Run {
  found: Set<DeleteScope>
  placed: number // commands that delete which were looked at
  otherPush: boolean // a push that does more than delete remote refs
  oddGit: boolean // a git subcommand not written plainly: it may be any
  linked: boolean // a link was made: ".." no longer reads as written
  badLink: boolean // a link that may lead out of the folders above
  loops: number
}
// What a word can turn into. `empty`: it may also vanish (an unquoted or possibly unset variable).
export type Value = { list: string[]; empty: boolean } | null

// {a,b} written out in full; null for a range, nesting or anything unbalanced. {} and {name} stay as written.
function braces(v: string): string[] | null {
  if (/[{}]/.test(v.replace(/\{[^{}]*\}/g, ''))) return null
  let out = ['']
  for (const [i, piece] of v.split(/(\{[^{}]*\})/).entries()) {
    const group = i % 2 ? piece.slice(1, -1) : undefined
    if (group?.includes('..')) return null
    const alts = group?.includes(',') ? group.split(',') : [piece]
    if (out.length * alts.length > MAX_WORDS) return null
    out = out.flatMap((a) => alts.map((b) => a + b))
  }
  return out
}

export function resolve(word: Word, s: State): Value {
  let list = ['']
  let empty = false
  const written = word.filter((p) => !(p.k === 'lit' && p.v === '')) // the empty text a quote opens with
  const only = written.length === 1
  for (let at = 0; at < written.length; at++) {
    const p = written[at]!
    let next: string[]
    if (p.k === 'lit') {
      const b = p.q ? [p.v] : braces(p.v)
      if (!b || (!p.q && at === 0 && b.some((x) => x.startsWith('~')))) return null
      next = b
    } else if (p.k === 'sub') {
      const made = mktemp(p.src)
      if (made === undefined || !only) return null
      empty = true // a failed one leaves it empty, whatever "set -e" says
      next = [made]
    } else if (p.k === 'var') {
      let values: string[]
      if (p.n === 'PWD') {
        if (s.cwd.has(null)) return null
        values = [...s.cwd] as string[]
      } else {
        const v = s.vars.get(p.n)
        if (!v?.values || (!v.sure && !only)) return null
        values = v.values
        if (!v.sure || values.includes('')) empty = true
      }
      if (!p.q && values.some((x) => /[ \t\n]/.test(x))) {
        if (!only) return null
        values = values.flatMap((x) => x.split(/[ \t\n]+/).filter(Boolean))
      }
      next = values
    } else return null
    if (list.length * next.length > MAX_WORDS) return null
    list = list.flatMap((a) => next.map((b) => a + b))
  }
  return { list, empty }
}

// The only substitution whose result is known: a new file or folder inside the folders above.
export function mktemp(src: string): string | undefined {
  const m = /^\s*mktemp((?:\s+-[dqu]+)*)(?:\s+(["']?)([^\s"'$`<>|;&()*?[\]{}~]+)\2)?\s*$/.exec(src)
  if (!m) return undefined
  const template = m[3]
  if (!template) return '/tmp/tmp.XXXXXXXXXX'
  return template.startsWith('/') && template.includes('XXX') && !template.includes('..') && inside(parts(template)) ? template : undefined
}

// ---------- paths ----------

// The normalised parts of an absolute path, or null when ".." or a hidden-file pattern could lead out.
export function parts(path: string): string[] | null {
  const out: string[] = []
  for (const s of path.split('/')) {
    if (!s || s === '.') continue
    if (s === '..') {
      if (/[*?[]/.test(out.pop() ?? '')) return null
    } else {
      if (s.startsWith('.') && /[*?[]/.test(s)) return null
      out.push(s)
    }
  }
  return out
}

// Each folder a path may be, from every folder the shell may be in.
export const reach = (path: string, cwds: Iterable<string | null>): (string[] | null)[] =>
  path.startsWith('/') ? [parts(path)] : [...cwds].map((c) => (c === null ? null : parts(`${c}/${path}`)))

export const climbs = (path: string): boolean => path.split('/').includes('..')

// Strictly inside one of the folders above (or one of them itself, with `orRoot`).
function inside(path: string[] | null, orRoot = false): boolean {
  if (!path) return false
  const full = `/${path.join('/')}`
  for (const root of ROOTS) {
    if (orRoot && full === root) return true
    if (!full.startsWith(`${root}/`)) continue
    const first = full.slice(root.length + 1).split('/')[0]!
    if (!/[*?[]/.test(first)) return true
    // A pattern right under the root: only in a temp folder, and only after a fixed start ("/tmp/build-*").
    return root !== '/work' && /^[^.*?[][^*?[]*[*?[]/.test(first)
  }
  return false
}

const target = (path: string, s: State, run: Run): DeleteScope => (!(run.linked && climbs(path)) && reach(path, s.cwd).every((p) => inside(p)) ? 'work' : 'other')

// ---------- each command ----------

// Written so that only the shell knows whether it is an option: `$F`, `$'…'`, `$(…)`.
const hidden = (w: Word): boolean => w.find((p) => p.k !== 'lit' || p.v !== '')?.k !== 'lit' // past the empty text a quote opens with

// A link may lead a later path anywhere, so it is taken only when what it points to is inside the folders above.
export function link(args: Word[], s: State, run: Run, stdin: boolean): void {
  const rest: string[] = []
  let symbolic = false
  let ok = !stdin
  let options = true
  for (const w of args) {
    const a = text(w)
    if (a === undefined) ok = false
    else if (options && a === '--') options = false
    else if (options && a.startsWith('-')) {
      if (!/^-[sfnvT]+$/.test(a)) ok = false
      symbolic ||= a.includes('s')
    } else if (/[*?[\]{}~]/.test(a) || !a) ok = false
    else rest.push(a)
  }
  const dest = rest.length > 1 ? rest.pop() : undefined
  // With one target and a destination, it is either the link itself or a folder the link goes in.
  const either = dest !== undefined && rest.length === 1 && !/(^|\/)\.{0,2}$/.test(dest)
  const folders = dest === undefined ? [...s.cwd].map((c) => (c === null ? null : parts(c))) : reach(dest, s.cwd)
  const bases = folders.flatMap((d) => (either && d ? [d, d.slice(0, -1)] : [d]))
  const held = (t: string): boolean => {
    if (t.startsWith('/')) return !climbs(t) && inside(parts(t))
    // A relative target is read from the link's folder: ".." only at its start, and none once a link exists.
    const up = climbs(t)
    if (up && (run.linked || climbs(t.replace(/^((\.\.?)(\/|$))+/, '')))) return false
    return bases.every((b) => !!b && inside(parts(`/${b.join('/')}/${t}`)))
  }
  if (ok && symbolic && rest.length && rest.every(held)) run.linked = true
  else run.badLink = true
}

export function rmScopes(args: Word[], s: State, run: Run): { recursive: boolean; scopes: DeleteScope[] } {
  let recursive = false
  let options = true
  const scopes: DeleteScope[] = []
  let targets = 0
  for (const w of args) {
    const v = resolve(w, s)
    // Braces or a list that make flags.
    if (v && v.list.length > 1 && v.list.some((x) => x.startsWith('-'))) unsure()
    const a = v?.list.length === 1 ? v.list[0]! : raw(w)
    // It may be "-rf": unquoted it may bring its targets along, quoted only beside others.
    if (!v && options && hidden(w) && (!w[0]!.q || args.filter((a) => !raw(a).startsWith('-')).length > 1)) recursive = true
    if (options && a === '--') options = false
    // GNU takes a long option cut short ("--recur").
    else if (options && a.startsWith('-') && a.length > 1) recursive ||= /^-[a-zA-Z]*[rR]|^--r/.test(a)
    else {
      targets++
      if (!v) scopes.push('other')
      else for (const path of v.list) if (path) scopes.push(target(path, s, run))
    }
  }
  if (!targets) scopes.push('other')
  return { recursive, scopes }
}

export function findScopes(args: Word[], s: State, run: Run): DeleteScope[] {
  const all = args.map(raw)
  const exec: string[][] = []
  for (let i = 0; i < all.length; i++) {
    if (!/^-(exec|execdir|ok|okdir)$/.test(all[i]!)) continue
    let j = i + 1
    while (j < all.length && all[j] !== ';' && all[j] !== '+') j++
    exec.push(all.slice(i + 1, j))
    i = j
  }
  if (exec.some((c) => /^(ln|cp)$/.test(base(c[0] ?? '')) || SHELLS.has(base(c[0] ?? '')))) run.badLink = true
  const removes = exec.filter((c) => base(c[0] ?? '') === 'rm' || HIDDEN_DELETE.test(c.join(' ')) || /(^|\s|\/)rm\s/.test(c.join(' ')) || commandKinds(c, 0).includes('delete'))
  // A word of the expression only the shell knows may be "-delete"; -fprint and the like write over a file.
  const unread = args.some((w) => !resolve(w, s) && hidden(w)) || args.some((w, i) => all[i]!.startsWith('$') && (resolve(w, s)?.list.some((x) => x.startsWith('-')) ?? false))
  // Anything else that matters (a push, a merge…) run from here isn't looked into.
  const other = exec.some((c) => base(c[0] ?? '') !== 'rm' && commandKinds(c, 0).length > 0)
  const scopes: DeleteScope[] = unread || other || all.some((a) => /^-f(print0?|printf|ls)$/.test(a)) ? ['other'] : []
  if (!all.includes('-delete') && !removes.length) return scopes
  // Only rm of what was found: anything else it runs, or another target, is not placed.
  for (const c of removes) if (base(c[0] ?? '') !== 'rm' || c.slice(1).some((a) => a !== '{}' && !a.startsWith('-'))) scopes.push('other')
  if (all.some((a) => a === '-L' || a === '-follow' || a === '-files0-from')) scopes.push('other')
  let i = 0
  while (/^-([HLP]|O\d*|D)$/.test(all[i] ?? '')) i += all[i] === '-D' ? 2 : 1
  let starts = 0
  for (; i < args.length && !/^[-!(),]/.test(all[i]!); i++, starts++) {
    const v = resolve(args[i]!, s)
    if (!v || v.list.some((x) => x.startsWith('-'))) scopes.push('other')
    else for (const path of v.empty ? [...v.list, '.'] : v.list) if (path) scopes.push(target(path, s, run))
  }
  if (!starts) scopes.push(target('.', s, run))
  return scopes
}

// The name of a branch or tag being deleted on the server.
function refScope(ref: string): DeleteScope {
  let name = ref
  while (/^(refs\/)?(heads|tags)\//i.test(name)) name = name.replace(/^(refs\/)?(heads|tags)\//i, '')
  return !/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(name) || /\.\.|\/\/|\/\.|[./]$|^refs\//i.test(name) || KEPT_BRANCH.test(name) || VERSION.test(name) ? 'other' : 'remote'
}

const REMOTE = /^([A-Za-z0-9_][A-Za-z0-9_-]*|https:\/\/github\.com\/[\w.-]+\/[\w.-]+|git@github\.com:[\w.-]+\/[\w.-]+)$/

// Subcommands that delete with the right option or refspec.
const MAY_DELETE = /^(push|branch|tag|reset|clean|stash)$/
// Subcommands whose text argument is no command line.
const TAKES_TEXT = /^(commit|log|grep|tag|notes|merge|stash)$/

// A deletion shellActions doesn't count: it must not ride along with the ones that are allowed.
function uncounted(sub: string, rest: Word[], all: Word[], s: State, stdin: boolean): boolean {
  // A command line handed to git to run (submodule foreach, rebase -x, an alias…).
  if (!TAKES_TEXT.test(sub) && HIDDEN_DELETE.test(all.map(raw).join(' '))) return true
  if (!MAY_DELETE.test(sub)) return false
  if (stdin) return true
  return rest.some((w) => {
    const v = resolve(w, s)
    if (!v) return hidden(w) || sub === 'push'
    // An option or a refspec that came out of a variable or braces.
    if (v.list.some((x) => /^[-:+]/.test(x) && x !== raw(w))) return true
    // git takes a long option cut short: "--del", "--mirr".
    return sub === 'push' && v.list.some((x) => /^(--d|--m|--pru|-[a-zA-Z]*d|:)/.test(x))
  })
}

// Signing in to GitHub with one header, whose value moves nothing, and turning the repository's hooks off.
const SAFE_SETTING = /^(http\.(https:\/\/github\.com\/\.)?extraheader=|core\.hookspath=)/i
// Deletes only if the branch is still where the agent saw it: it can only make a deletion happen less.
const LEASE = /^--force-with-lease(=[\w./-]+(:[0-9a-f]*)?)?$/

// Only `git push [-q] <remote> --delete <names>` and `git push <remote> :<name>…`, all written out.
export function pushScopes(rest: Word[]): DeleteScope[] {
  const words: string[] = []
  let flag = false
  for (const w of rest) {
    const a = text(w)
    if (a === undefined) return ['other']
    if (a === '--delete' || a === '-d') flag = true
    else if (a.startsWith('-')) {
      if (!/^(-q|--quiet|--no-verify)$/.test(a) && !LEASE.test(a)) return ['other']
    } else words.push(a)
  }
  const [remote, ...refs] = words
  if (!remote || !REMOTE.test(remote) || !refs.length) return ['other']
  if (refs.some((r) => r.startsWith(':') === flag)) return ['other']
  return refs.map((r) => refScope(flag ? r : r.slice(1)))
}

export function gitScopes(args: Word[], s: State, run: Run, stdin: boolean): DeleteScope[] {
  const all = args.map(raw)
  const { sub, rest } = gitSub(all)
  const kinds = commandKinds(['git', ...all], 0)
  const counted = kinds.includes('delete')
  if (sub && plain(args[args.length - rest.length - 1]) === undefined) run.oddGit = true
  if (sub === 'push' && !counted) run.otherPush = true
  if (sub === 'config' || sub === 'remote') run.oddGit = true // it may change where "origin" leads
  if (!counted) return uncounted(sub, args.slice(args.length - rest.length), args, s, stdin) ? ['other'] : []
  // git's own options: a folder, who commits, and how it signs in.
  let dirs = new Set<string | null>(s.cwd)
  const before = args.length - rest.length - 1
  for (let i = 0; i < before; i++) {
    const a = all[i]!
    if (a === '--no-pager' || a === '-P') continue
    if (a === '-c') {
      const set = all[++i] ?? ''
      // Unquoted, the value may split into more options, or another command of git.
      if (args[i]?.some((p) => p.k === 'unk' || (!p.q && (p.k !== 'lit' || /[{*?[]/.test(p.v))))) return ['other']
      if (SAFE_SETTING.test(set) && (/^http/i.test(set) || /^[^=]*=\/dev\/null$/.test(set))) continue
      const value = set.slice(set.indexOf('=') + 1)
      if (!/^(user\.[\w.]+|credential\.([^=]*\.)?helper)=/i.test(set) || shellActions(value.replace(/^!/, '')).length || HIDDEN_DELETE.test(value)) return ['other'] // a helper runs on its own: it may do nothing that matters
    } else if (a === '-C') {
      const v = resolve(args[++i] ?? [], s)
      if (!v || v.empty || v.list.some((p) => !p || /\$|\{/.test(p) || (run.linked && climbs(p)))) return ['other']
      dirs = new Set(v.list.flatMap((p) => reach(p, dirs)).map((p) => (p ? `/${p.join('/')}` : null)))
    } else return ['other']
  }
  // What xargs adds lands at the end: it may name branches, never where they are.
  if (stdin && (sub === 'push' || all.slice(0, before).includes('-C') || all.some((a) => a.includes('{}')))) return ['other']
  if (sub === 'push') {
    const scopes = pushScopes(args.slice(args.length - rest.length))
    if (scopes.includes('other')) run.otherPush = true
    return scopes
  }
  // Local cleanup: only in a repository of its own folders, and never a clean of a whole root.
  const places = [...dirs].map((d) => (d === null ? null : parts(d)))
  return places.every((d) => inside(d, sub !== 'clean')) ? ['git'] : ['other']
}

// Only `gh api -X DELETE repos/<owner>/<repo>/git/refs/heads|tags/<name>`.
export function ghScopes(args: Word[], stdin: boolean): DeleteScope[] {
  const all = args.map(raw)
  const counted = commandKinds(['gh', ...all], 0).includes('delete')
  // Takes the pull request's branch with it, which shellActions doesn't count.
  if (all[0] === 'pr' && /^(close|merge)$/.test(all[1] ?? '') && all.some((a) => /^(--delete-branch|-[a-z]*d)/.test(a))) return ['other']
  // An alias may hold any command line.
  if (all[0] === 'alias' && all.some((a) => HIDDEN_DELETE.test(a))) return ['other']
  // A method given in any spelling ("-iXDELETE") is read strictly, and so is a word that may be one.
  const method = all.some((a) => /DELETE$/i.test(a) || /^-[a-zA-Z]*X|^--method/.test(a)) || (all[0] === 'api' && args.some((w) => w[0]?.k !== 'lit' && !w[0]?.q))
  if (!method || (all[0] !== 'api' && !counted)) return counted ? ['other'] : []
  if (stdin || all[0] !== 'api') return ['other']
  const rest: string[] = []
  let methods = 0
  for (let i = 1; i < args.length; i++) {
    const a = text(args[i])
    if (a === undefined) return ['other']
    if (/^(-X|--method=)DELETE$/.test(a)) methods++
    else if ((a === '-X' || a === '--method') && text(args[i + 1]) === 'DELETE') (methods++, i++)
    else if (a === '-H' || a === '--header') i++
    else if (/^(-i|--include|--silent|--verbose)$/.test(a)) continue
    else if (a.startsWith('-')) return ['other']
    else rest.push(a)
  }
  const segment = '[A-Za-z0-9_{}-][A-Za-z0-9_.{}-]*'
  const m = methods === 1 && rest.length === 1 ? new RegExp(`^/?repos/${segment}/${segment}/git/refs/(?:heads|tags)/(.+)$`).exec(rest[0]!) : null
  return m && !m[1]!.split('/').some((p) => !p || p.startsWith('.')) ? [refScope(m[1]!)] : ['other']
}
