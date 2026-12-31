// Who said what, and when, as the code knows it from the captions: who asked for something, whether the yes to a
// question came from them, and what was said to the agent that got no answer. Never from the voice's model, which
// hears one mixed sound.
const STEP_MS = 250
const WAIT_MS = 3_000 // captions come about a second late, and grow
const QUIET_MS = 1_200 // a caption untouched for this long is whole
const LEAST_MS = 800 // wait at least this: somebody talking over may not be here yet
const LEAST_GUESTS_MS = 1_500
const JOINED_MS = 3_000 // two captions of one person this close are one sentence
const UNANSWERED_MS = 2_500
const KEPT = 200
const OVERLAP_MS = 400 // a yes may begin just before the question is over
const SPOKEN_BY_MS = 4_000 // taken as heard by then, when its end wasn't told

// A question in what the agent said, "tá?" and the like aside.
const TAG = /(?<![\p{L}])(?:t[áa](?: bom| certo)?|ok|okay|certo|n[ée]|viu|beleza|tudo bem|right)\s*\?/giu
export const asks = (text: string): boolean => text.replace(TAG, ' ').includes('?')

interface Said {
  uuid: string
  at: number // when it began to be said
  end: number
  text: string
  touched: number
  taken?: boolean // already put to the voice as a question
}

export interface Order {
  personId: string
  text: string // every word of theirs that counts
  last: string
  end: number // of the last of those captions
  question?: string // the agent's last turn before them, when it asked one and they began after it was said
}

export interface Utterance {
  uuid: string
  text: string
  keys: string[]
  start: number
  end: number
}

export class Heard {
  private said = new Map<string, Said>()
  private turns: { at: number; question?: string; said?: number }[] = [] // of the agent's; `said`: when it was heard whole
  private input = 0 // when the voice was last given something to answer: what was said, or asked
  private floor = 0 // nothing that ended before this is part of an order

  caption(key: string, uuid: string, text: string, at: number, ms: number): void {
    const had = this.said.get(key)
    this.said.set(key, { ...had, uuid, at, end: at + ms, text, touched: Date.now() })
    if (this.said.size > KEPT) this.said.delete(this.said.keys().next().value as string)
  }

  settled(key: string): void {
    const s = this.said.get(key)
    if (s) s.touched = Math.min(s.touched, Date.now() - QUIET_MS)
  }

  turned(text: string): void {
    this.turns.push({ at: Date.now(), ...(asks(text) ? { question: text } : {}) })
    if (this.turns.length > KEPT) this.turns.shift()
  }

  // Cut short before it asked: nothing was asked.
  cut(text: string): void {
    const turn = this.turns[this.turns.length - 1]
    if (turn && !asks(text)) delete turn.question
  }

  // The room heard it out.
  quiet(): void {
    const turn = this.turns[this.turns.length - 1]
    if (turn) turn.said ??= Date.now()
  }

  // What one person said since the agent's last turn.
  latest(uuid: string): string {
    const after = this.turns[this.turns.length - 1]?.at ?? 0
    return [...this.said.values()]
      .filter((s) => s.uuid === uuid && s.end > after)
      .sort((a, b) => a.at - b.at)
      .map((s) => s.text)
      .join(' ')
  }

  spoken(): void {
    this.input = Date.now()
  }

  // The name was called, or we told the voice something of our own: what came before asks for nothing.
  from(at: number): void {
    this.floor = Math.max(this.floor, at)
  }

  private async wait(pick: () => Said[], ready: (list: Said[]) => boolean, least: number, over: () => boolean): Promise<Said[]> {
    const until = Date.now() + WAIT_MS
    const from = Date.now()
    for (;;) {
      const list = pick()
      const now = Date.now()
      if (over() || now >= until || (now - from >= least && ready(list) && list.every((s) => now - s.touched >= QUIET_MS))) return list
      await new Promise((r) => setTimeout(r, STEP_MS))
    }
  }

  private one(list: Said[], member: (uuid: string) => string | undefined): Order | undefined {
    const sorted = [...list].sort((a, b) => a.at - b.at)
    const ids = new Set(sorted.map((s) => member(s.uuid)))
    const [personId] = ids
    if (ids.size !== 1 || !personId) return undefined
    const last = sorted[sorted.length - 1]!
    return { personId, text: sorted.map((s) => s.text).join(' '), last: last.text, end: Math.max(...sorted.map((s) => s.end)) }
  }

  // Whoever asked for what the voice is now doing: the one person of the team who spoke since the agent's last turn
  // before what it is answering. Its "let me check", said before the tool, does not move that line.
  async order(member: (uuid: string) => string | undefined, guests: boolean, over: () => boolean): Promise<Order | undefined> {
    if (!this.input) return undefined
    const input = this.input
    const turn = [...this.turns].reverse().find((t) => t.at <= input)
    const after = turn?.at ?? 0
    const floor = this.floor
    const list = await this.wait(
      () => [...this.said.values()].filter((s) => s.end > after && s.end >= floor),
      (l) => l.length > 0,
      guests ? LEAST_GUESTS_MS : LEAST_MS,
      over
    )
    const order = this.one(list, member)
    const last = Math.max(...list.map((s) => s.at))
    return order && turn?.question && last >= (turn.said ?? turn.at + SPOKEN_BY_MS) - OVERLAP_MS ? { ...order, question: turn.question } : order
  }

  // What was said after a question of the agent's: from one person only, with a sentence begun after it.
  async reply(asked: number, member: (uuid: string) => string | undefined, guests: boolean, over: () => boolean): Promise<Order | undefined> {
    const list = await this.wait(
      () => [...this.said.values()].filter((s) => s.end > asked),
      (l) => l.some((s) => s.at >= asked),
      guests ? LEAST_GUESTS_MS : LEAST_MS,
      over
    )
    return list.some((s) => s.at >= asked) ? this.one(list, member) : undefined
  }

  take(keys: Iterable<string>): void {
    for (const key of keys) {
      const s = this.said.get(key)
      if (s) s.taken = true
    }
  }

  // The last thing said, whole and by one person, that has had time to be answered and wasn't put to the voice.
  unanswered(since: number): Utterance | undefined {
    const all = [...this.said].sort((a, b) => a[1].at - b[1].at)
    const last = all[all.length - 1]
    const now = Date.now()
    if (!last || last[1].taken || last[1].end <= since || now - last[1].end < UNANSWERED_MS || now - last[1].touched < QUIET_MS) return undefined
    const parts = [last]
    for (let i = all.length - 2; i >= 0; i--) {
      const s = all[i]![1]
      if (s.uuid !== last[1].uuid || s.taken || parts[0]![1].at - s.end > JOINED_MS || s.end <= since) break
      parts.unshift(all[i]!)
    }
    return { uuid: last[1].uuid, text: parts.map(([, s]) => s.text).join(' '), keys: parts.map(([k]) => k), start: parts[0]![1].at, end: Math.max(...parts.map(([, s]) => s.end)) }
  }
}
