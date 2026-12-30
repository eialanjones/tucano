// O que foi feito: the team's work in two tabs. "O que foi feito" is the history (a line on how the
// week went, five weeks of bars by who did it, then day by day). "Rotinas" is the routines' week by
// who does them (RoutineTracks): a row per colleague, a strip per day, failures in red.
// With a team: the history is filtered by who asked and by area, and says under each line who asked for
// it; the routines are listed by whose they are; and whoever looks after the Tucano gets a third tab,
// "Quem fez o quê" (the team's log).
import { useMemo, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { isTeam } from '../../../../shared/types'
import { amAdmin, channelTitle, navigate, personName, teamMode, useStore } from '../../store'
import { agentHex, Icon } from '../ui'
import { useDone, useNeeds, useNow } from './hooks'
import { DoneRow, Face, startWithTuca } from './Home'
import { waitingCount, clock, DAY, dayStart, dayTitle, mostActive, routineRuns, type Done as DoneItem } from './leve-data'
import { PageHead, Tabs } from './Leve'
import { RoutineTracks } from './RoutineTracks'
import { ActivityLog } from './team/ActivityLog'
import { ActivityRoutines } from './team/ActivityRoutines'
import { Waiting } from '../Later'
import { areasOf, askedLine, askersOf, filterDone, type AskedLine, type Asker, type DoneFilter } from './team/shared-data'

export function Done({ tab: route, agent }: { tab: 'feito' | 'rotinas'; agent?: string }): ReactNode {
  const team = useStore(teamMode)
  const admin = useStore(amAdmin)
  // The third tab has no address of its own: it is open while this page is.
  const [log, setLog] = useState(false)
  const tab = team && admin && log ? 'quem' : route
  const lead = !team
    ? L('ui.leve.done.teamsWorkWhatItDidAndWhat')
    : admin
      ? L('ui.leve.done.teamsWorkInTheCompanyWhat')
      : L('ui.leve.done.teamsWorkInTheCompanyWhat2')
  return (
    <div className={`lv-page ${tab === 'rotinas' ? 'lv-wide lv-routines' : ''}`}>
      <PageHead
        title={L('ui.leve.done.whatWasDone')}
        lead={lead}
        right={
          tab === 'rotinas' ? (
            <button className="lv-btn lv-btn--go" onClick={() => void startWithTuca(L('ui.leve.done.iWantANewRoutine'))}>
              <Icon name="plus" size={14} /> {L('ui.leve.done.newRoutine')}
            </button>
          ) : undefined
        }
      />
      <Tabs<'feito' | 'rotinas' | 'quem'>
        tabs={[
          { id: 'feito', label: L('ui.leve.done.whatWasDone') },
          { id: 'rotinas', label: L('ui.leve.done.routines') },
          ...(team && admin ? [{ id: 'quem' as const, label: L('ui.leve.done.whoDidWhat') }] : [])
        ]}
        on={tab}
        pick={(t) => {
          setLog(t === 'quem')
          if (t !== 'quem') navigate({ kind: 'feito', tab: t })
        }}
      />
      {tab === 'quem' ? (
        <ActivityLog />
      ) : tab === 'feito' ? (
        <History key={agent ?? ''} agent={agent} />
      ) : (
        <>
          <RoutineTracks />
          {team && <ActivityRoutines />}
        </>
      )}
    </div>
  )
}

// ---------- the history ----------

// How many rows of a day the history shows before "Ver as outras".
const DAY_ROWS = 15
const NO_ASKERS: [string, Asker][] = []

function History({ agent }: { agent?: string }): ReactNode {
  const colleagues = useStore((s) => s.agents.filter(isTeam))
  const tuca = useStore((s) => s.agents.find((a) => a.kind === 'tuca'))
  const { done, loading, status, retry } = useDone(35)
  // The Tuca gets a chip once something here is his own work.
  const agents = tuca && done.some((d) => d.agentId === tuca.id) ? [...colleagues, tuca] : colleagues
  const needs = waitingCount(useNeeds())
  const now = useNow()
  const [who, setWho] = useState<string | null>(agent ?? null)
  // With a team: whose request it was and which area did it, instead of one chip per colleague.
  const team = useStore(teamMode)
  const you = useStore((s) => s.you)
  const me = useStore((s) => s.me)
  const people = useStore((s) => s.people)
  const former = useStore((s) => s.former)
  const asking = useStore((s) => (teamMode(s) ? askersOf(s.messages) : NO_ASKERS))
  const routines = useStore((s) => s.routines)
  const conversations = useStore((s) => s.conversations)
  const [filter, setFilter] = useState<DoneFilter>(agent ? `colega:${agent}` : 'todos')
  const askers = useMemo(() => new Map(asking), [asking])
  const areas = useMemo(() => (team ? areasOf(agents) : []), [team, agents])
  const asked = (id: string): AskedLine | undefined =>
    askedLine(askers.get(id), {
      you,
      name: (p) => personName({ you, me, people, former }, p),
      routines,
      group: (c) => {
        const conv = conversations.find((x) => x.id === c)
        return conv ? channelTitle(conv) : undefined
      }
    })
  const weekStart = dayStart(now) - ((new Date(now).getDay() + 6) % 7) * DAY
  const week = done.filter((d) => d.at >= weekStart)
  const ok = week.filter((d) => !d.failed).length
  const bad = week.filter((d) => d.failed).length
  const weeks = Array.from({ length: 5 }, (_, i) => weekStart - (4 - i) * 7 * DAY)
  const max = Math.max(1, ...weeks.map((w) => done.filter((d) => !d.failed && d.at >= w && d.at < w + 7 * DAY).length))
  // A big team: the six who did the most in these weeks, and the others together in gray (as Início's week).
  const lanes = mostActive(agents, (a) => done.filter((d) => !d.failed && d.agentId === a.id && d.at >= weeks[0]!).length, agents.length <= 7 ? 7 : 6)
  const shown = team ? filterDone(done, filter, { you, askers, areas }) : who ? done.filter((d) => d.agentId === who) : done
  const days = useMemo(() => {
    const by = new Map<number, DoneItem[]>()
    for (const d of shown) by.set(dayStart(d.at), [...(by.get(dayStart(d.at)) ?? []), d])
    return [...by.entries()].sort((a, b) => b[0] - a[0])
  }, [done, team, filter, who, askers, areas])
  // Five weeks of a busy team are thousands of rows: a week of days at a time, the next on a click.
  const [shownDays, setShownDays] = useState(7)
  // and a busy day its first rows (and whatever failed), the rest on a click.
  const [openDays, setOpenDays] = useState<number[]>([])
  const line = ok === 0 ? L('ui.leve.done.weekIsStartingNothingFinished') : bad === 0 ? L('ui.leve.done.goodWeek') : L('ui.leve.done.weekWithAFewStumbles')
  return (
    <>
      <Waiting status={status} text={L('ui.leve.done.readingTheHistory')} retry={retry} className="lv-calm" />
      {/* Weeks still being read would count short: nothing is totaled until they're here. */}
      {!status && (
        <section className="lv-summary">
          <div className="grow">
            <p className="lv-summary__line">
              {line}{' '}
              {ok > 0 && (
                <>
                  <span className="lv-good">{L('ui.leve.done.okThingsDone', { ok })}</span>
                  {bad === 0 ? L('ui.leve.done.nothingWentWrong') : L('ui.leve.done.badDidNotFinish', { bad })}
                </>
              )}
            </p>
            <p className="lv-muted">{needs ? L('ui.leve.done.needscountWaitingForYouOn', { needsCount: needs }) : L('ui.leve.done.weekIsStillGoing')}</p>
          </div>
          <div className="lv-weeks" role="img" aria-label={L('ui.leve.done.thingsDoneInTheLast5Weeks')}>
            {weeks.map((w, i) => {
              const inWeek = done.filter((d) => !d.failed && d.at >= w && d.at < w + 7 * DAY)
              return (
                <span key={w} className="lv-weeks__col">
                  <span className="lv-weeks__stack" style={{ height: 64 }}>
                    {lanes.top.map((a) => {
                      const n = inWeek.filter((d) => d.agentId === a.id).length
                      return n ? <span key={a.id} style={{ height: `${(n / max) * 100}%`, background: agentHex(a) }} /> : null
                    })}
                    {(() => {
                      const rest = new Set(lanes.rest.map((a) => a.id))
                      const n = inWeek.filter((d) => rest.has(d.agentId)).length
                      return n ? <span key="others" style={{ height: `${(n / max) * 100}%`, background: 'var(--lv-ink-4)' }} /> : null
                    })()}
                  </span>
                  <span className={`lv-weeks__label ${i === 4 ? 'is-now' : ''}`}>{i === 4 ? L('ui.leve.done.this') : `${new Date(w).getDate()}/${new Date(w).getMonth() + 1}`}</span>
                </span>
              )
            })}
          </div>
        </section>
      )}
      {team ? (
        <div className="lv-chips" role="group" aria-label={L('ui.leve.done.show')}>
          {(
            [
              { id: 'todos', label: L('ui.leve.done.everything') },
              { id: 'meus', label: L('ui.leve.done.myRequests') },
              ...areas.map((a) => ({ id: `area:${a.id}`, label: a.name })),
              // Arriving from a colleague's page, the history is theirs until another pill is picked.
              ...agents.filter((a) => filter === `colega:${a.id}`).map((a) => ({ id: `colega:${a.id}`, label: a.name }))
            ] as { id: DoneFilter; label: string }[]
          ).map((f) => (
            <button key={f.id} className={`lv-chip ${filter === f.id ? 'is-on' : ''}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
      ) : (
        <div className="lv-chips" role="group" aria-label={L('ui.leve.done.whoDidIt')}>
          <button className={`lv-chip ${who === null ? 'is-on' : ''}`} aria-pressed={who === null} onClick={() => setWho(null)}>
            {L('ui.leve.done.everyone')}
          </button>
          {agents.map((a) => (
            <button key={a.id} className={`lv-chip ${who === a.id ? 'is-on' : ''}`} aria-pressed={who === a.id} onClick={() => setWho(a.id)}>
              <span className="lv-chip__dot" style={{ background: agentHex(a) }} /> {a.name}
            </button>
          ))}
        </div>
      )}
      {days.length === 0 ? (
        <p className="lv-calm">
          {loading ? L('ui.leve.done.readingTheHistory') : team && filter !== 'todos' && done.length > 0 ? L('ui.leve.done.nothingHereInTheLastFewWeeks') : L('ui.leve.done.nothingDoneInTheLastFewWeeks')}
        </p>
      ) : (
        days.slice(0, shownDays).map(([day, items]) => {
          const open = openDays.includes(day)
          const rows = open ? items : items.filter((d, i) => i < DAY_ROWS || d.failed)
          return (
            <section key={day} className="lv-sec lv-day">
              <h2 className="lv-h3">{dayTitle(day, now)}</h2>
              <div className="lv-list">
                {rows.map((d) =>
                  team ? (
                    <AskedRow key={d.id} done={d} asked={asked(d.id)} />
                  ) : (
                    <DoneRow key={d.id} at={d.at} agentId={d.agentId} text={d.text} failed={d.failed} onOpen={() => navigate({ kind: 'conversation', id: d.conversationId, message: d.id })} />
                  )
                )}
              </div>
              {items.length > rows.length && (
                <button type="button" className="lv-more" onClick={() => setOpenDays([...openDays, day])}>
                  {L('ui.leve.done.seeTheOtherItemscountOfThis', { itemsCount: items.length - rows.length })}
                </button>
              )}
            </section>
          )
        })
      )}
      {days.length > shownDays && (
        <button type="button" className="lv-more" onClick={() => setShownDays(shownDays + 7)}>
          {L('ui.leve.done.seeTheWeekBefore')}
        </button>
      )}
    </>
  )
}

// A line of the history with a team: under what was done, who asked for it ("pedido de Júlia" in blue)
// or the routine it came from.
function AskedRow({ done: d, asked }: { done: DoneItem; asked?: AskedLine }): ReactNode {
  const name = useStore((s) => s.agents.find((a) => a.id === d.agentId)?.name ?? '')
  return (
    <div className="lv-done lvt-done">
      <span className="lv-done__at">{clock(d.at)}</span>
      <Face agentId={d.agentId} size={28} />
      <span className="lv-done__text lvt-done__text">
        <span>
          <strong>{name}</strong> {d.text}
        </span>
        {asked && <span className={`lvt-done__for ${asked.person ? 'is-person' : ''}`}>{asked.text}</span>}
      </span>
      {d.failed && <span className="lv-dot" title={L('ui.leve.done.didNotFinish')} />}
      <button className="lv-btn lv-btn--small" onClick={() => navigate({ kind: 'conversation', id: d.conversationId, message: d.id })}>
        {L('ui.leve.done.see')}
      </button>
    </div>
  )
}
