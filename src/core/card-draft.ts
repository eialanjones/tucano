// A new card from what the person wrote and gave (files, pictures, documents), put together with them: an agent of
// theirs, or the app itself, turns it into a title, a why and subtasks with who does each, asks what is missing, and
// changes it as they ask. Nothing is saved: the screen shows it to be checked (cards/NewCard.tsx).
import { L } from '../shared/lang'
import { MAX_CARD_TASKS, MAX_CARD_TEXT, MAX_CARD_TITLE, type CardDraft, type DraftTurn, type Priority } from '../shared/cards'
import { MAX_TASK_TITLE } from '../shared/types'
import type { Epic } from '../shared/goals'
import type { Agent, Person } from '../shared/types'

export interface DraftWith {
  me: Person
  helper?: Pick<Agent, 'name' | 'role' | 'instructions'> // the agent putting it together; unset: the app
  agents: Pick<Agent, 'id' | 'name' | 'handle' | 'role'>[]
  people: Pick<Person, 'id' | 'name'>[]
  epics: Pick<Epic, 'id' | 'title'>[]
  given: { name: string; text?: string; image?: true }[] // what came with it, already read
  today: string // YYYY-MM-DD, where the person is
}
const MAX_GIVEN = 40_000
const MAX_INSTRUCTIONS = 3_000

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const safe = (s: string): string => s.replace(/[<>]{3,}/g, ' ')

export async function draftCard(ask: (system: string, prompt: string) => Promise<string>, p: { text: string; card?: CardDraft; said?: { by: 'me' | 'helper'; text: string }[] }, w: DraftWith): Promise<DraftTurn> {
  // Short codes instead of ids: a model copies them right, and what isn't on the list is dropped.
  const who = new Map<string, { agentId: string } | { personId: string }>()
  const code = new Map<string, string>()
  const agents = w.agents.map((a, i) => (who.set(`A${i + 1}`, { agentId: a.id }), code.set(a.id, `A${i + 1}`), `A${i + 1} = ${a.name}${a.role ? ` (${clean(a.role, 120)})` : ''}, agente`))
  const people = w.people.map((x, i) => (who.set(`P${i + 1}`, { personId: x.id }), code.set(x.id, `P${i + 1}`), `P${i + 1} = ${x.name}${x.id === w.me.id ? `, ${L('core.cardDraft.whoWrote')}` : ''}, pessoa`))
  const epics = new Map(w.epics.map((e, i) => [`J${i + 1}`, e.id]))
  const each = Math.floor(MAX_GIVEN / Math.max(1, w.given.length))
  const given = w.given.map((g) => `### ${clean(g.name, 200)}\n${g.image ? L('core.cardDraft.pictureAttached') : safe(g.text ?? '').slice(0, each)}`).join('\n\n')
  const now = p.card && JSON.stringify({ titulo: p.card.title, porque: p.card.description, projeto: [...epics].find(([, id]) => id === p.card!.epicId)?.[0] ?? null, prioridade: p.card.priority, prazo: p.card.due ?? null, subtarefas: p.card.subtasks.map((s) => ({ titulo: s.title, quem: code.get(s.agentId ?? s.personId ?? '') ?? null })) })
  const prompt = [
    L('core.cardDraft.prompt', { said: safe(p.text.slice(0, MAX_CARD_TEXT)), team: [...agents, ...people].join('\n'), projects: w.epics.map((e, i) => `J${i + 1} = ${clean(e.title, 120)}`).join('\n') || '-', today: w.today }),
    given ? `${L('core.cardDraft.given')}\n<<<ANEXOS\n${given}\nANEXOS>>>` : '',
    now ? `${L('core.cardDraft.cardNow')}\n${now}` : '',
    p.said?.length ? `${L('core.cardDraft.talk')}\n${p.said.slice(-12).map((s) => `- ${s.by === 'me' ? w.me.name : (w.helper?.name ?? 'Tucano')}: ${safe(clean(s.text, 1_000))}`).join('\n')}` : '',
    L('core.cardDraft.answer', { open: '{', close: '}' })
  ]
    .filter(Boolean)
    .join('\n\n')
  const system = [L('core.cardDraft.system'), w.helper ? L('core.cardDraft.asHelper', { name: w.helper.name, role: clean(w.helper.role, 200), instructions: (w.helper.instructions ?? '').slice(0, MAX_INSTRUCTIONS) }) : ''].filter(Boolean).join('\n\n')
  const out = await ask(system, prompt)
  const o = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)) as Record<string, unknown>
  const title = clean(o['titulo'], MAX_CARD_TITLE)
  if (!title) throw new Error('no title')
  const subtasks = (Array.isArray(o['subtarefas']) ? (o['subtarefas'] as Record<string, unknown>[]) : []).slice(0, MAX_CARD_TASKS).flatMap((s) => {
    const t = clean(s?.['titulo'], MAX_TASK_TITLE)
    return t ? [{ title: t, ...(who.get(String(s['quem'] ?? '')) ?? {}) }] : []
  })
  const due = /^\d{4}-\d{2}-\d{2}$/.test(String(o['prazo'] ?? '')) && String(o['prazo']) >= w.today ? String(o['prazo']) : undefined
  const pr = Number(o['prioridade'])
  const epicId = epics.get(String(o['projeto'] ?? ''))
  const question = clean(o['pergunta'], 300)
  return {
    card: { title, description: clean(o['porque'], 600), subtasks, priority: ([0, 1, 2, 3].includes(pr) && o['prioridade'] !== null ? pr : 2) as Priority, ...(epicId ? { epicId } : {}), ...(due ? { due } : {}) },
    say: clean(o['fala'], 600),
    ...(question ? { question, options: (Array.isArray(o['opcoes']) ? o['opcoes'] : []).map((x) => clean(x, 60)).filter(Boolean).slice(0, 4) } : {})
  }
}
