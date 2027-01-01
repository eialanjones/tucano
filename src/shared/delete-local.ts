// Whether the deletions of a command surely stay on the agent's own computer, when delete-scope.ts can't say in
// which folder they fall. It asks less than that reading does, and only refuses: another machine, a remote ref,
// infrastructure, or a whole (the disk, the work folder, a home folder). Anything doubtful is false.
// Like that reading it sees only the text: not what a script deletes from inside, nor what xargs is fed.
import { base, commandKinds, gitSub, simpleCommands, SHELLS, PLAIN_WRAPPERS as WRAPPERS } from './actions'
import { HIDDEN_DELETE } from './shell-words'

const MAX_LENGTH = 20_000
const MAX_DEPTH = 4 // simpleCommands stops looking there too
const MAX_VALUES = 64
const MAX_CHECKS = 1000 // a line made to be slow would hold the app

// Tools that reach another machine, anywhere in the text: heredocs, pipes and variables included.
const REACHES = /(?<![A-Za-z])(ssh|SSH)|ssh[\w-]*\.(sh|bash|py|exp)\b|(?<![A-Za-z])(scp|sftp|rsync|kubectl|mosh)(?![A-Za-z])/
// What must not show up in one command of the line, as steps found one after the other (no backtracking over
// the whole line). Remote deletions written where no command is read, as in `python -c`, and braces that make
// more targets than are written.
const REFUSED: readonly RegExp[][] = [
  [/\bgit\b/, /\bpush\b/, /--del|--mir|--pru|[\s'",[]-[a-zA-Z]*d\b|[\s'",[]\+?:\w/],
  // A ref made by the shell on the spot may come out as ":main".
  [/\bgit\b/, /\bpush\b/, /(?<!\$)\{[^\s]|\$'|\$\{\w+:?[-=+]|\$\{?[0-9@*]/],
  [/\bgh\b/, /\bdelete\b|--delete-branch|\bDELETE\b/],
  [/\b(terraform|tofu|terragrunt)\b/, /\bdestroy\b/],
  [/\b(rm|find)\b/, /(?<!\$)\{(?=[^{}\s]*(?:,|\.\.))[^{}\s]*\}|[@!+?*]\(/]
]
const refused = (text: string): boolean =>
  text.split(/[\n;&|]/).some((one) =>
    REFUSED.some((steps) => {
      let rest = one
      return steps.every((step) => {
        const m = step.exec(rest)
        if (m) rest = rest.slice(m.index + m[0].length)
        return !!m
      })
    })
  )
// Unquoted and empty, a variable among find's starting points leaves it at ".".
const LOOSE = /[ \t](\$\{?\w+\}?|\$\([^)]*\))(?=[\s)]|$)/
const looseRoot = (text: string): boolean => text.split(/[\n;&|]/).some((one) => LOOSE.test(one.slice(one.search(/\bfind\b/) >>> 0)))
const PIPED_SHELL = /\|\s*(sudo\s+(-\S+\s+)*)?(\S*\/)?(ba|z|da|k)?sh\b|<<</
// Commands that only show, search or compute with the text they are given.
const TEXT = new Set(['echo', 'printf', 'cat', 'tee', 'head', 'tail', 'grep', 'egrep', 'rg', 'sed', 'awk', 'jq', 'python', 'python3', 'node', 'bun', 'perl', 'ruby', 'test', '[', '[[', 'true', 'false', 'log'])
// git subcommands whose text is a message or a pattern, and the local cleanup.
const GIT_TEXT = new Set(['commit', 'log', 'grep', 'tag', 'notes', 'merge', 'stash', 'add', 'diff', 'show', 'status', 'branch', 'reset', 'clean', 'rm'])
const GIT_CLEANUP = new Set(['branch', 'tag', 'reset', 'clean', 'stash'])
const SYSTEM = new Set(['bin', 'boot', 'dev', 'etc', 'home', 'lib', 'lib64', 'opt', 'proc', 'root', 'sbin', 'srv', 'sys', 'usr', 'var', 'work'])

class Doubt extends Error {}
const doubt = (): never => {
  throw new Doubt()
}

interface Command {
  cmd: string
  args: string[]
  fed: boolean // under xargs: more targets come from its input
}
interface Seen {
  commands: Command[]
  values: Map<string, Set<string>> // what variables are visibly given
  folders: Set<string> // where a `cd` may lead
  from: string[] // the same, once all is read, as full paths
  piped: boolean // text is handed to a shell
  checks: number // targets weighed so far
}

const given = (seen: Seen, name: string, value: string): void => {
  const set = seen.values.get(name) ?? new Set()
  // Unquoted, each word of a value is a target or an option of its own.
  for (const v of [value, ...value.split(/\s+/).filter(Boolean)]) set.add(v)
  if (set.size > MAX_VALUES) doubt()
  seen.values.set(name, set)
}

// NAME=value, before a command or as a builtin's argument.
function assignment(word: string, seen: Seen): boolean {
  const m = /^([A-Za-z_]\w*)\+?=([\s\S]*)$/.exec(word)
  if (!m) return false
  // A command kept in a variable runs where nothing here sees it.
  if (HIDDEN_DELETE.test(m[2]!) || /^(\S*\/)?rm(\s|$)/.test(m[2]!)) doubt()
  // "D=/wo; D+=rk": a path written in pieces.
  if (word[m[1]!.length] === '+' && /^\S+$/.test(m[2]!)) for (const v of [...(seen.values.get(m[1]!) ?? [])]) if (/^\S+$/.test(v)) given(seen, m[1]!, v + m[2]!)
  given(seen, m[1]!, m[2]!)
  return true
}

// One simple command: what sets it up is taken off, and what it runs in turn is read too.
function command(words: string[], seen: Seen, depth: number): void {
  let w = words
  let fed = false
  for (;;) {
    while (w[0] && /^(if|then|else|elif|while|until|do|coproc|!)$/.test(w[0])) w = w.slice(1)
    while (w[0] && assignment(w[0], seen)) w = w.slice(1)
    const head = base(w[0] ?? '')
    const valued = Object.hasOwn(WRAPPERS, head) ? WRAPPERS[head]! : undefined
    if (!valued) break
    fed ||= head === 'xargs'
    w = w.slice(1)
    while (w[0]?.startsWith('-')) {
      // Another folder, or a command in one string.
      if (head === 'env' && /^(-[a-zA-Z]*[CS]|--chdir|--split-string)/.test(w[0])) doubt()
      if (head === 'sudo' && /^(-[a-zA-Z]*[iDR]|--login|--chdir|--chroot)/.test(w[0])) doubt()
      w = w.slice(valued.includes(w[0]) ? 2 : 1)
    }
    if (head === 'timeout') w = w.slice(1)
  }
  if (!w.length) return
  const [name, ...args] = w as [string, ...string[]]
  const cmd = base(name)
  seen.commands.push({ cmd, args, fed })
  const hidden = HIDDEN_DELETE.test(args.join(' '))
  const kinds = commandKinds(w, MAX_DEPTH)
  const shell = SHELLS.has(cmd) || cmd === 'eval' || cmd === 'su' || cmd === 'trap'

  if (/^(export|local|readonly|declare|typeset)$/.test(cmd)) for (const a of args) assignment(a, seen)
  else if (cmd === 'printf' && args[0] === '-v') for (const a of args.slice(2)) given(seen, args[1] ?? '', a)
  if (cmd === 'for' && args[1] === 'in') for (const v of args.slice(2)) given(seen, args[0]!, v)
  else if (cmd === 'cd' || cmd === 'pushd') seen.folders.add(args.filter((a) => !a.startsWith('-'))[0] ?? '~')

  if (shell) {
    const c = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a))
    const scripts = cmd === 'eval' ? [args.join(' ')] : cmd === 'trap' ? args.slice(0, 1) : c >= 0 ? [args[c + 1] ?? ''] : args.filter((a) => HIDDEN_DELETE.test(a))
    for (const s of scripts) script(s, seen, depth + 1)
  } else if (cmd === 'find') {
    for (let i = 0; i < args.length; i++) {
      if (!/^-(exec|execdir|ok|okdir)$/.test(args[i]!)) continue
      let j = i + 1
      while (j < args.length && args[j] !== ';' && args[j] !== '+') j++
      command(args.slice(i + 1, j), seen, depth + 1)
      i = j
    }
  } else if (cmd === 'git') {
    const { sub, rest } = gitSub(args)
    if (hidden && !GIT_TEXT.has(sub)) doubt()
    if (kinds.includes('delete') && !GIT_CLEANUP.has(sub)) doubt()
    if (sub.includes('$')) doubt() // it may be "push"
    // What xargs adds to a push, or an empty source in "$SRC:branch", deletes on the server.
    if (sub === 'push' && (fed || rest.some((r) => /^\+?(\$\{\w+\}|\$\w+|\$\(\))+:/.test(r)))) doubt()
    // Deletions of remote refs that shellActions doesn't count.
    if (sub === 'push' && rest.some((r) => /^(--d|--m|--pru|-[a-zA-Z]*d|\+?:)/.test(r) || [...(seen.values.get(/^\$\{?(\w+)\}?$/.exec(r)?.[1] ?? '') ?? [])].some((v) => /^(-|\+?:)/.test(v)))) doubt()
  } else if (cmd === 'gh' || cmd === 'glab') {
    if (kinds.includes('delete') || args.some((a) => /delete$|^--(delete|remove)/i.test(a))) doubt()
    if (/^(pr|mr)$/.test(args[0] ?? '') && /^(close|merge)$/.test(args[1] ?? '') && args.some((a) => /^-[a-z]*d/.test(a))) doubt()
    if (hidden) doubt()
  } else if (/^(terraform|tofu|terragrunt)$/.test(cmd)) {
    if (args.some((a) => /^-{0,2}destroy/.test(a))) doubt()
  } else if (cmd !== 'rm') {
    if (kinds.includes('delete')) doubt()
    if (name.startsWith('$') && args.includes('push')) doubt()
    if (hidden) {
      // A keyword of the list of a `for` is only data.
      if (cmd !== 'for' && !TEXT.has(cmd)) doubt()
      // Handed to a shell, the text is a script; otherwise only what an `rm` in it names matters.
      if (seen.piped) for (const a of args) script(a, seen, depth + 1)
      else for (const a of args) for (const inner of simpleCommands(a)) mentioned(inner, seen)
    }
  }
}

function mentioned(words: string[], seen: Seen): void {
  const at = words.findIndex((x) => base(x) === 'rm')
  if (at >= 0) for (const a of words.slice(at + 1)) if (!a.startsWith('-') && wipes(a, seen)) doubt()
}

function script(src: string, seen: Seen, depth: number): void {
  // Nested deeper, commands would be dropped without a word.
  if (depth > MAX_DEPTH || /(?:\$\([^()]*){4}/.test(src)) doubt()
  // "{}" of xargs and find: braces split commands apart.
  for (const words of simpleCommands(src.replace(/(?<!\$)\{\}/g, '$__found'))) command(words, seen, depth)
}

// The line without its heredoc bodies, and the bodies: an apostrophe in one would swallow the commands after it.
function heredocs(src: string): { code: string; bodies: string[] } {
  const code: string[] = []
  const bodies: string[] = []
  const ends: string[] = []
  let body: string[] = []
  for (const line of src.split('\n')) {
    if (ends.length) {
      if (line.replace(/^\t+/, '') !== ends[0]) body.push(line)
      else {
        ends.shift()
        bodies.push(body.join('\n'))
        body = []
      }
      continue
    }
    code.push(line)
    for (const m of line.matchAll(/(?<!<)<<-?[ \t]*(?:'(\w+)'|"(\w+)"|\\?([A-Za-z_]\w*))/g)) ends.push((m[1] ?? m[2] ?? m[3])!)
  }
  bodies.push(body.join('\n'))
  return { code: code.join('\n'), bodies: bodies.filter(Boolean) }
}

// ---------- targets ----------

const EXPANSION = /\$\{[^}]*\}|\$\((?:[^()]|\([^()]*\))*\)|`[^`]*`|\$[A-Za-z_]\w*|\$[0-9@*#?$!-]/g
// A part of a path that matches everything in its folder: "*", ".*", "??*", ".[!.]*".
const everything = (part: string): boolean => /^[*?.]*[*?][*?.]*$/.test(part.replace(/\[(?:\[:\w+:\]|[^\]])*\]/g, '?'))

// Whether a path, with nothing left to expand, names a whole when read from `from`.
function whole(path: string, from: string): boolean {
  if (!path) return false
  const full = /^[/~]/.test(path) ? path : `${from}/${path}`
  const home = full.startsWith('~')
  const out: string[] = []
  for (const part of (home ? full.replace(/^~[^/]*/, '') : full).split('/')) {
    if (!part || part === '.') continue
    if (part !== '..') out.push(part)
    else if (out.pop() === undefined && home) return true
  }
  while (out.length && everything(out[out.length - 1]!)) out.pop()
  if (!out.length) return true
  if (home) return false
  if (/[*?[]/.test(out[0]!)) return true
  return (out.length === 1 && SYSTEM.has(out[0]!)) || (out.length === 2 && out[0] === 'home')
}

// What a function or a script is called with isn't followed.
const POSITIONAL = /\$\{?[0-9@*]/

// The folders a relative path may start from: the work folder, and each `cd` with what its variables visibly hold.
function startingFolders(seen: Seen): string[] {
  const out = new Set(['/work'])
  const add = (folder: string, level: number, resolved: boolean): void => {
    if (++seen.checks > MAX_CHECKS || level > 4) doubt()
    const f = folder.replace(/\$\{HOME\}|\$HOME(?!\w)/g, '~')
    for (const m of f.matchAll(/\$([A-Za-z_]\w*)|\$\{([A-Za-z_]\w*)(?::?[-=]([^}]*))?\}/g)) {
      const values = [...(seen.values.get(m[1] ?? m[2]!) ?? []), ...(m[3] ? [m[3]] : [])]
      if (!values.length) continue
      for (const v of values) add(f.replace(m[0], () => v), level + 1, true)
      return
    }
    // What nobody sees the value of may be empty.
    const path = resolved ? f.replace(EXPANSION, '') : f
    if (path && !path.includes('$')) out.add(/^[/~]/.test(path) ? path : `/work/${path}`)
  }
  for (const f of seen.folders) add(f, 0, false)
  if (out.size > MAX_VALUES) doubt()
  return [...out]
}

// Whether a deletion target is, or may collapse to, a whole.
function wipes(target: string, seen: Seen, level = 0): boolean {
  if (++seen.checks > MAX_CHECKS || seen.folders.size > MAX_VALUES || target.length > 1000) doubt()
  const t = target
    .replace(/\$\{(\w+):\?[^}]*\}/g, '$${$1}')
    .replace(/\$\{HOME\}|\$HOME(?!\w)/g, '~')
    .replace(/\$\{(OLD)?PWD\}|\$(OLD)?PWD(?!\w)/g, '.')
  const found = t.match(EXPANSION) ?? []
  // A default or a slice may put anything there.
  if (found.some((x) => x.startsWith('${') && !/^\$\{\w+\}$/.test(x))) return true
  const names = found.map((x) => /^\$\{?([A-Za-z_]\w*)\}?$/.exec(x)?.[1])
  const known = names.map((n) => [...(seen.values.get(n ?? '') ?? [])])
  if (level < 3) {
    // What the line visibly puts in a variable, one at a time.
    for (let i = 0; i < found.length; i++) if (known[i]!.some((v) => v !== found[i] && wipes(t.replace(found[i]!, () => v), seen, level + 1))) return true
  }
  // A variable or a substitution alone: empty, it deletes nothing.
  if (found.length === 1 && found[0] === t) return false
  // Empty or not: "$D/*", "/work/$D" and "$D/.." must all be safe either way.
  return ['', 'x'].some((filling) => {
    const path = t.replace(EXPANSION, filling)
    return seen.from.some((from) => whole(path, from))
  })
}

function deletions(c: Command, seen: Seen, src: string): void {
  if (c.cmd === 'rm' || (c.cmd === 'git' && gitSub(c.args).sub === 'rm')) {
    let options = true
    const targets: string[] = []
    let recursive = false
    for (const a of c.cmd === 'rm' ? c.args : gitSub(c.args).rest) {
      if (options && a === '--') options = false
      else if (options && a.startsWith('-') && a.length > 1) recursive ||= /^-[a-zA-Z]*[rR]|^--r/.test(a)
      else {
        targets.push(a)
        // Its options may be in a variable.
        recursive ||= [...(seen.values.get(/^\$\{?(\w+)\}?$/.exec(a)?.[1] ?? '') ?? [])].some((v) => /^-/.test(v))
      }
    }
    // Without -r it is no deletion that asks (actions.ts), here or alone.
    if (!recursive) return
    if (targets.some((a) => POSITIONAL.test(a) || wipes(a, seen))) doubt()
    // Nothing named: braces or backticks took it, or it comes from xargs.
    if (!targets.length && !c.fed) doubt()
    // What feeds xargs may name a whole.
    // A bare `ls` feeding it is "rm -rf *".
    if (c.fed && seen.commands.some((o) => o.cmd === 'ls' && o.args.every((a) => /^(-.*|\d*|\/dev\/null)$/.test(a)))) doubt()
    if (c.fed) for (const other of seen.commands) for (const a of other.args) if (/^([/~.*]|\$\{?HOME)/.test(a) && wipes(a, seen)) doubt()
  } else if (c.cmd === 'find') {
    const all = c.args.join(' ')
    if (!c.args.includes('-delete') && !HIDDEN_DELETE.test(all) && !/-(exec|execdir|ok|okdir) (\S*\/)?rm\b/.test(all)) return
    if (c.args.includes('-files0-from') || looseRoot(src)) doubt()
    let i = 0
    while (/^-([HLP]|O\d*|D)$/.test(c.args[i] ?? '')) i += c.args[i] === '-D' ? 2 : 1
    let roots = 0
    for (; i < c.args.length && !/^[-!(),]/.test(c.args[i]!); i++, roots++) if (POSITIONAL.test(c.args[i]!) || wipes(c.args[i]!, seen)) doubt()
    if (!roots) doubt()
  }
}

export function staysHere(line: string): boolean {
  // `$(pwd)` is as much a whole as "$PWD".
  // `$'/work'` and `$"/work"` are "/work"; an escape inside, as "\x2f", isn't read.
  if (/(^|[\s=:/])\$'[^']*\\[xuU0-7c]/.test(line)) return false
  const command = line.replace(/\$\(\s*pwd(\s+-[LP])?\s*\)|`\s*pwd\s*`/g, '$PWD').replace(/\$(?=['"])/g, '')
  // A redirection written first hides the command after it.
  if (command.split(/[\n;|]|&&|[^>]&(?![>\d])/).some((one) => /^[^<>]*[<>][^<>]*[\s"'](cd|pushd)\s/.test(one) && !/^\s*(cd|pushd)\s/.test(one))) return false
  // Control characters and odd spaces read differently here and in the shell.
  if (command.length > MAX_LENGTH || /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]|[^\S \t\n]/.test(command)) return false
  // Also as the shell joins it: `s"s"h`, a line broken inside a word, and "\n" inside printf's text.
  const joined = command.replace(/\\\n/g, '').replace(/\\[nrt]/g, ' ').replace(/["'\\]/g, '')
  if ([command, joined].some((t) => REACHES.test(t) || refused(t))) return false
  const { code, bodies } = heredocs(command)
  const seen: Seen = { commands: [], values: new Map(), folders: new Set(), from: ['/work'], piped: PIPED_SHELL.test(code), checks: 0 }
  try {
    script(command, seen, 0)
    if (bodies.length) {
      script(code, seen, 0)
      // Line by line too, so a stray quote in one hides nothing below it.
      for (const b of bodies) for (const s of [b, ...b.split('\n')]) script(s, seen, 0)
    }
    // "${D:=/work}" assigns too.
    for (const m of command.matchAll(/\$\{(\w+):?=([^}]*)\}/g)) given(seen, m[1]!, m[2]!.replace(/["']/g, ''))
    // "D=(/work)" and "read D <<< /work" too.
    for (const m of command.matchAll(/\b(\w+)\+?=\(([^()]*)\)/g)) given(seen, m[1]!, m[2]!.replace(/["']/g, ''))
    for (const m of command.matchAll(/\bread\s([^\n;&|<]*)<<<\s*("[^"]*"|'[^']*'|[^\s;&|]+)/g)) for (const n of m[1]!.split(/\s+/)) if (/^\w+$/.test(n)) given(seen, n, m[2]!.replace(/["']/g, ''))
    seen.from = startingFolders(seen)
    for (const c of seen.commands) deletions(c, seen, command)
    return true
  } catch {
    return false
  }
}
