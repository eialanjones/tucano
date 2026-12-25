// A shell line as words and operators, keeping what delete-scope.ts needs and simpleCommands drops: which
// parts were quoted, which are variables or substitutions, and where the operators and heredocs are.
// It takes only plain shell it surely reads as bash does: anything else throws Unsure.
import { shellActions } from './actions'

export class Unsure extends Error {}
export const unsure = (): never => {
  throw new Unsure()
}

// A deletion inside text another program runs (ssh, docker, a heredoc…).
export const HIDDEN_DELETE = /\brm\s+(?:\S+\s+)*?(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)(\s|$)|\s-delete\b|\s--delete\b/

export type Part = { k: 'lit'; v: string; q: boolean } | { k: 'var'; n: string; q: boolean } | { k: 'sub'; src: string; q: boolean } | { k: 'unk'; q: boolean }
export type Word = Part[]
export type Token = { op: string } | { word: Word; redirect?: true }

// A heredoc's "<<": only a plain name, quoted or not.
const HEREDOC = /^<<(-?)[ \t]*(?:'([A-Za-z_]\w*)'|"([A-Za-z_]\w*)"|\\?([A-Za-z_]\w*))(?=[\s;&|()<>]|$)/
// ${name}, ${#name}, ${name[@]} and ${name:-plain text}: nothing that assigns, runs or nests.
const BRACED = /^(?:[#!]?[A-Za-z_]\w*(?:\[[@*]\])?|[0-9@*#?])(?:(?::[-?+]|[-?+#%/,^]|:(?= ?-?\d))[^'"`$\\{}()\n=[]*)?$/

const ARITHMETIC = /^\$\(\([A-Za-z0-9_$ \t+\-*/%]*\)\)/

// The body of a heredoc, from the newline at `at`: its lines and the index of the newline after its end.
function heredocBody(src: string, at: number, end: string, dash: boolean): { lines: string[]; next: number } {
  const lines: string[] = []
  for (let j = at + 1; j <= src.length; ) {
    const e = src.indexOf('\n', j)
    const line = src.slice(j, e < 0 ? src.length : e)
    j = e < 0 ? src.length + 1 : e + 1
    if ((dash ? line.replace(/^\t+/, '') : line) === end) return { lines, next: Math.min(src.length, j - 1) }
    lines.push(line)
  }
  return unsure()
}

// The index of the quote closing a $'…', which has escapes of its own ("\'" among them).
function ansiEnd(src: string, from: number): number {
  let j = from
  while (j < src.length && src[j] !== "'") j += src[j] === '\\' ? 2 : 1
  return j < src.length ? j : unsure()
}

// From an opening "(", the index of its closing ")", past quotes, comments and heredocs.
function closing(src: string, from: number): number {
  let level = 0
  const pending: { end: string; dash: boolean }[] = []
  for (let j = from; j < src.length; j++) {
    const c = src[j]!
    const before = src[j - 1] ?? ' '
    if (c === '\\') j++
    else if (c === '#' && /[\s;&|()<>]/.test(before)) {
      const e = src.indexOf('\n', j)
      j = e < 0 ? src.length : e - 1
    } else if (c === '$' && src[j + 1] === "'") j = ansiEnd(src, j + 2)
    else if (c === "'") {
      const e = src.indexOf("'", j + 1)
      j = e < 0 ? unsure() : e
    } else if (c === '"') {
      for (j++; j < src.length && src[j] !== '"'; j++) if (src[j] === '\\') j++
    } else if (c === '<' && src[j + 1] === '<' && src[j + 2] !== '<' && before !== '<') {
      const m = HEREDOC.exec(src.slice(j, j + 90)) ?? unsure()
      pending.push({ end: (m[2] ?? m[3] ?? m[4])!, dash: !!m[1] })
      j += m[0].length - 1
    } else if (c === '\n' && pending.length) {
      for (const d of pending.splice(0)) j = heredocBody(src, j, d.end, d.dash).next
      j--
    } else if (c === 'c' && /[\s;&|()]/.test(before) && /^case\s/.test(src.slice(j, j + 5))) unsure() // its ")" would end it early
    else if (c === '(') level++
    else if (c === ')' && --level === 0) return j
  }
  return unsure()
}

// What follows a "$": the part it makes and the index of its last character.
function dollar(src: string, i: number, q: boolean): { part: Part; end: number } | undefined {
  const next = src[i + 1] ?? ''
  if (next === '(') {
    if (src[i + 2] === '(') {
      // Arithmetic assigns and reads "<<" as a shift: only a plain sum is taken.
      const sum = ARITHMETIC.exec(src.slice(i)) ?? unsure()
      if (/\+\+|--/.test(sum[0])) unsure()
      return { part: { k: 'unk', q }, end: i + sum[0].length - 1 }
    }
    const j = closing(src, i + 1)
    return { part: { k: 'sub', src: src.slice(i + 2, j), q }, end: j }
  }
  if (next === '[') unsure()
  if (next === '{') {
    const j = src.indexOf('}', i)
    const inner = j < 0 ? unsure() : src.slice(i + 2, j)
    if (/^[A-Za-z_]\w*$/.test(inner)) return { part: { k: 'var', n: inner, q }, end: j }
    if (!BRACED.test(inner)) unsure()
    return { part: { k: 'unk', q }, end: j }
  }
  const name = /^[A-Za-z_]\w*/.exec(src.slice(i + 1))?.[0]
  if (name) return { part: { k: 'var', n: name, q }, end: i + name.length }
  if (/[0-9@*#?$!-]/.test(next)) return { part: { k: 'unk', q }, end: i + 1 }
  return undefined
}

function backtick(src: string, i: number): { src: string; end: number } {
  const j = src.indexOf('`', i + 1)
  const inner = src.slice(i + 1, j < 0 ? unsure() : j)
  if (/\\|#|<</.test(inner)) unsure()
  return { src: inner, end: j }
}

// The line as words and operators. Redirections are dropped with their targets; heredoc bodies are
// taken out and must hold no deletion.
export function tokenize(src: string): Token[] {
  const tokens: Token[] = []
  let word: Word = []
  let started = false
  let redirect = false // the next word is a redirection's target
  let test = false // inside [[ … ]]
  const bodies: { end: string; dash: boolean; quoted: boolean }[] = []
  const lit = (v: string, q: boolean): void => {
    const last = word[word.length - 1]
    if (last?.k === 'lit' && last.q === q) last.v += v
    else word.push({ k: 'lit', v, q })
    started = true
  }
  const add = (p: Part): void => {
    word.push(p)
    started = true
  }
  const end = (): void => {
    if (!started) return
    // A redirection's target is no argument, but what runs inside it runs.
    if (!redirect) {
      tokens.push({ word })
      const first = word[0]
      if (word.length === 1 && first?.k === 'lit' && !first.q) {
        if (first.v === '[[') test = true
        else if (first.v === ']]') test = false
      }
    }
    // Text fed to a command (<<<) that deletes is not looked into.
    else if (HIDDEN_DELETE.test(raw(word))) unsure()
    else if (word.some((p) => p.k === 'sub')) tokens.push({ word, redirect: true })
    redirect = false
    word = []
    started = false
  }
  const op = (o: string): void => {
    end()
    if (test && o !== '&&' && o !== '||') unsure()
    tokens.push({ op: o })
  }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    const two = src.slice(i, i + 2)
    if (c === '\\') {
      if (src[i + 1] === '\n') i++
      else if (i + 1 < src.length) lit(src[++i]!, true)
    } else if (c === "'") {
      const j = src.indexOf("'", i + 1)
      lit(src.slice(i + 1, j < 0 ? unsure() : j), true)
      i = j
    } else if (c === '"') {
      lit('', true)
      let j = i + 1
      for (; j < src.length && src[j] !== '"'; j++) {
        const d = src[j]!
        if (d === '\\' && '"\\$`\n'.includes(src[j + 1] ?? ' ')) {
          if (src[++j] !== '\n') lit(src[j]!, true)
        } else if (d === '`') {
          const x = backtick(src, j)
          add({ k: 'sub', src: x.src, q: true })
          j = x.end
        } else if (d === '$') {
          const x = dollar(src, j, true)
          if (x) (add(x.part), (j = x.end))
          else lit('$', true)
        } else lit(d, true)
      }
      if (j >= src.length) unsure()
      i = j
    } else if (c === '`') {
      const x = backtick(src, i)
      add({ k: 'sub', src: x.src, q: false })
      i = x.end
    } else if (c === '$' && src[i + 1] === "'") {
      i = ansiEnd(src, i + 2)
      add({ k: 'unk', q: true })
    } else if (c === '$' && src[i + 1] === '"') unsure()
    else if (c === '$') {
      const x = dollar(src, i, false)
      if (x) (add(x.part), (i = x.end))
      else lit('$', false)
    } else if ((c === '<' || c === '>') && src[i + 1] === '(') {
      const j = closing(src, i + 1)
      add({ k: 'sub', src: src.slice(i + 2, j), q: false })
      add({ k: 'unk', q: false })
      i = j
    } else if (c === '<' || c === '>' || two === '&>') {
      if (test) unsure()
      if (started && word.length === 1 && word[0]!.k === 'lit' && /^\d+$/.test(word[0]!.v)) ((word = []), (started = false))
      else end()
      if (two === '<<' && src[i + 2] !== '<') {
        const m = HEREDOC.exec(src.slice(i, i + 90)) ?? unsure()
        bodies.push({ end: (m[2] ?? m[3] ?? m[4])!, dash: !!m[1], quoted: !m[4] || m[0].includes('\\') })
        i += m[0].length - 1
      } else {
        while ('<>&|'.includes(src[i + 1] ?? ' ')) i++
        redirect = true
      }
    } else if (c === '#' && !started) {
      const j = src.indexOf('\n', i)
      i = j < 0 ? src.length : j - 1
    } else if (c === '\n') {
      op('\n')
      for (const b of bodies.splice(0)) {
        const { lines, next } = heredocBody(src, i, b.end, b.dash)
        i = next
        // Unquoted, the shell expands the body: a joined line may hide its end, and ${x:=…} assigns.
        if (!b.quoted && lines.some((l) => l.endsWith('\\') || /\$\{[^}]*=|\$\(\(|\$\[/.test(l))) unsure()
        if (deletes(lines.join('\n')) || lines.some((l) => deletes(l) || HIDDEN_DELETE.test(l))) unsure()
      }
    } else if (two === '&&' || two === '||') (op(two), i++)
    else if (two === '|&') (op('|'), i++)
    else if (c === ';') {
      op(';')
      while (';&'.includes(src[i + 1] ?? ' ')) i++
    } else if (c === '(' && src[i + 1] === '(') unsure()
    else if ('&|()'.includes(c)) op(c)
    else if (' \t'.includes(c)) end()
    else lit(c, false)
  }
  end()
  if (bodies.length || redirect) unsure()
  return tokens
}

export const deletes = (command: string): boolean => shellActions(command).includes('delete')

// A word as written, with what only the shell knows left as "$".
export const raw = (w: Word): string => w.map((p) => (p.k === 'lit' ? p.v : p.k === 'var' ? `$${p.n}` : '$()')).join('')
// A word that is only text, quoted or not.
export const text = (w: Word | undefined): string | undefined => (w?.every((p) => p.k === 'lit') ? raw(w) : undefined)
// A word written plainly: no quotes, no escapes, nothing to expand.
export const plain = (w: Word | undefined): string | undefined => (w?.length === 1 && w[0]!.k === 'lit' && !w[0]!.q ? w[0]!.v : undefined)
