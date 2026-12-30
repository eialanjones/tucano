// Who does what on the new board: the agents named for the switch, or else what the old settings say. Everything named is
// checked here, before anything is written.
import { STAGE } from './migrate-board'
import { roleKey, type Team } from './migrate-plan'
import type { OldAgent, OldBoard } from './migrate-read'
import type { MigrateOptions, Report } from './migrate-types'

export interface Chosen {
  old: OldBoard // with the agents that have no access marked
  team: Team
  checkers: string[]
  admins: string[]
  out: string[]
  from: Record<string, string> // by stage: where its people came from, in words
}

// With an @ it is a handle only.
function finder(old: OldBoard): (said: string, option: string) => string {
  return (said, option) => {
    const at = said.trim().startsWith('@')
    const key = roleKey(said.replace(/^\s*@/, ''))
    const hits = key ? old.agents.filter((a) => a.active && ((!at && (a.id === said || roleKey(a.name) === key)) || (!!a.handle && roleKey(a.handle) === key))) : []
    if (hits.length === 1) return hits[0]!.id
    throw new Error(hits.length ? `${option}: mais de um agente do time atende por "${said}". Use o @ dele.` : `${option}: não há agente do time chamado "${said}".`)
  }
}

export function chooseTeam(was: OldBoard, opts: MigrateOptions, report: Report): Chosen {
  const find = finder(was)
  const all = (said: string[] | undefined, option: string): string[] => [...new Set((said ?? []).map((x) => find(x, option)))]
  const asked = all(opts.reviewers, '--reviewers')
  const publisherAsked = opts.publisher !== undefined ? find(opts.publisher, '--publisher') : undefined
  const admins = all(opts.admins, '--admins')
  const out = all(opts.noAccess, '--no-access')
  const nameOf = (id: string): string => was.agents.find((a) => a.id === id)?.name ?? id
  const names = (ids: string[]): string => ids.map(nameOf).join(', ')
  for (const [option, ids] of [['--admins', admins], ['--reviewers', asked], ['--publisher', publisherAsked ? [publisherAsked] : []]] as const) {
    const both = ids.filter((id) => out.includes(id))
    if (both.length) throw new Error(`${names(both)}: em ${option} e em --no-access ao mesmo tempo.`)
  }

  const old: OldBoard = { ...was, agents: was.agents.map((a): OldAgent => (out.includes(a.id) ? { ...a, active: false, out: true } : a)) }
  const agents = new Map(old.agents.map((a) => [a.id, a]))
  const s = old.settings
  // Whoever left the team, or is left out of the board, is on no list.
  const here = (ids: (string | null | undefined)[]): string[] => [...new Set(ids)].filter((id): id is string => !!id && !!agents.get(id)?.active)
  const savedAll = (s.boardCheckers ?? []).map((c) => c.id)
  const saved = here(savedAll)
  const inSettings = here([s.rhythmReviewer, s.rhythmSiteReviewer])
  const reviewers = asked.length ? asked : inSettings
  const checkers = asked.length ? asked : saved.length ? saved : inSettings
  const publisher = publisherAsked ?? old.agents.find((a) => a.active && /release/i.test(a.role))?.id

  const without = out.filter((id) => savedAll.includes(id) || id === s.rhythmReviewer || id === s.rhythmSiteReviewer)
  const less = without.length ? `; sem ${names(without)}, que não tem acesso` : ''
  const other = saved.length && (saved.length !== asked.length || saved.some((id) => !asked.includes(id)))
  const from = {
    [STAGE.queue]: 'padrão do quadro novo',
    [STAGE.doing]: 'padrão do quadro novo',
    [STAGE.check]: asked.length
      ? `escolha feita na troca (--reviewers)${other ? `; a lista do quadro antigo dizia ${names(saved)}` : ''}`
      : saved.length ? `lista de quem confere, salva no quadro antigo${less}` : checkers.length ? `os revisores salvos nos ajustes antigos${less}` : `ninguém foi escolhido${less}`,
    [STAGE.publish]: publisherAsked ? 'escolha feita na troca (--publisher)' : publisher ? 'pela função dele no time (release)' : 'ninguém foi escolhido'
  }

  report.reviewers = reviewers.map(nameOf)
  report.checkers = checkers.map(nameOf)
  report.admins = admins.map(nameOf)
  report.out = out.map(nameOf)
  if (publisher) report.publisher = nameOf(publisher)
  else report.problems.push('Ninguém para publicar: a etapa Publicar ficou sem responsável.')
  const team: Team = { agents, reviewers: new Set(reviewers), publisherLeads: opts.publisherLeads ?? 'never', ...(publisher ? { publisher } : {}) }
  return { old, team, checkers, admins, out, from }
}

// The options as they were given, for the way back to say: a later migration needs them again.
export function optionsSaid(o: MigrateOptions): string {
  const list = (option: string, v: string[] | undefined): string => (v?.length ? `${option} "${v.join(',')}"` : '')
  return [
    list('--reviewers', o.reviewers), list('--publisher', o.publisher ? [o.publisher] : []), list('--admins', o.admins), list('--no-access', o.noAccess),
    o.publisherLeads ? `--publisher-leads ${o.publisherLeads}` : '', o.admin ? `--admin ${o.admin}` : '', o.setup ? '--setup (o mesmo arquivo)' : ''
  ].filter(Boolean).join(' ')
}
