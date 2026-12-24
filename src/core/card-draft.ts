// The app's own help with a new card: what the person wrote and gave (files, pictures, documents) turned into a title, a
// why and subtasks with who does each and in what order, asking only what would change the card. One call of the cheap
// model, no tools. What it answers is checked here; keeping it is card-drafts.ts's.
import { MAX_CARD_TASKS, MAX_CARD_TEXT, MAX_CARD_TITLE, NORMAL, isPriority, type CardDraft, type DraftSaid, type DraftSubtask } from '../shared/cards'
import type { Epic } from '../shared/goals'
import { L, locale } from '../shared/lang'
import { MAX_TASK_TITLE, type Agent, type Person } from '../shared/types'

export interface DraftWith {
  me: Person
  agents: Pick<Agent, 'id' | 'name' | 'role'>[]
  people: Pick<Person, 'id' | 'name'>[]
  epics: Pick<Epic, 'id' | 'title'>[]
  given: { name: string; text?: string; image?: 'seen' | 'unseen' }[] // what came with it, already read
  today: string // YYYY-MM-DD, where the person is
}
export interface Answer {
  card: CardDraft
  say: string
  question?: string
  options?: string[]
}
export const MAX_GIVEN = 40_000
const MAX_TALK = 12

export const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
// Nothing given can close the block it is quoted in.
export const safe = (s: string): string => s.replace(/[<>]{3,}/g, ' ')
export const block = (tag: string, body: string): string => `<<<${tag}\n${safe(body)}\n${tag}>>>`

// The next two weeks, so a day said by name ("terça") is read off a list and not worked out.
export function calendar(today: string): string {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number]
  return Array.from({ length: 15 }, (_, i) => {
    const at = new Date(Date.UTC(y, m - 1, d + i))
    return `${at.toISOString().slice(0, 10)} ${at.toLocaleDateString(locale(), { weekday: 'long', timeZone: 'UTC' })}`
  }).join('\n')
}

// The card as a model is shown it, in the words the answer uses.
export const cardJson = (c: CardDraft, who: (id: string) => string | undefined, project: (id: string) => string | undefined): string =>
  JSON.stringify({
    titulo: c.title,
    porque: c.description,
    projeto: (c.epicId && project(c.epicId)) || null,
    prioridade: c.priority,
    prazo: c.due ?? null,
    subtarefas: c.subtasks.map((s) => ({ titulo: s.title, quem: who(s.agentId ?? s.personId ?? '') ?? null, depois: s.after === undefined ? null : s.after + 1 }))
  })

export async function draftCard(ask: (system: string, prompt: string) => Promise<string>, p: { text: string; card?: CardDraft; said: DraftSaid[] }, w: DraftWith): Promise<Answer> {
  // Short codes instead of ids: a model copies them right, and what isn't on the list is dropped.
  const who = new Map<string, { agentId: string } | { personId: string }>()
  const code = new Map<string, string>()
  const agents = w.agents.map((a, i) => (who.set(`A${i + 1}`, { agentId: a.id }), code.set(a.id, `A${i + 1}`), `A${i + 1} = ${clean(a.name, 80)}${a.role ? ` (${clean(a.role, 120)})` : ''}, ${L('core.cardDraft.agent')}`))
  const people = w.people.map((x, i) => (who.set(`P${i + 1}`, { personId: x.id }), code.set(x.id, `P${i + 1}`), `P${i + 1} = ${clean(x.name, 80)}${x.id === w.me.id ? `, ${L('core.cardDraft.whoWrote')}` : ''}, ${L('core.cardDraft.person')}`))
  const epics = new Map(w.epics.map((e, i) => [`J${i + 1}`, e.id]))
  const each = Math.floor(MAX_GIVEN / Math.max(1, w.given.length))
  const given = w.given
    .map((g) => `### ${clean(g.name, 200)}\n${g.image ? L(g.image === 'seen' ? 'core.cardDraft.pictureAttached' : 'core.cardDraft.pictureNotShown') : (g.text ?? '').slice(0, each)}`)
    .join('\n\n')
  const c = p.card
  const now = c && cardJson(c, (id) => code.get(id), (id) => [...epics].find(([, e]) => e === id)?.[0])
  const prompt = [
    L('core.cardDraft.prompt', { today: w.today, calendar: calendar(w.today), team: safe([...agents, ...people].join('\n')), projects: safe(w.epics.map((e, i) => `J${i + 1} = ${clean(e.title, 120)}`).join('\n')) || '-', said: safe(p.text.slice(0, MAX_CARD_TEXT)) }),
    given ? `${L('core.cardDraft.given')}\n${block('ANEXOS', given)}` : '',
    now ? `${L('core.cardDraft.cardNow')}\n${block('CARTAO', now)}` : '',
    p.said.length ? `${L('core.cardDraft.talk')}\n${block('CONVERSA', p.said.slice(-MAX_TALK).map((s) => `- ${s.by === 'me' ? clean(w.me.name, 80) : 'Tucano'}: ${clean(`${s.text}${s.question ? ` ${s.question}` : ''}`, 1_000)}`).join('\n'))}` : '',
    L('core.cardDraft.answer', { open: '{', close: '}' }),
    // On a change, what it leaves out stays: a title the person wrote is not written over by one worded again.
    now ? L('core.cardDraft.onlyChanges') : ''
  ]
    .filter(Boolean)
    .join('\n\n')
  // A bad answer gets one more try; an engine that fails or times out does not.
  const system = L('core.cardDraft.system')
  return read(await ask(system, prompt), c, who, epics, w.today) ?? read(await ask(system, prompt), c, who, epics, w.today) ?? fail()
}

const fail = (): never => {
  throw new Error('unreadable answer')
}

function read(out: string, had: CardDraft | undefined, who: Who, epics: Map<string, string>, today: string): Answer | undefined {
  try {
    return answerFrom(JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)) as Record<string, unknown>, had, who, epics, today)
  } catch {
    return undefined
  }
}

export type Who = Map<string, { agentId: string } | { personId: string }>

// The check every answer goes through, the fast model's and an agent's (card-helper-run.ts). `who` and `epics` map what
// the answer may name to what is kept. Undefined: not an answer. A key left out keeps what the card had; null takes it off.
export function answerFrom(o: Record<string, unknown>, had: CardDraft | undefined, who: Who, epics: Map<string, string>, today: string): Answer | undefined {
  const title = clean(o['titulo'], MAX_CARD_TITLE) || had?.title
  if (!title) return undefined
  const description = 'porque' in o ? (typeof o['porque'] === 'string' ? o['porque'].trim().slice(0, MAX_CARD_TEXT) : '') : (had?.description ?? '')
  const epicId = 'projeto' in o ? epics.get(String(o['projeto'] ?? '')) : had?.epicId
  const due = !('prazo' in o) ? had?.due : /^\d{4}-\d{2}-\d{2}$/.test(String(o['prazo'] ?? '')) && !Number.isNaN(Date.parse(String(o['prazo']))) && String(o['prazo']) >= today ? String(o['prazo']) : undefined
  const priority = Number(o['prioridade'])
  const question = clean(o['pergunta'], 300)
  return {
    card: {
      title,
      description,
      priority: o['prioridade'] != null && isPriority(priority) ? priority : (had?.priority ?? NORMAL),
      subtasks: Array.isArray(o['subtarefas']) ? subtasksFrom(o['subtarefas'] as Record<string, unknown>[], who) : (had?.subtasks ?? []),
      ...(epicId ? { epicId } : {}),
      ...(due ? { due } : {})
    },
    say: clean(o['fala'], 600),
    ...(question ? { question, options: (Array.isArray(o['opcoes']) ? o['opcoes'] : []).map((x) => clean(x, 60)).filter(Boolean).slice(0, 4) } : {})
  }
}

// `depois` counts from 1 in the model's own list; `after` is the place in the list that is kept, always before its own.
function subtasksFrom(list: Record<string, unknown>[], who: Who): DraftSubtask[] {
  const at = new Map<number, number>() // the model's number → the place kept
  const out: DraftSubtask[] = []
  list.slice(0, MAX_CARD_TASKS).forEach((s, i) => {
    const title = clean(s?.['titulo'], MAX_TASK_TITLE)
    if (!title) return
    const after = at.get(Number(s['depois']))
    at.set(i + 1, out.length)
    out.push({ title, ...(who.get(String(s['quem'] ?? '')) ?? {}), ...(after !== undefined ? { after } : {}) })
  })
  return out
}
