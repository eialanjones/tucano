// A goal fed by a source: the sentence for today, where the number comes from and whether it is still arriving,
// the bars per day, and the causes behind the number. Nothing here asks the person to measure anything.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { L, locale } from '../../../../shared/lang'
import { FEED_STALE_MS, type FeedDay, type FeedItem, type FeedSignal, type Goal, type GoalFeedState } from '../../../../shared/goals'
import type { Task, TaskState } from '../../../../shared/types'
import { openExternal, useStore } from '../../store'
import { ago } from '../ui'
import { fmt } from './epics'

const DAY = 86_400_000
const SHOWN = 5 // causes listed before "see all"

// Re-renders every minute so "updated 3 min ago" and the late warning stay true.
function useMinute(): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(i)
  }, [])
  return now
}

// "dd/mm" from a plain YYYY-MM-DD day: split, never shifted through a Date.
const dayOf = (d: string): string => (locale().startsWith('en') ? `${d.slice(5, 7)}/${d.slice(8, 10)}` : `${d.slice(8, 10)}/${d.slice(5, 7)}`)
// "dd/mm" from a moment.
const dayAt = (at: number | string): string => new Date(at).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' })
const dayTimeAt = (at: number | string): string => `${dayAt(at)} ${new Date(at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}`
const ymd = (at: number): string => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
// The unit for a count: "1 pessoa", "3 pessoas".
const unitFor = (unit: string | undefined, n: number): string => (!unit ? '' : n === 1 && unit.endsWith('s') ? unit.slice(0, -1) : unit)
const times = (n: number): string => (n === 1 ? L('1 vez', '1 time') : L(`${fmt(n)} vezes`, `${fmt(n)} times`))

const Waiting = (): ReactNode => (
  <p className="fd-wait" role="status">
    <i />
    {L('Esperando o primeiro envio da fonte.', 'Waiting for the source to send its first numbers.')}
  </p>
)

const SIGNAL_WORD: Record<FeedSignal['state'], (s: FeedSignal) => string> = {
  ok: () => L('mandando', 'sending'),
  quiet: (s) => (s.last ? L(`quieto desde ${dayAt(s.last)}`, `quiet since ${dayAt(s.last)}`) : L('quieto', 'quiet')),
  silent: (s) => (s.last ? L(`sem sinal desde ${dayAt(s.last)}`, `no signal since ${dayAt(s.last)}`) : L('sem sinal', 'no signal')),
  never: () => L('nunca mandou', 'never sent anything')
}
const SIGNAL_TIP: Record<FeedSignal['state'], () => string> = {
  ok: () => L('Esta parte da fonte está mandando dados como de costume.', 'This part of the source is sending data as usual.'),
  quiet: () => L('Esta parte está mandando pouco. Pode ser só um dia calmo.', 'This part is sending little. It may just be a calm day.'),
  silent: () => L('Esta parte mandava dados e parou. Vale olhar.', 'This part used to send data and stopped. Worth a look.'),
  never: () => L('Esta parte ainda não mandou nada.', 'This part has never sent anything.')
}

// The left card's body.
export function FeedReading({ goal, state }: { goal: Goal; state: GoalFeedState | undefined }): ReactNode {
  const now = useMinute()
  if (!state) return <Waiting />
  const { feed, receivedAt } = state
  const { target, unit } = goal.measure
  const n = feed.today?.value ?? feed.value
  const say = feed.say ? (n === 1 ? feed.say.one : feed.say.many) : unitFor(unit ?? feed.unit, n)
  const late = now - receivedAt > FEED_STALE_MS
  const finished = feed.days.length > 1 ? feed.days.slice(0, -1) : feed.days
  const worst = finished.reduce<FeedDay | undefined>((a, b) => (!a || b.value > a.value ? b : a), undefined)
  const yesterday = feed.day === ymd(now - DAY)
  const aim = target === undefined ? '' : target === 0 ? L('Meta: zero.', 'Target: zero.') : L(`Meta: ${fmt(target)} ${unitFor(unit ?? feed.unit, target)}.`.trim(), `Target: ${fmt(target)} ${unitFor(unit ?? feed.unit, target)}.`.trim())
  // The number with its noun: "4 pessoas", or the bare number when the goal has no unit.
  const withNoun = (v: number): string => [fmt(v), unitFor(unit ?? feed.unit, v)].filter(Boolean).join(' ')
  const second = [
    yesterday ? L(`Ontem foram ${withNoun(feed.value)}.`, `Yesterday it was ${withNoun(feed.value)}.`) : L(`Em ${dayOf(feed.day)} foram ${withNoun(feed.value)}.`, `On ${dayOf(feed.day)} it was ${withNoun(feed.value)}.`),
    worst && finished.length > 1 ? L(`O pior dia das últimas duas semanas teve ${withNoun(worst.value)} (${dayOf(worst.d)}).`, `The worst day of the last two weeks had ${withNoun(worst.value)} (${dayOf(worst.d)}).`) : '',
    aim
  ].filter(Boolean)
  const link = feed.link && /^https?:\/\//.test(feed.link) ? feed.link : undefined
  return (
    <>
      <div className="fd-say">
        <b>{fmt(n)}</b>
        {say ? `${say} ${L('hoje.', 'today.')}` : ''}
        <span>{second.join(' ')}</span>
      </div>
      <div className={`fd-src ${late ? 'late' : ''}`} role={late ? 'status' : undefined}>
        <i className="fd-dot" />
        <span>
          {late ? L(`A fonte não manda dados desde ${dayTimeAt(receivedAt)}. O número pode estar velho.`, `The source has not sent data since ${dayTimeAt(receivedAt)}. The number may be old.`) : L(`Calculado pela fonte, sempre com a mesma regra · atualizado ${ago(Date.parse(feed.at), now)}`, `Computed by the source, always by the same rule · updated ${ago(Date.parse(feed.at), now)}`)}
          {link && <button className="fd-link" onClick={() => openExternal(link)}>{L('Abrir a fonte', 'Open the source')}</button>}
        </span>
      </div>
      {feed.signals && feed.signals.length > 0 && (
        <div className="fd-sig" role="list" aria-label={L('De onde vêm os dados', 'Where the data comes from')}>
          {feed.signals.map((s) => (
            <span key={s.name} role="listitem" className={`fd-pill ${s.state}`} title={SIGNAL_TIP[s.state]()}>
              <i />
              {s.name} · {SIGNAL_WORD[s.state](s)}
            </span>
          ))}
        </div>
      )}
    </>
  )
}

// What one bar says to a screen reader or a hover. The peak label is repeated here because its own span is hidden.
function dayTip(d: FeedDay, unit: string | undefined, peak?: string): string {
  const parts = [`${fmt(d.value)} ${unitFor(unit, d.value)}`.trim()]
  if (d.events !== undefined) parts.push(times(d.events))
  if (d.noise) parts.push(L(`${fmt(d.noise)} fora da conta`, `${fmt(d.noise)} left out`))
  const release = d.marks?.some((m) => m.kind === 'release') ? ` · ${L('versão nova no ar', 'new version live')}` : ''
  return `${dayOf(d.d)}: ${parts.join(', ')}${release}${peak ? ` · ${peak}` : ''}`
}

// The right card: the bars per day, and what was left out of the count.
export function FeedDays({ goal, state }: { goal: Goal; state: GoalFeedState | undefined }): ReactNode {
  const eyebrow = goal.measure.label || L('Por dia', 'Per day')
  if (!state)
    return (
      <section className="ep-card w2" aria-label={eyebrow}>
        <div className="ep-eyebrow">{eyebrow}</div>
        <Waiting />
      </section>
    )
  const { feed } = state
  const days = feed.days
  const unit = goal.measure.unit ?? feed.unit
  const max = Math.max(1, ...days.map((d) => d.value))
  // At most one peak label: the highest day that carries one.
  let peakAt = -1
  days.forEach((d, i) => {
    if (d.marks?.some((m) => m.kind === 'peak') && (peakAt < 0 || d.value > days[peakAt]!.value)) peakAt = i
  })
  const peak = peakAt >= 0 ? days[peakAt]!.marks!.find((m) => m.kind === 'peak')!.label : ''
  // The label hangs from the nearer edge of the card, and its width stops at the bar's own side.
  const right = peakAt >= days.length / 2
  const peakX = (peakAt / days.length) * 100
  const noise = feed.noise ?? []
  const total = noise.reduce((a, b) => a + b.events, 0)
  const every = days.length > 10 ? 2 : 1
  const anyRelease = days.some((d) => d.marks?.some((m) => m.kind === 'release'))
  return (
    <section className="ep-card w2 fd-days" aria-label={eyebrow}>
      <div className="ep-eyebrow">{eyebrow}</div>
      <div className="fd-bars" role="list">
        {peak && <span className="fd-peak" aria-hidden="true" style={right ? { right: `${100 - peakX}%`, maxWidth: `${peakX}%` } : { left: `${peakX}%`, maxWidth: `calc(100% - ${peakX}%)` }}>{peak}</span>}
        {days.map((d, i) => (
          <div key={d.d} role="listitem" className={`fd-bar ${i === days.length - 1 ? 'today' : ''}`} title={dayTip(d, unit, i === peakAt ? peak : undefined)} aria-label={dayTip(d, unit, i === peakAt ? peak : undefined)}>
            <em style={{ bottom: `${Math.max(2, Math.round((d.value / max) * 112)) + 4}px` }}>{fmt(d.value)}</em>
            <div style={{ height: `${Math.max(2, Math.round((d.value / max) * 112))}px` }} />
          </div>
        ))}
      </div>
      <div className="fd-axis" aria-hidden="true">
        {days.map((d, i) => {
          const release = d.marks?.filter((m) => m.kind === 'release') ?? []
          return (
            <span key={d.d}>
              {(days.length - 1 - i) % every === 0 ? dayOf(d.d) : ' '}
              {release.length > 0 && <u title={`${L('Versão nova no ar', 'New version live')}: ${release.map((m) => m.label).join('; ')}`} />}
            </span>
          )
        })}
      </div>
      <div className="fd-leg">
        {anyRelease && <span><u />{L('versão nova no ar', 'new version live')}</span>}
        <span><i />{L('hoje, ainda em andamento', 'today, still going')}</span>
      </div>
      {noise.length > 0 && (
        <div className="fd-noise">
          <b>{L(`Fora da conta nos últimos 7 dias: ${times(total)}`, `Left out of the count in the last 7 days: ${times(total)}`)}</b>
          {noise.map((x) => (
            <span key={x.label}>{fmt(x.events)} · {x.label}</span>
          ))}
        </div>
      )}
    </section>
  )
}

const STATE_WORD: Record<FeedItem['state'], () => string> = {
  returned: () => L('Voltou', 'Came back'),
  new: () => L('Erro novo', 'New error'),
  active: () => L('Acontecendo', 'Happening'),
  observing: () => L('Em observação', 'Watching'),
  proven: () => L('Comprovado', 'Proven')
}
const TASK_WORD: Record<TaskState, () => string> = {
  todo: () => L('A fazer', 'To do'),
  doing: () => L('Fazendo', 'Doing'),
  review: () => L('Em revisão', 'In review'),
  done: () => L('Feita', 'Done')
}

function ItemRow({ item, unit, task, agentName, now, onOpenTask }: { item: FeedItem; unit: string | undefined; task: Task | undefined; agentName: string; now: number; onOpenTask: (taskId: string) => void }): ReactNode {
  const when = item.state === 'returned' ? L(`voltou em ${dayAt(item.since)}`, `came back on ${dayAt(item.since)}`) : item.state === 'new' ? L(`apareceu em ${dayAt(item.since)}`, `showed up on ${dayAt(item.since)}`) : L(`último em ${dayAt(item.last)}`, `last on ${dayAt(item.last)}`)
  const quiet = Math.max(1, Math.floor((now - Date.parse(item.last)) / DAY))
  const days = quiet === 1 ? L('1 dia', '1 day') : L(`${quiet} dias`, `${quiet} days`)
  return (
    <div className="fd-row">
      <span className={`fd-st ${item.state}`}>{STATE_WORD[item.state]()}</span>
      <div className="t">
        <span className="line" title={item.title}>{item.title}</span>
        <small>{[item.group, when].filter(Boolean).join(' · ')}</small>
      </div>
      <div className="n">{fmt(item.value7)}<small>{unitFor(unit, item.value7)}</small></div>
      <div className="e">{item.events7 !== undefined ? times(item.events7) : ''}</div>
      <div className="w">
        {task ? (
          <button className="fd-task" onClick={() => onOpenTask(task.id)} title={task.title}>
            <b>{agentName}</b>
            <span>{TASK_WORD[task.state ?? 'todo']()}</span>
          </button>
        ) : item.state === 'observing' ? L(`sem erro há ${days}`, `no error for ${days}`) : item.state === 'proven' ? L(`sumiu há ${days}`, `gone for ${days}`) : L('sem tarefa ligada', 'no task linked')}
      </div>
    </div>
  )
}

// The causes behind the number, the ones that touched most people first.
export function FeedItems({ goal, state, onOpenTask }: { goal: Goal; state: GoalFeedState | undefined; onOpenTask: (taskId: string) => void }): ReactNode {
  const now = useMinute()
  const tasks = useStore((s) => s.tasks)
  const agents = useStore((s) => s.agents)
  const [all, setAll] = useState(false)
  const byTask = useMemo(() => new Map((tasks ?? []).map((t) => [t.id, t])), [tasks])
  const byAgent = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents])
  if (!state) return null
  const unit = goal.measure.unit ?? state.feed.unit
  const items = state.feed.items ?? []
  const shown = all ? items : items.slice(0, SHOWN)
  return (
    <section className="fd-items" aria-label={L('Causas', 'Causes')}>
      <div className="fd-h">
        {L('Causas', 'Causes')}
        <small>{unit ? L(`em ordem de ${unit} nos últimos 7 dias`, `in order of ${unit} over the last 7 days`) : L('em ordem, nos últimos 7 dias', 'in order, over the last 7 days')}</small>
      </div>
      {items.length === 0 ? (
        <div className="fd-none">{L('Nenhuma causa nas últimas duas semanas.', 'No causes in the last two weeks.')}</div>
      ) : (
        <>
          {shown.map((item) => {
            const taskId = state.tasks[item.ref]
            const task = taskId ? byTask.get(taskId) : undefined
            return <ItemRow key={item.ref} item={item} unit={unit} task={task} agentName={task?.agentId ? (byAgent.get(task.agentId) ?? L('Um agente', 'An agent')) : L('Você', 'You')} now={now} onOpenTask={onOpenTask} />
          })}
          {items.length > SHOWN && (
            <button className="fd-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all ? L('Mostrar menos', 'Show fewer') : L(`Ver as ${items.length} causas`, `See all ${items.length} causes`)} <span aria-hidden="true">{all ? '‹' : '›'}</span>
            </button>
          )}
        </>
      )}
    </section>
  )
}
