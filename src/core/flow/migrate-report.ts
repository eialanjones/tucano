// The migration's report in plain Portuguese, for whoever owns the board to check before the switch.
import { STAGE } from './migrate-board'
import type { CardFact, Report } from './migrate-types'

const STAGES: [string, string][] = [[STAGE.queue, 'Fila'], [STAGE.doing, 'Fazendo'], [STAGE.check, 'Conferência'], [STAGE.publish, 'Publicar'], [STAGE.done, 'Feito']]
const stageName = (id: string): string => STAGES.find(([s]) => s === id)?.[1] ?? id

const GOAL_STATE: Record<string, string> = { active: 'ativa', reached: 'alcançada', archived: 'arquivada' }

const clean = (s: string): string => s.replace(/\s+/g, ' ').replace(/\|/g, '/').trim()
const short = (s: string, n = 90): string => (clean(s).length > n ? `${clean(s).slice(0, n - 1)}…` : clean(s))
const table = (head: string[], rows: (string | number)[][]): string =>
  rows.length ? [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n') : '_Nenhum._'
const list = (lines: string[]): string => (lines.length ? lines.map((l) => `- ${l}`).join('\n') : '_Nada._')

// The owner's board first.
function byOwner<T extends { owner: string }>(items: T[], r: Report): [string, T[]][] {
  const ids = [...new Set(items.map((i) => i.owner))].sort((a, b) => Number(b === r.admin) - Number(a === r.admin) || a.localeCompare(b))
  return ids.map((id) => [r.people[id] ?? id.slice(0, 8), items.filter((i) => i.owner === id)])
}

export function migrationReport(r: Report): string {
  if (r.skipped) return `# Migração já feita\n\nEste banco foi migrado em ${new Date(r.skipped.migratedAt).toLocaleString('pt-BR')}. Nada foi mudado agora.\n`
  const open = r.cards.filter((c) => c.open > 0)
  const shared = open.filter((c) => c.agents.length > 1)
  const waiting = open.filter((c) => c.waiting)
  const mine = open.filter((c) => c.you)
  const urgent = open.filter((c) => c.urgent)
  // At a check or a publish a card with no lead is how it works: whoever works there takes it.
  const noLead = open.filter((c) => !c.lead && (c.stage === STAGE.queue || c.stage === STAGE.doing))
  const inStage = (cards: CardFact[], id: string): number => cards.filter((c) => c.stage === id && !c.archived).length

  const out: string[] = ['# Relatório da troca de quadro', '']
  out.push(
    `**${r.confere ? 'CONFERE' : 'NÃO CONFERE (nada foi gravado)'}**: ${r.confere ? 'tudo o que existia antes está no quadro novo.' : 'veja os problemas abaixo.'}`,
    '',
    `- ${r.cards.length} cartões (${open.length} abertos), ${r.counts.find((c) => c.label.startsWith('Projetos'))?.new ?? 0} projetos.`,
    `- Na tela: ${STAGES.map(([id, name]) => `${name} ${inStage(r.cards, id)}`).join(', ')}; ${r.cards.filter((c) => c.archived).length} arquivados.`,
    `- ${waiting.length} parados esperando algo, ${mine.length} com uma pessoa, ${urgent.length} urgentes.`,
    `- ${shared.length} cartões abertos tinham mais de um agente e agora têm um responsável.`,
    `- ${r.redistributed.length} cartões de agentes arquivados ou sem acesso precisaram de outro responsável.`,
    `- ${r.goals.filter((g) => g.state === 'active').length} metas ativas deixam de aparecer.`,
    ''
  )
  if (r.problems.length) out.push('## Problemas', '', list(r.problems), '')

  out.push('## O que olhar', '')
  const look: [string, CardFact[]][] = [
    ['Com uma pessoa (precisa de resposta)', mine],
    ['Sem responsável', noLead],
    ['Urgentes', urgent],
    ['Sugestões esperando um sim', open.filter((c) => c.suggestion)],
    ['Grandes (10 passos abertos ou mais) com vários agentes antes', shared.filter((c) => c.open >= 10)]
  ]
  for (const [title, cards] of look) {
    if (!cards.length) continue
    out.push(`### ${title} (${cards.length})`, '')
    for (const [owner, group] of byOwner(cards, r)) out.push(`**Quadro de ${owner}**`, '', list(group.map((c) => `${short(c.title)} — ${stageName(c.stage)}, ${c.lead ?? 'sem responsável'}${c.you ? ` — ${short(c.you, 160)}` : ''}`)), '')
  }

  const share = (all: typeof r.publisherHeavy): string => list(all.map((c) => `${short(c.title)} — ${c.n} de ${c.of}, com ${c.lead ?? 'ninguém'} (quadro de ${r.people[c.owner] ?? c.owner.slice(0, 8)})`))
  const mixed = r.publisherHeavy.filter((c) => c.n < c.of)
  const only = r.publisherHeavy.filter((c) => c.n === c.of)
  out.push(`### Cartões em que quem publica tem mais da metade das tarefas abertas (${r.publisherHeavy.length})`, '')
  out.push(`**Junto com outros agentes (${mixed.length})**`, '', share(mixed), '', `**Só dele (${only.length})**`, '', share(only), '')

  out.push('## Antes e depois', '', table(['O quê', 'Antes', 'Depois'], r.counts.map((c) => [c.label, c.old, c.new])), '')
  out.push('Criados pela troca (não existiam antes):', '', list(r.extra.map((e) => `${e.label}: ${e.n}`)), '')

  out.push('## Cartões por etapa', '')
  for (const [owner, cards] of byOwner(r.cards, r)) {
    out.push(`**Quadro de ${owner}**`, '', table(['Etapa', 'Na tela', 'Arquivados'], STAGES.map(([id, name]) => [name, inStage(cards, id), cards.filter((c) => c.stage === id && c.archived).length])), '')
  }

  out.push('## Cartões abertos por responsável', '')
  for (const [owner, cards] of byOwner(open, r)) {
    const leads = [...new Set(cards.map((c) => c.lead ?? 'sem responsável'))]
    const rows = leads.map((lead) => {
      const his = cards.filter((c) => (c.lead ?? 'sem responsável') === lead)
      return [lead, his.length, his.reduce((n, c) => n + c.open, 0), his.filter((c) => c.stage === STAGE.doing).length, his.filter((c) => c.waiting).length] as (string | number)[]
    })
    out.push(`**Quadro de ${owner}**`, '', table(['Responsável', 'Cartões', 'Passos abertos', 'Fazendo', 'Parados'], rows.sort((a, b) => Number(b[1]) - Number(a[1]))), '')
  }

  out.push('## Cartões que tinham mais de um agente', '')
  for (const [owner, cards] of byOwner(shared, r)) {
    out.push(`**Quadro de ${owner}** (${cards.length})`, '', table(['Cartão', 'Antes (tarefas abertas)', 'Responsável agora', 'Etapa'], cards.map((c) => [short(c.title, 70), c.agents.map((a) => `${a.name} ${a.n}`).join(', '), c.lead ?? '—', stageName(c.stage)])), '')
  }

  out.push('## Quem trabalha em cada etapa', '', table(['Etapa', 'Quem', 'De onde veio'], r.stages.map((s) => [s.name, s.people.join(', ') || 'qualquer agente com acesso', s.from])), '')

  if (r.out.length) {
    const done = r.out.filter((name) => !r.leftWork.some((x) => x.from === name))
    out.push(`## Sem acesso ao quadro: ${r.out.join(', ')}`, '', `Trabalho aberto que era deles e com quem ficou (${r.leftWork.length}).${done.length ? ` Sem nada aberto: ${done.join(', ')}.` : ''}`, '')
    out.push(table(['Agente', 'Cartão', 'Passo', 'Agora com'], r.leftWork.map((x) => [x.from, short(x.card, 60), short(x.step, 70), x.to ?? 'ninguém: escolha um responsável'])), '')
  }

  out.push('## Trabalho de agentes arquivados ou sem acesso', '')
  const moves = new Map<string, number>()
  for (const m of r.redistributed) {
    const move = `${m.from} → ${m.to ?? 'ninguém (sem colega da mesma função)'}`
    moves.set(move, (moves.get(move) ?? 0) + 1)
  }
  out.push(table(['De → para', 'Cartões'], [...moves].map(([k, n]) => [k, n])), '')
  for (const [owner, group] of byOwner(r.redistributed, r)) out.push(`**Quadro de ${owner}**`, '', list(group.map((m) => `${short(m.title)} (${m.from} → ${m.to ?? 'ninguém'})`)), '')

  out.push('## Conferir e publicar', '', `Conferem o trabalho dos outros: ${r.reviewers.join(', ') || 'ninguém'}. Publica: ${r.publisher ?? 'ninguém'}. Trabalham na etapa Conferência: ${r.checkers.join(', ') || 'qualquer um'}.`, '')
  out.push(`### Passos que passaram para uma etapa (${r.staged.length}, ${r.staged.filter((s) => s.doing).length} estavam em andamento)`, '')
  out.push(table(['Agente', 'Etapa', 'Cartão', 'Passo'], r.staged.map((s) => [s.agent, stageName(s.stage), short(s.card, 60), short(s.step, 70)])), '')
  out.push(`### Passos que continuam com eles porque outro passo depende (${r.kept.length})`, '', table(['Agente', 'Cartão', 'Passo'], r.kept.map((s) => [s.agent, short(s.card, 60), short(s.step, 70)])), '')
  if (r.pulledBack.length) out.push('### Cartões que voltaram uma etapa para esse passo não ser pulado', '', list(r.pulledBack.map((p) => `${short(p.card)} — ${stageName(p.stage)}`)), '')

  out.push('## Dependências', '', `Dentro do mesmo cartão viraram a ordem dos passos: ${r.links.inside}. Ligadas a algo que já terminou ou sumiu (ignoradas): ${r.links.gone}. Anotadas num passo que já espera uma pessoa: ${r.links.appended}.`, '')
  out.push(`### Cartão inteiro espera outro (${r.links.after.length})`, '', table(['Cartão', 'Espera'], r.links.after.map((l) => [short(l.card, 70), short(l.on, 70)])), '')
  out.push(`### Só um passo espera outro cartão (${r.links.waits.length})`, '', table(['Cartão', 'Passo', 'Espera'], r.links.waits.map((l) => [short(l.card, 50), short(l.step, 60), short(l.on, 50)])), '')
  out.push(`### Ficaram de fora porque formavam um círculo (${r.links.left.length})`, '', table(['Cartão', 'Esperaria'], r.links.left.map((l) => [short(l.card, 70), short(l.on, 70)])), '')

  out.push('## Metas que deixam de existir', '', `${r.goals.length} no total.`, '', table(['Meta', 'Situação'], r.goals.map((g) => [short(g.title), GOAL_STATE[g.state] ?? g.state])), '')
  out.push('## Quem entra no quadro', '', list(r.access.map((a) => `${a.name}: ${a.role === 'admin' ? 'administra' : 'participa'}`)), '', `${[r.admins.length ? `Agentes que administram: ${r.admins.join(', ')}.` : '', r.out.length ? `Agentes sem acesso: ${r.out.join(', ')}.` : ''].filter(Boolean).join(' ')} ${r.admins.length || r.out.length ? 'Os outros agentes do time participam.' : 'Os agentes do time participam todos.'}`.trim(), '')

  out.push('## O que não coube ou mudou de sentido', '')
  const kinds = [...new Set(r.odd.map((o) => o.kind))]
  if (!kinds.length) out.push('_Nada._')
  for (const kind of kinds) {
    const items = r.odd.filter((o) => o.kind === kind)
    out.push(`### ${kind} (${items.length})`, '', list(items.map((o) => `${short(o.card, 70)}${o.detail ? ` — ${short(o.detail, 70)}` : ''}`)), '')
  }
  return `${out.join('\n')}\n`
}
