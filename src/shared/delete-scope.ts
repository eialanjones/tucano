// Where the deletions of a shell command fall, so a high-risk command can be allowed for good by category:
// 'work' (files inside the work folder or a temp folder), 'git' (local git cleanup), 'remote' (a branch or
// tag on the server), 'computer' (the folder isn't sure, but it surely stays on the agent's computer:
// delete-local.ts) and 'other' (everything else, and anything not surely understood: it always asks).
// Only for the agent's own isolated computer with nothing lent to it (shared/always.ts decides that).
// It reads only the text of the command: it cannot see symlinks already there, the shell profile, the
// repository's own settings and hooks, or what a script or program deletes from inside.
import { base, commandKinds, gitSub, shellActions, simpleCommands, SHELLS, PLAIN_WRAPPERS as WRAPPERS } from './actions'
import { staysHere } from './delete-local'
import { climbs, findScopes, ghScopes, gitScopes, link, MAX_WORDS, mktemp, pushScopes, reach, resolve, rmScopes, type Run, type State, type Var } from './delete-places'
import { deletes, HIDDEN_DELETE, plain, raw, text, tokenize, unsure, type Part, type Token, type Word } from './shell-words'

export type DeleteScope = 'work' | 'git' | 'remote' | 'computer' | 'other'
const ORDER: readonly DeleteScope[] = ['work', 'git', 'remote', 'computer', 'other']
const MAX_DEPTH = 5
const MAX_LENGTH = 20_000
const MAX_FOLDERS = 64 // each `cd` may double them: many in a line would hold the app

// Variables that change where commands go or how the line is read.
const KEPT_VARS = /^(CDPATH|OLDPWD|PWD|HOME|IFS|TMPDIR|ENV|SHELLOPTS|GLOBIGNORE|POSIXLY_CORRECT|BASH\w*|GIT_\w*|GH_(HOST|REPO|CONFIG_DIR))$/
// Builtins that redefine, defer or hide what runs.
const KEPT_COMMANDS = new Set(['trap', 'alias', 'unalias', 'shopt', 'mapfile', 'readarray', 'readonly', 'declare', 'typeset', 'local', 'eval', 'source', '.', 'exec', 'enable', 'hash', 'function', 'let', 'coproc', 'complete', 'compgen', 'bind', 'fc', 'select'])
// A command named as it is written: nothing quoted, escaped or expanded.
const COMMAND = /^([A-Za-z0-9_./+@%-]+|\[\[?|\]\]|:|!|\{|\})$/
const SHELL_FLAG = /^-[elux]+$/

// How an agent signs in to GitHub: one header sent along, and git not stopping to ask for a password. Only these,
// written out in full; the header's own value moves nothing, so it may be anything, and so may who signs a commit.
const SIGN_IN = String.raw`GIT_(?:TERMINAL_PROMPT=[01]|CONFIG_COUNT=1|CONFIG_KEY_0=http\.(?:https://github\.com/\.)?extra[hH]eader)`
const SIGN_IN_WORD = new RegExp(`^${SIGN_IN}$`)
const ANY_VALUE = 'GIT_(?:CONFIG_VALUE_0|(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL))'
const ANY_VALUE_NAME = new RegExp(`^${ANY_VALUE}$`)
const SIGN_IN_TEXT = new RegExp(String.raw`\b(?:${SIGN_IN.replace(/=/g, `=["']?`)}["']?(?=[\s;&|)]|$)|${ANY_VALUE}=)`, 'g')

const variable = (name: string): string => (/^[A-Za-z_]\w*$/.test(name) && !KEPT_VARS.test(name) ? name : unsure())
// The name of a variable a loop, read, printf -v or getopts fills.
const filled = (name: string | undefined): string => (name === undefined || name === 'PATH' ? unsure() : variable(name))
const assignment = (x: Word): RegExpExecArray | null => (x[0]?.k === 'lit' && !x[0].q ? /^([A-Za-z_]\w*)(\+?)=/.exec(x[0].v) : null)

// The variable an assignment sets.
const assigned = (x: Word): string => {
  const name = assignment(x)![1]!
  return ANY_VALUE_NAME.test(name) || SIGN_IN_WORD.test(text(x) ?? '') ? name : variable(name)
}

// A word that may become several where it isn't read as an assignment ("env A=$B"): what follows could be anything.
const splits = (x: Word): boolean => x.some((p) => p.k === 'unk' || (p.k !== 'lit' && !p.q))

interface Chain {
  seen: Set<string | null> // every folder any command of the && / || list may have run in
  length: number
  prev: string // the operator before the current command
  tainted: boolean // after "||" or "!": nothing in it is certain
  assigned: Map<string, { old: Var | undefined; fallible: boolean; first: boolean }>
}
const clone = (s: State): State => ({ cwd: new Set(s.cwd), vars: new Map(s.vars), errexit: s.errexit })
const chainOf = (s: State): Chain => ({ seen: new Set(s.cwd), length: 0, prev: '', tainted: false, assigned: new Map() })
const merge = (old: Var | undefined, now: Var): Var => ({
  values: !old ? now.values : old.values && now.values ? [...new Set([...old.values, ...now.values])] : null,
  sure: !!old?.sure && now.sure
})
const unknown = (): Var => ({ values: null, sure: false })

// ---------- walking the line ----------

function assign(name: string, now: Var, fallible: boolean, s: State, c: Chain, loose: boolean): void {
  const old = s.vars.get(name)
  if (loose || c.tainted) return void s.vars.set(name, merge(old, { values: now.values, sure: now.sure && !fallible }))
  if (!c.assigned.has(name)) c.assigned.set(name, { old, fallible, first: c.length === 0 })
  else c.assigned.get(name)!.fallible ||= fallible
  s.vars.set(name, now)
}

// The list ended (";", a new line, "&"…): what only happened if an earlier command went well is no longer certain.
function endChain(s: State, c: Chain, certain: boolean): void {
  if (certain) return
  for (const d of c.seen) s.cwd.add(d)
  for (const [name, a] of c.assigned) {
    let v = s.vars.get(name)!
    if (!a.first) v = merge(a.old, v)
    if (a.fallible) v = { values: v.values, sure: false }
    s.vars.set(name, v)
  }
}

// What a loop changes is unknown from its first line: a later round runs the earlier ones again.
function loop(tokens: Token[], from: number, s: State, run: Run): void {
  // Each loop is read to its end: a line made of them would hold the app.
  if (++run.loops > 40) unsure()
  let level = 0
  for (let i = from; i < tokens.length; i++) {
    const t = tokens[i]!
    if (!('word' in t)) continue
    const w = raw(t.word)
    const keyword = plain(t.word)
    const before = tokens[i - 1]
    const starts = !before || !('word' in before) || /^(do|then|else)$/.test(raw(before.word))
    if (keyword === 'do' && starts) level++
    else if (keyword === 'done' && starts && --level <= 0) return
    else if (/^(cd|pushd|popd)$/.test(w)) s.cwd.add(null)
    else if (w === 'ln') run.linked = true
    else if (/^(read|unset|getopts|export|printf)$/.test(w)) {
      const next = tokens[i + 1]
      if (w !== 'printf' || (next && 'word' in next && raw(next.word).startsWith('-v'))) for (const n of s.vars.keys()) s.vars.set(n, unknown())
    } else if (w === 'for') {
      const next = tokens[i + 1]
      if (i > from && next && 'word' in next) s.vars.set(raw(next.word), unknown())
    }
    const name = /^([A-Za-z_]\w*)\+?=/.exec(w)?.[1]
    if (name) s.vars.set(name, unknown())
  }
}

function walk(src: string, s: State, run: Run, depth: number): void {
  if (depth > MAX_DEPTH) unsure()
  const tokens = tokenize(src)
  let chain = chainOf(s)
  let words: Word[] = []
  let compound = 0 // inside if, a loop, case or { }
  let cases = 0
  const subshells: { state: State; chain: Chain; compound: number }[] = []
  let continues = false // the last operator asks for another command

  // Runs the command gathered in `words`; `next` is the operator after it.
  const command = (next: string): void => {
    let w = words
    words = []
    const piped = chain.prev === '|' || next === '|' || next === '&'
    for (;;) {
      const head = plain(w[0]) ?? '' // quoted, "fi" is a command's name
      if (/^(then|else|elif|do)$/.test(head)) w = w.slice(1)
      else if (head === 'time') for (w = w.slice(1); w[0] && raw(w[0]).startsWith('-'); w = w.slice(1)) raw(w[0]) === '-p' || unsure()
      else if (head === '!') ((chain.tainted = true), (w = w.slice(1)))
      else if (/^(if|while|until|\{)$/.test(head)) {
        if (head === 'while' || head === 'until') loop(tokens, at, s, run)
        compound++
        w = w.slice(1)
      } else if (/^(fi|done|esac|\})$/.test(head)) {
        if (--compound < 0) unsure()
        if (head === 'esac') cases--
        w = w.slice(1)
      } else if (head === 'for') {
        compound++
        loop(tokens, at, s, run)
        const name = filled(plain(w[1]))
        const list = w[2] && raw(w[2]) === 'in' ? w.slice(3).map((x) => resolve(x, s)) : [null]
        const values = list.every((v) => v && !v.empty) ? list.flatMap((v) => v!.list) : null
        s.vars.set(name, { values: values && values.length <= MAX_WORDS ? values : null, sure: !!values?.length })
        subs(w)
        return
      } else if (head === 'case') {
        compound++
        cases++
        subs(w)
        return
      } else break
    }
    if (!w.length) return
    subs(w)

    // Assignments: alone they set variables; before a command they are only its environment.
    let n = 0
    while (n < w.length && assignment(w[n]!)) assigned(w[n++]!)
    if (n === w.length) {
      for (const x of w) {
        const m = assignment(x)!
        const name = m[1]!
        const first = (x[0] as { v: string }).v.slice(m[0].length)
        const value: Word = [...(first ? [{ k: 'lit', v: first, q: false } as Part] : []), ...x.slice(1)]
        const made = value.filter((p) => !(p.k === 'lit' && p.v === ''))
        const temp = made.length === 1 && made[0]!.k === 'sub' ? mktemp(made[0]!.src) : undefined
        // Braces and "~" are not expanded here as they are in a command's words.
        const braced = made.some((p) => p.k === 'lit' && !p.q && /[{}~]/.test(p.v))
        const v = temp !== undefined ? { list: [temp], empty: false } : braced ? null : value.length ? resolve(value, s) : { list: [''], empty: false }
        const known = !m[2] && v && v.list.length ? v.list : null
        if (piped) s.vars.set(name, unknown())
        else assign(name, { values: known, sure: !!known && !v!.empty }, temp !== undefined, s, chain, compound > 0)
      }
      return
    }
    const prefixed = n > 0
    w = w.slice(n)

    let stdin = false
    let rewritten = false // xargs -I: what it reads may take the place of any word
    let wrapped = false
    for (;;) {
      const head = base(plain(w[0]) ?? '')
      const valued = Object.hasOwn(WRAPPERS, head) && head !== 'exec' ? WRAPPERS[head]! : undefined
      if (!valued) break
      wrapped = true
      stdin ||= head === 'xargs'
      w = w.slice(1)
      while (w[0] && raw(w[0]).startsWith('-')) {
        const o = raw(w[0])
        // Another folder, another root, or a command in one string.
        if (head === 'sudo' && /^(-[a-zA-Z]*[iDRsS]|--login|--chdir|--shell|--chroot)/.test(o)) unsure()
        if (head === 'xargs' && /^-[^-I]+I$/.test(o)) unsure() // its placeholder is the next word
        rewritten ||= head === 'xargs' && /^(-[^-]*[Ii]|--r)/.test(o)
        if (head === 'env' && /^(-[a-zA-Z]*[CS]|--chdir|--split-string)/.test(o)) unsure()
        w = w.slice(valued.includes(o) ? 2 : 1)
      }
      if (head === 'timeout') w = w.slice(1)
      while (head === 'env' && w[0] && assignment(w[0])) {
        if (splits(w[0])) unsure()
        assigned(w[0])
        w = w.slice(1)
      }
    }
    if (!w.length) return
    const name = plain(w[0])
    if (name === undefined || !COMMAND.test(name)) return unsure()
    const cmd = base(name)
    const args = w.slice(1)
    const all = args.map(raw)
    const kinds = commandKinds(w.map(raw), 0)
    const counted = kinds.includes('delete')
    const found = (scopes: DeleteScope[]): void => {
      for (const x of scopes) run.found.add(x)
      if (!counted) return
      run.placed++
      if (!scopes.length) run.found.add('other')
    }
    if (cmd !== 'git' && !SHELLS.has(cmd) && kinds.includes('push')) run.otherPush = true

    if (KEPT_COMMANDS.has(name)) unsure()
    else if (name === 'cd' || name === 'pushd' || name === 'popd') {
      if (wrapped || prefixed) unsure()
      const rest = args.filter((a) => !/^-[LPe@]*$|^--$/.test(raw(a)) || raw(a) === '-')
      const v = name === 'cd' && rest.length === 1 && raw(rest[0]!) !== '-' ? resolve(rest[0]!, s) : null
      const to = new Set<string | null>()
      if (!v) to.add(null)
      else {
        if (v.empty) to.add(null)
        for (const path of v.list) {
          if (!path) for (const d of s.cwd) to.add(d)
          else if (run.linked && climbs(path)) to.add(null)
          else for (const p of reach(path, s.cwd)) to.add(p ? `/${p.join('/')}` : null)
        }
      }
      if (compound > 0) s.cwd.add(null)
      else if (piped || chain.tainted) for (const d of to) s.cwd.add(d)
      else s.cwd = to
      if (s.cwd.size > MAX_FOLDERS) unsure()
    } else if (name === 'set') {
      for (let i = 0; i < all.length; i++) {
        const long = /^[-+][eux]*o$/.test(all[i]!)
        if (!long && !/^[-+][eux]+$/.test(all[i]!)) unsure()
        const option = long ? all[++i] : undefined
        if (long && !/^(errexit|nounset|xtrace|pipefail)$/.test(option ?? '')) unsure()
        const errexit = /^.[a-z]*e/.test(all[long ? i - 1 : i]!) || option === 'errexit'
        if (!errexit) continue
        if (all[long ? i - 1 : i]!.startsWith('+')) s.errexit = false
        else if (!piped && !compound && !subshells.length && chain.length === 0) s.errexit = true
      }
    } else if (name === 'export' || name === 'unset') {
      if (wrapped && args.some(splits)) unsure()
      for (const a of args) {
        s.vars.set(name === 'export' && assignment(a) ? assigned(a) : variable(text(a) ?? ''), unknown())
      }
    } else if (name === 'read') {
      for (const a of all) if (!/^-[rsea]+$/.test(a)) s.vars.set(filled(a), unknown())
      s.vars.set('REPLY', unknown())
    } else if (name === 'printf') {
      const first = args[0]?.[0]
      if (all[0] === '-v') s.vars.set(filled(text(args[1])), unknown())
      // The format must be seen not to be "-v…".
      else if (args.length && all[0] !== '--' && !(first?.k === 'lit' && (first.v ? !first.v.startsWith('-') : args[0]![1]?.k === 'lit' && !args[0]![1].v.startsWith('-')))) unsure()
    } else if (name === 'getopts') s.vars.set(filled(text(args[1])), unknown())
    else if (name === 'wait' && all.some((a) => /^-[a-z]*p/.test(a))) unsure()
    else if (cmd === 'ln') link(args, s, run, stdin)
    else if (SHELLS.has(cmd)) {
      if (cmd === 'fish') unsure()
      const c = all.findIndex((a) => /^-[elux]*c[elux]*$/.test(a))
      // What comes before the script: only plain switches.
      for (let i = 0; i < (c < 0 ? all.length : c); i++) {
        const a = all[i]!
        if (/^-[elux]*o$/.test(a) && /^(pipefail|errexit|nounset)$/.test(all[i + 1] ?? '')) i++
        else if (c < 0 && !a.startsWith('-') && text(args[i]) !== undefined) return // a script file: not looked into
        else if (!SHELL_FLAG.test(a)) unsure()
      }
      if (c < 0) return unsure() // what it reads is not in sight
      const v = args[c + 1] ? resolve(args[c + 1]!, s) : null
      if (!v || v.empty || v.list.length !== 1) return unsure()
      const before = run.placed
      walk(v.list[0]!, { cwd: new Set(s.cwd), vars: new Map(), errexit: all.slice(0, c + 1).some((a) => /^-[a-z]*e/.test(a)) }, run, depth + 1)
      // Under xargs the script is completed from its input, which nothing here sees.
      if (stdin && (counted || run.placed > before)) unsure()
      if (counted && run.placed === before) unsure()
      // One command for the safety net, however many it runs.
      run.placed = counted ? before + 1 : before
    } else if (/^(ssh|su|docker|podman|kubectl|nsenter|chroot|flock|watch|parallel|busybox|unshare|setsid|script)$/.test(cmd)) {
      found(HIDDEN_DELETE.test(all.join(' ')) || counted ? ['other'] : [])
    } else if (cmd === 'rm') {
      const r = rmScopes(args, s, run)
      if (r.recursive) found(stdin ? ['other'] : r.scopes)
      else found(counted ? ['other'] : [])
    } else if (cmd === 'find') {
      const scopes = findScopes(args, s, run)
      found(stdin && scopes.length ? ['other'] : scopes)
    } else if (cmd === 'git') {
      const scopes = gitScopes(args, s, run, stdin)
      found(rewritten && counted ? ['other'] : scopes)
    }
    else if (cmd === 'gh') found(ghScopes(args, stdin))
    else found(counted ? ['other'] : [])
  }

  // What runs inside $(…) and backticks, in a shell of its own.
  const subs = (w: Word[]): void => {
    for (const x of w) for (const p of x) if (p.k === 'sub') walk(p.src, { ...clone(s), errexit: false }, run, depth + 1) // bash drops -e inside $(…)
  }

  // The operator after a command: what stays certain for the next one.
  const operator = (op: string): void => {
    if (!words.length && op === '\n' && continues) return
    const had = words.length > 0
    command(op)
    if (had) chain.length++
    for (const d of s.cwd) chain.seen.add(d)
    continues = op === '&&' || op === '||' || op === '|'
    if (op === '&&' || op === '|') chain.prev = op
    else if (op === '||') {
      for (const d of chain.seen) s.cwd.add(d)
      for (const [name, a] of chain.assigned) s.vars.set(name, { values: merge(a.old, s.vars.get(name)!).values, sure: !!a.old?.sure && !a.fallible })
      chain.assigned.clear()
      chain.tainted = true
      chain.prev = op
    } else {
      endChain(s, chain, s.errexit && op !== '&' && chain.length === 1 && !chain.tainted && !compound && !subshells.length)
      chain = chainOf(s)
    }
  }

  let at = 0
  for (; at < tokens.length; at++) {
    const t = tokens[at]!
    if ('word' in t) {
      if (t.redirect) subs([t.word])
      else words.push(t.word)
      continue
    }
    const first = words[0] ? raw(words[0]) : ''
    if (t.op === '(') {
      const last = words.length ? raw(words[words.length - 1]!) : ''
      if (first === '[[') unsure()
      if (last.endsWith('=')) {
        // A list (`x=(a b)`): nothing runs but what is substituted inside.
        const name = /^([A-Za-z_]\w*)\+?=$/.exec(last)?.[1]
        if (!name || words.length !== 1) unsure()
        for (let level = 1; level && at + 1 < tokens.length; ) {
          const x = tokens[++at]!
          if ('word' in x) subs([x.word])
          else level += x.op === '(' ? 1 : x.op === ')' ? -1 : 0
        }
        s.vars.set(variable(name!), unknown())
        words = []
        continue
      }
      // A function: what it deletes depends on where and with what it is later called.
      if (words.length && !/^(if|while|until|then|else|elif|do|!|time|\{)$/.test(last)) unsure()
      command('')
      subshells.push({ state: clone(s), chain, compound })
      chain = chainOf(s)
      continues = false
    } else if (t.op === ')') {
      const outer = subshells.pop()
      if (!outer) {
        // The end of a case pattern.
        if (cases <= 0) unsure()
        if (first === 'case') command(';')
        words = []
        continue
      }
      operator(';')
      s.cwd = outer.state.cwd
      s.vars = outer.state.vars
      s.errexit = outer.state.errexit
      chain = outer.chain
      compound = outer.compound
      chain.length++
      continues = false
    } else if (t.op === '||' && !compound && !chain.tainted && chain.length === 0 && leaves(tokens, at + 1)) {
      // `cd x || exit`: what comes after only runs if it went well.
      command(';')
      while (at + 1 < tokens.length && 'word' in tokens[at + 1]!) at++
      endChain(s, chain, true)
      chain = chainOf(s)
    } else operator(t.op)
  }
  operator('\n')
  if (subshells.length || compound) unsure()
}

// Whether the command from here is a plain `exit`, ending the line of commands.
function leaves(tokens: Token[], from: number): boolean {
  const head = tokens[from]
  if (!head || !('word' in head) || raw(head.word) !== 'exit') return false
  let i = from + 1
  while (i < tokens.length && 'word' in tokens[i]!) i++
  const after = tokens[i]
  return !after || ('op' in after && (after.op === ';' || after.op === '\n'))
}

// Words like "then" and "do" are taken off as the walk does, so both read the same commands.
const commandsOf = (command: string, kind: 'delete' | 'push'): string[][] =>
  simpleCommands(command)
    .map((w) => w.slice(w.findIndex((x) => !/^(if|then|else|elif|while|until|do|coproc|!)$/.test(x)) >>> 0))
    .filter((w) => commandKinds(w, 0).includes(kind))

// A `git push` that only deletes remote refs, written where it runs: not inside `bash -c` or behind a wrapper.
function onlyDeletes(words: string[]): boolean {
  const { sub, rest } = gitSub(words.slice(1))
  return words[0] === 'git' && sub === 'push' && commandKinds(words, 0).includes('delete') && !pushScopes(rest.map((v) => [{ k: 'lit', v, q: true }])).includes('other')
}

// Settings of git that move what it cleans, or where "origin" leads.
const MOVES_GIT = /core\.worktree|include\.path|includeif|--config-env|--git-dir|--work-tree|\bGIT_\w*\+?=|\balias\./i
const MOVES_REMOTE = /\bgit\b[^\n;&|]*?[ \t](config|remote)([ \t\n;&|]|$)|\burl\.|\bremote\.|insteadof|GH_HOST|--hostname|XDG_CONFIG_HOME|\bGIT_\w*\+?=/i

export interface Deletions {
  scopes: DeleteScope[] // the categories the deletions fall in: what can't be placed is 'other'
  otherPush: boolean // false: every push in it only deletes remote branches or tags
}

function read(command: string): Deletions {
  // Control characters and odd spaces read differently here and in the shell.
  if (command.length > MAX_LENGTH || /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]|[^\S \t\n]/.test(command)) unsure()
  // A line joined inside a word ("$\" + "HOME") is not followed; after a space it only separates words.
  if (/(^|[^ \t])\\\n/.test(command)) unsure()
  const run: Run = { found: new Set(), placed: 0, otherPush: false, oddGit: false, linked: false, badLink: false, loops: 0 }
  walk(command, { cwd: new Set(['/work']), vars: new Map(), errexit: false }, run, 0)
  // The safety net: anything shellActions counts that was not looked at here is not understood.
  if (run.placed < commandsOf(command, 'delete').length || (!run.found.size && deletes(command))) run.found.add('other')
  if (run.badLink && (run.found.has('work') || run.found.has('git'))) run.found.add('other')
  const settings = command.replace(SIGN_IN_TEXT, '')
  if (run.found.has('git') && MOVES_GIT.test(settings)) run.found.add('other')
  if (run.found.has('remote') && (run.oddGit || MOVES_GIT.test(settings) || MOVES_REMOTE.test(settings))) run.found.add('other')
  return { scopes: ORDER.filter((x) => run.found.has(x)), otherPush: run.otherPush || !commandsOf(command, 'push').every(onlyDeletes) }
}

function placed(command: string): Deletions {
  try {
    return read(command)
  } catch {
    return { scopes: ['other'], otherPush: true }
  }
}

export function readDeletions(command: string): Deletions {
  const out = placed(command)
  // No folder is sure; any push in the line still needs its own permission.
  return out.scopes.includes('other') && staysHere(command) ? { scopes: ['computer'], otherPush: true } : out
}

export const deleteScopes = (command: string): DeleteScope[] => readDeletions(command).scopes
