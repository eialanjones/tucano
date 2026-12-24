// A new card from what the person wrote, in their own words: a cheap model puts it as a title, a why and subtasks with
// who does each, from the team there is. Nothing is saved: the screen shows it to be checked (cards/NewCard.tsx).
import { L } from '../shared/lang'
import { MAX_CARD_TASKS, MAX_CARD_TEXT, MAX_CARD_TITLE, type CardDraft, type Priority } from '../shared/cards'
import { MAX_TASK_TITLE } from '../shared/types'
import type { Epic } from '../shared/goals'
import type { Agent, Person } from '../shared/types'

export interface DraftTeam {
  me: Person
  agents: Pick<Agent, 'id' | 'name' | 'handle' | 'role'>[]
  people: Pick<Person, 'id' | 'name' | 'about'>[]
  epics: Pick<Epic, 'id' | 'title'>[]
  today: string // YYYY-MM-DD, where the person is
}

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

export async function draftCard(ask: (system: string, prompt: string) => Promise<string>, text: string, team: DraftTeam): Promise<CardDraft> {
  // Short codes instead of ids: a model copies them right, and what isn't on the list is dropped.
  const who = new Map<string, { agentId: string } | { personId: string }>()
  const agents = team.agents.map((a, i) => (who.set(`A${i + 1}`, { agentId: a.id }), `A${i + 1} = ${a.name}${a.role ? ` (${clean(a.role, 120)})` : ''}, agente`))
  const people = team.people.map((p, i) => (who.set(`P${i + 1}`, { personId: p.id }), `P${i + 1} = ${p.name}${p.id === team.me.id ? `, ${L('core.cardDraft.whoWrote')}` : ''}, pessoa`))
  const epics = new Map(team.epics.map((e, i) => [`J${i + 1}`, e.id]))
  const said = text.slice(0, MAX_CARD_TEXT).replace(/[<>]{3,}/g, ' ')
  const out = await ask(L('core.cardDraft.system'), L('core.cardDraft.prompt', { said, team: [...agents, ...people].join('\n'), projects: team.epics.map((e, i) => `J${i + 1} = ${clean(e.title, 120)}`).join('\n') || '-', today: team.today, open: '{', close: '}' }))
  const o = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)) as Record<string, unknown>
  const title = clean(o['titulo'], MAX_CARD_TITLE)
  if (!title) throw new Error('no title')
  const subtasks = (Array.isArray(o['subtarefas']) ? (o['subtarefas'] as Record<string, unknown>[]) : []).slice(0, MAX_CARD_TASKS).flatMap((s) => {
    const t = clean(s?.['titulo'], MAX_TASK_TITLE)
    return t ? [{ title: t, ...(who.get(String(s['quem'] ?? '')) ?? {}) }] : []
  })
  const due = /^\d{4}-\d{2}-\d{2}$/.test(String(o['prazo'] ?? '')) && String(o['prazo']) >= team.today ? String(o['prazo']) : undefined
  const p = Number(o['prioridade'])
  const epicId = epics.get(String(o['projeto'] ?? ''))
  return { title, description: clean(o['porque'], 600), subtasks, priority: ([0, 1, 2, 3].includes(p) && o['prioridade'] !== null ? p : 2) as Priority, ...(epicId ? { epicId } : {}), ...(due ? { due } : {}) }
}
