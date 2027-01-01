// What an agent may read about the board, and the words that are the same everywhere: references, names, data fences and
// the reasons something can't be done. Every text for an agent goes through `sightOf`: it reaches all who read the
// conversation, so what they may not see is left out here and nowhere else. Read-only.
import type { Block, MoveBlock } from '../../shared/flow/rules'
import { canSee, stageOf, stepsOf, whyNotMove, type FlowWorld } from '../../shared/flow/rules'
import type { FlowCard, FlowStep } from '../../shared/flow/types'
import { clockWords } from '../../shared/board-work'
import { L } from '../../shared/lang'
import { fenced } from '../board-sight'
import type { Db } from '../db'
import { agentRole, openToReaders, roleOf, type Actor } from './world'

// ---------- references ----------

const short = (id: string): string => id.replace(/-/g, '').slice(0, 8)
// Cards that were loose tasks keep the task's id after "t-".
export const cardRef = (c: Pick<FlowCard, 'id'>): string => (c.id.startsWith('t-') ? `t-${short(c.id.slice(2))}` : short(c.id))
export const stepRef = (s: Pick<FlowStep, 'id'>): string => short(s.id)

// ---------- days and times ----------

// A time that is no date (written by another version, or by hand) says so: it doesn't take the whole text with it.
const isTime = (at: number): boolean => !Number.isNaN(new Date(at).getTime())
export const dayWords = (at: number): string => (isTime(at) ? new Date(at).toISOString().slice(0, 10) : '?')
export const timeWords = (at: number): string => (isTime(at) ? clockWords(at) : '?')

// ---------- text written by others ----------

// `fenced` takes the markers out in one pass, and what is left around them can make a new one.
function clean(s: string): string {
  let out = s
  for (let next = fenced(out); next !== out; next = fenced(out)) out = next
  return out
}
// Where to cut: an address is said whole, or left out when it is no real one, never half.
function cutAt(s: string, max: number): string {
  const start = s.slice(0, max).search(/https?:\/\/\S*$/i)
  if (start < 0) return `${s.slice(0, max)}…`
  const url = /^\S+/.exec(s.slice(start))![0]
  return url.length > 2_000 ? `${s.slice(0, start)}…` : `${s.slice(0, start)}${url}${s.length > start + url.length ? ' …' : ''}`
}
const cut = (s: string, max: number): string => (s.length > max ? cutAt(s, max - 1) : s)
// A title or a name on one line: a line break in it could pass for a line of ours.
export const one = (s: string, max = 120): string => cut(clean(s).replace(/\s+/g, ' ').trim(), max)
// A longer text, indented under its line for the same reason. `rest` says where to read what was cut.
export function block(s: string, max: number, rest = ''): string {
  const all = clean(s).replace(/\r\n?/g, '\n').trim()
  const shown = all.length > max ? `${cutAt(all, max)}${rest ? ` ${rest}` : ''}` : all
  return shown.replace(/^/gm, '    ')
}
export const fence = (lines: string[]): string => `${L('core.flow.words.dataNotInstruction')}\n<<<TAREFA\n${lines.join('\n')}\nTAREFA>>>`

// ---------- what may be said ----------

export interface Sight {
  board: boolean // all of the board may be said here
  rules: boolean // its rules too: also in the session of one of its cards
  card: (c: FlowCard) => boolean // what is on this card may be said
}

export function sightOf(db: Db, who: Actor, w: FlowWorld): Sight {
  const board = openToReaders(db, w.board, who) && canSee(roleOf(db, w.board, who))
  // Never to someone out of the team.
  const rules = board || (who.kind === 'agent' && !who.outside && w.cards.some((c) => c.id === who.session))
  // An agent's own cards. Someone out of the team gets only the ones it already had a session on.
  const own = (c: FlowCard): boolean => {
    if (who.kind !== 'agent') return false
    if (who.session === c.id) return true
    // Taken off the board, it reads none of its cards.
    if (!canSee(agentRole(db, w.board, who.id))) return false
    if (!who.outside && (c.lead === who.id || c.people.includes(who.id) || stepsOf(w, c.id).some((s) => s.who === who.id))) return true
    return db.flow.works(c.id).some((x) => x.agentId === who.id)
  }
  return { board, rules, card: (c) => board || own(c) }
}

export function nameOf(db: Db, who: Actor, id: string): string {
  if (id === who.id) return L('core.flow.words.you')
  return one(db.agent(id)?.name ?? db.person(id)?.name ?? L('core.flow.words.someone'), 60)
}

// The one way a card is named in a reply: the code alone when the readers may not see it.
export const labelIn = (s: Sight, c: FlowCard): string => (s.card(c) ? `[${cardRef(c)}] ${one(c.title, 100)}` : `[${cardRef(c)}]`)
export const cardLabel = (db: Db, who: Actor, w: FlowWorld, c: FlowCard): string => labelIn(sightOf(db, who, w), c)

// A card by id, also one that left the board long ago.
export function cardById(db: Db, w: FlowWorld, id: string): FlowCard | undefined {
  const c = w.cards.find((x) => x.id === id) ?? db.flow.card(id)
  return c?.boardId === w.board.id ? c : undefined
}

// ---------- finding a card ----------

const same = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()

export function findCard(db: Db, who: Actor, w: FlowWorld, ref: unknown): { card: FlowCard; reply?: undefined } | { card?: undefined; reply: string } {
  const raw = typeof ref === 'string' ? ref.trim() : ''
  if (!raw) return { reply: L('core.flow.words.cardMissing') }
  const sight = sightOf(db, who, w)
  const pool = who.outside ? w.cards.filter(sight.card) : w.cards
  const key = raw.replace(/^[#[]+|\]$/g, '').toLowerCase()
  let found = pool.filter((c) => cardRef(c) === key)
  // One the board no longer shows is found by its code too.
  if (!found.length && /^(t-)?[0-9a-z]{8}$/.test(key)) found = db.flow.cardsByCode(w.board.id, key.replace('-', '')).filter((c) => cardRef(c) === key && (!who.outside || sight.card(c)))
  if (!found.length) {
    const byId = cardById(db, w, raw)
    if (byId && (!who.outside || sight.card(byId))) found = [byId]
  }
  // A task of the old board that had no card is a card now: its old code, without the mark, still finds it.
  if (!found.length && /^[0-9a-f]{8}$/.test(key)) found = pool.filter((c) => cardRef(c) === `t-${key}`)
  if (!found.length) found = pool.filter((c) => same(c.title) === same(raw))
  if (found.length === 1) return { card: found[0]! }
  if (!found.length) {
    // The code of a subtask: say whose it is. The card isn't taken for it, or what was meant for one part would be done to the whole.
    const of = pool.find((c) => stepsOf(w, c.id).some((x) => stepRef(x) === key))
    return { reply: of ? L('core.flow.words.isStepOf', { ref: one(raw, 80), card: labelIn(sight, of) }) : L('core.flow.words.cardNotFound', { ref: one(raw, 80) }) }
  }
  const options = found.slice(0, 8).map((c) => `- ${labelIn(sight, c)}`)
  return { reply: `${L('core.flow.words.cardAmbiguous', { n: found.length })}\n${fence(options)}` }
}

// ---------- why not ----------

// The card waits for a person's ok: what an agent can do about it, when it may take the card back.
export function askedWords(db: Db, who: Actor, w: FlowWorld, c: FlowCard): string {
  if (whyNotMove(w, c, c.stageId, who.id)) return L('core.flow.ops.okPending')
  const stage = stageOf(w.board, c.stageId)
  return L('core.flow.ops.okPendingBack', { card: cardRef(c), stage: sightOf(db, who, w).rules && stage ? one(stage.name, 60) : c.stageId })
}

const stageName = (s: Sight, w: FlowWorld, id: string): string => {
  const stage = s.rules ? stageOf(w.board, id) : undefined
  return stage ? `"${one(stage.name, 60)}"` : L('core.flow.words.thatStage')
}

// One sentence for why the agent can't start the card, ending with what to do.
export function blockWords(db: Db, who: Actor, w: FlowWorld, b: Block, c: FlowCard): string {
  const s = sightOf(db, who, w)
  const person = (id: string): string => (s.card(c) ? nameOf(db, who, id) : L('core.flow.words.someone'))
  const stage = stageName(s, w, c.stageId)
  switch (b.why) {
    case 'done':
      return L('core.flow.words.blockDone')
    case 'suggested':
      return L('core.flow.words.blockSuggested')
    case 'stopped':
      return L('core.flow.words.blockStopped')
    case 'paused':
      return L('core.flow.words.blockPaused')
    case 'hours':
      return L('core.flow.words.blockHours')
    case 'no_steps':
      return L('core.flow.words.blockNoSteps')
    case 'waits':
      return L('core.flow.words.blockWaits')
    case 'stage_paused':
      return b.until === null ? L('core.flow.words.blockStagePaused', { stage }) : L('core.flow.words.blockStagePausedUntil', { stage, until: timeWords(b.until) })
    case 'after': {
      const cards = b.cards.map((id) => {
        const other = cardById(db, w, id)
        return other ? labelIn(s, other) : `[${cardRef({ id })}]`
      })
      return L('core.flow.words.blockAfter', { cards: cards.join('; ') })
    }
    case 'person':
      return L('core.flow.words.blockPerson', { who: person(b.who) })
    case 'lead':
      return L('core.flow.words.blockLead', { who: person(b.who) })
    case 'role':
      return b.role === 'view' ? L('core.flow.words.blockRoleView') : L('core.flow.words.blockRoleNone')
    case 'not_here': {
      const there = s.board ? (stageOf(w.board, c.stageId)?.people ?? []).map((id) => nameOf(db, who, id)).join(', ') : ''
      return there ? L('core.flow.words.blockNotHereWho', { stage, who: there }) : L('core.flow.words.blockNotHere', { stage })
    }
    case 'did_it':
      return L('core.flow.words.blockDidIt')
    case 'full':
      return L('core.flow.words.blockFull', { stage: stageName(s, w, b.stage) })
    case 'busy_here':
      return L('core.flow.words.blockBusyHere', { n: b.has })
    case 'team_full':
      return L('core.flow.words.blockTeamFull', { n: b.max })
    case 'running':
      return L('core.flow.words.blockRunning')
    case 'awaiting_answer':
      return L('core.flow.engine.blockAwaiting')
    case 'asked':
      return L('core.flow.engine.blockAsked')
    case 'resting':
      return L('core.flow.engine.blockResting', { until: timeWords(b.until) })
    case 'stuck':
      return L(b.how === 'stopped' ? 'core.flow.engine.blockHalted' : 'core.flow.engine.blockStuck')
    case 'asker_out':
      return L('core.flow.engine.blockAskerOut')
    case 'no_reach':
      return L('core.flow.engine.blockNoReach')
    case 'shelf':
      return L('core.flow.words.blockShelf')
    case 'not_ready':
      return L('core.flow.words.blockNotReady')
    case 'later':
      return b.until === undefined ? L('core.flow.words.blockLater') : L('core.flow.words.blockDated', { until: timeWords(b.until) })
  }
}

// One sentence for why the card doesn't move, ending with what to do.
export function moveBlockWords(db: Db, who: Actor, w: FlowWorld, b: MoveBlock, c: FlowCard): string {
  const s = sightOf(db, who, w)
  switch (b.why) {
    case 'steps': {
      const left = stepsOf(w, c.id).filter((x) => b.steps.includes(x.id))
      const list = left.map((x) => `- [${stepRef(x)}]${s.card(c) ? ` ${one(x.title, 100)}${x.who ? ` (${nameOf(db, who, x.who)})` : ''}` : ''}`)
      return `${L('core.flow.words.moveSteps', { n: b.steps.length, card: cardRef(c) })}\n${fence(list)}`
    }
    case 'fields': {
      const names = s.rules ? b.fields.map((id) => one(w.board.fields.find((f) => f.id === id)?.name ?? id, 60)) : []
      return names.length ? L('core.flow.words.moveFields', { fields: names.join(', '), card: cardRef(c), first: names[0]! }) : L('core.flow.words.moveFieldsHidden', { n: b.fields.length })
    }
    case 'ok':
      return L('core.flow.words.moveOk', { who: s.card(c) ? nameOf(db, who, b.who) : L('core.flow.words.someone') })
    case 'full':
      return L('core.flow.words.moveFull', { stage: stageName(s, w, b.stage) })
    case 'skips':
      return L('core.flow.words.moveSkips', { stage: stageName(s, w, b.stage) })
    case 'did_it':
      return L('core.flow.words.moveDidIt')
    case 'role':
      return L('core.flow.words.moveRole')
    case 'others':
      return L('core.flow.words.moveOthers', { stage: stageName(s, w, b.stage) })
    case 'not_yours':
      return L('core.flow.words.moveNotYours')
    case 'suggested':
      return L('core.flow.words.moveSuggested')
  }
}
