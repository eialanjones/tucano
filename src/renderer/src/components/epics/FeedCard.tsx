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
const times = (n: number): string => (n === 1 ? L('ui.epics.feedCard.n1Time') : L('ui.epics.feedCard.fmtTimes', { fmt: fmt(n) }))

const Waiting = (): ReactNode => (
  <p className="fd-wait" role="status">
    <i />
    {L('ui.epics.feedCard.waitingForTheSourceToSend')}
  </p>
)

const SIGNAL_WORD: Record<FeedSignal['state'], (s: FeedSignal) => string> = {
  ok: () => L('ui.epics.feedCard.sending'),
  quiet: (s) => (s.last ? L('ui.epics.feedCard.quietSinceDayat', { dayAt: dayAt(s.last) }) : L('ui.epics.feedCard.quiet')),
  silent: (s) => (s.last ? L('ui.epics.feedCard.noSignalSinceDayat', { dayAt: dayAt(s.last) }) : L('ui.epics.feedCard.noSignal')),
  never: () => L('ui.epics.feedCard.neverSentAnything')
}
const SIGNAL_TIP: Record<FeedSignal['state'], () => string> = {
  ok: () => L('ui.epics.feedCard.thisPartOfTheSourceIsSending'),
  quiet: () => L('ui.epics.feedCard.thisPartIsSendingLittleIt'),
  silent: () => L('ui.epics.feedCard.thisPartUsedToSendDataAnd'),
  never: () => L('ui.epics.feedCard.thisPartHasNeverSentAnything')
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
  const aim = target === undefined ? '' : target === 0 ? L('ui.epics.feedCard.targetZero') : L(`Meta: ${fmt(target)} ${unitFor(unit ?? feed.unit, target)}.`.trim(), `Target: ${fmt(target)} ${unitFor(unit ?? feed.unit, target)}.`.trim())
  // The number with its noun: "4 pessoas", or the bare number when the goal has no unit.
  const withNoun = (v: number): string => [fmt(v), unitFor(unit ?? feed.unit, v)].filter(Boolean).join(' ')
  const second = [
    yesterday ? L('ui.epics.feedCard.yesterdayItWasWithnoun', { withNoun: withNoun(feed.value) }) : L('ui.epics.feedCard.onDayofItWasWithnoun', { dayOf: dayOf(feed.day), withNoun: withNoun(feed.value) }),
    worst && finished.length > 1 ? L('ui.epics.feedCard.worstDayOfTheLastTwoWeeks', { withNoun: withNoun(worst.value), dayOf: dayOf(worst.d) }) : '',
    aim
  ].filter(Boolean)
  const link = feed.link && /^https?:\/\//.test(feed.link) ? feed.link : undefined
  return (
    <>
      <div className="fd-say">
        <b>{fmt(n)}</b>
        {say ? `${say} ${L('ui.epics.feedCard.today')}` : ''}
        <span>{second.join(' ')}</span>
      </div>
      <div className={`fd-src ${late ? 'late' : ''}`} role={late ? 'status' : undefined}>
        <i className="fd-dot" />
        <span>
          {late ? L('ui.epics.feedCard.sourceHasNotSentDataSince', { dayTimeAt: dayTimeAt(receivedAt) }) : L('ui.epics.feedCard.computedByTheSourceAlways', { ago: ago(Date.parse(feed.at), now) })}
          {link && <button className="fd-link" onClick={() => openExternal(link)}>{L('ui.epics.feedCard.openTheSource')}</button>}
        </span>
      </div>
      {feed.signals && feed.signals.length > 0 && (
        <div className="fd-sig" role="list" aria-label={L('ui.epics.feedCard.whereTheDataComesFrom')}>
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
  if (d.noise) parts.push(L('ui.epics.feedCard.fmtLeftOut', { fmt: fmt(d.noise) }))
  const release = d.marks?.some((m) => m.kind === 'release') ? ` · ${L('ui.epics.feedCard.newVersionLive')}` : ''
  return `${dayOf(d.d)}: ${parts.join(', ')}${release}${peak ? ` · ${peak}` : ''}`
}

// The right card: the bars per day, and what was left out of the count.
export function FeedDays({ goal, state }: { goal: Goal; state: GoalFeedState | undefined }): ReactNode {
  const eyebrow = goal.measure.label || L('ui.epics.feedCard.perDay')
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
              {release.length > 0 && <u title={`${L('ui.epics.feedCard.newVersionLive2')}: ${release.map((m) => m.label).join('; ')}`} />}
            </span>
          )
        })}
      </div>
      <div className="fd-leg">
        {anyRelease && <span><u />{L('ui.epics.feedCard.newVersionLive')}</span>}
        <span><i />{L('ui.epics.feedCard.todayStillGoing')}</span>
      </div>
      {noise.length > 0 && (
        <div className="fd-noise">
          <b>{L('ui.epics.feedCard.leftOutOfTheCountInTheLast', { times: times(total) })}</b>
          {noise.map((x) => (
            <span key={x.label}>{fmt(x.events)} · {x.label}</span>
          ))}
        </div>
      )}
    </section>
  )
}

const STATE_WORD: Record<FeedItem['state'], () => string> = {
  returned: () => L('ui.epics.feedCard.cameBack'),
  new: () => L('ui.epics.feedCard.newError'),
  active: () => L('ui.epics.feedCard.happening'),
  observing: () => L('ui.epics.feedCard.watching'),
  proven: () => L('ui.epics.feedCard.proven')
}
const TASK_WORD: Record<TaskState, () => string> = {
  todo: () => L('ui.epics.feedCard.toDo'),
  doing: () => L('ui.epics.feedCard.doing'),
  review: () => L('ui.epics.feedCard.inReview'),
  done: () => L('ui.epics.feedCard.done')
}

function ItemRow({ item, unit, task, agentName, now, onOpenTask }: { item: FeedItem; unit: string | undefined; task: Task | undefined; agentName: string; now: number; onOpenTask: (taskId: string) => void }): ReactNode {
  const when = item.state === 'returned' ? L('ui.epics.feedCard.cameBackOnDayat', { dayAt: dayAt(item.since) }) : item.state === 'new' ? L('ui.epics.feedCard.showedUpOnDayat', { dayAt: dayAt(item.since) }) : L('ui.epics.feedCard.lastOnDayat', { dayAt: dayAt(item.last) })
  const quiet = Math.max(1, Math.floor((now - Date.parse(item.last)) / DAY))
  const days = quiet === 1 ? L('ui.epics.feedCard.n1Day') : L('ui.epics.feedCard.quietDays', { quiet })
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
        ) : item.state === 'observing' ? L('ui.epics.feedCard.noErrorForDays', { days }) : item.state === 'proven' ? L('ui.epics.feedCard.goneForDays', { days }) : L('ui.epics.feedCard.noTaskLinked')}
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
    <section className="fd-items" aria-label={L('ui.epics.feedCard.causes')}>
      <div className="fd-h">
        {L('ui.epics.feedCard.causes')}
        <small>{unit ? L('ui.epics.feedCard.inOrderOfUnitOverTheLast', { unit }) : L('ui.epics.feedCard.inOrderOverTheLast7Days')}</small>
      </div>
      {items.length === 0 ? (
        <div className="fd-none">{L('ui.epics.feedCard.noCausesInTheLastTwoWeeks')}</div>
      ) : (
        <>
          {shown.map((item) => {
            const taskId = state.tasks[item.ref]
            const task = taskId ? byTask.get(taskId) : undefined
            return <ItemRow key={item.ref} item={item} unit={unit} task={task} agentName={task?.agentId ? (byAgent.get(task.agentId) ?? L('ui.epics.feedCard.agent')) : L('ui.epics.feedCard.you')} now={now} onOpenTask={onOpenTask} />
          })}
          {items.length > SHOWN && (
            <button className="fd-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all ? L('ui.epics.feedCard.showFewer') : L('ui.epics.feedCard.seeAllItemscountCauses', { itemsCount: items.length })} <span aria-hidden="true">{all ? '‹' : '›'}</span>
            </button>
          )}
        </>
      )}
    </section>
  )
}
