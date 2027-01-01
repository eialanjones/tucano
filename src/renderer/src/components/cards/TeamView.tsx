// "Time": who is on it at the side, and beside them what the one picked holds, queues and waits for.
import { useMemo, useState, type ReactNode } from 'react'
import { L, locale } from '../../../../shared/lang'
import { MAX_BATCH, taskPriority } from '../../../../shared/cards'
import { returnedWork } from '../../../../shared/board-work'
import { liveStep } from '../../board'
import { ownClick } from '../../repeat-click'
import { useStore } from '../../store'
import { claim, start } from './actions'
import { dueOf, dueSoon, dueWords, fold, free, holderOf, whyText } from './model'
import { TeamControls } from './TeamControls'
import { memberData, type Lot, type Member } from './teamData'
import { CqIcon, Face } from './ui'
import type { ViewProps } from './viewProps'

const SHOWN = 5

function LotRow({ lot, member, kind, b, data, onOpen }: { lot: Lot; member: Member; kind: 'now' | 'queue' | 'waiting' } & Pick<ViewProps, 'b' | 'data' | 'onOpen'>): ReactNode {
  const { v, tasks } = lot
  const me = member.id === b.you
  const due = dueOf({ ...v, tasks })
  const urgent = tasks.some((t) => taskPriority(t) === 0)
  const batch = useStore((s) => s.settings.boardBatch !== false)
  const ready = tasks.filter((t) => free(b, t)).slice(0, batch ? MAX_BATCH : 1)
  const back = tasks.find((t) => returnedWork(t))
  const why = kind === 'now' && !me ? undefined : whyText(b, tasks[0]!, data.first)
  const names = tasks.slice(0, 3).map((t) => t.title).join(' · ')
  const more = tasks.length > 3 ? ` ${L('ui.cards.andMore', { n: tasks.length - 3 })}` : ''
  const agent = data.agents.has(member.id)
  return (
    <li className="cq-tm-o">
      <button className="cq-tm-b" onClick={() => onOpen(v, tasks[0]!.id)}>
        <span className={`cq-tm-g is-${kind === 'now' ? (me ? 'you' : 'doing') : kind}`} aria-hidden="true" />
        <span className="cq-sub-t">
          <b>{v.title}</b>
          <small>{names}{more}</small>
          {why && kind !== 'now' && <small className={why.warn ? 'is-warn' : ''}>{why.text}</small>}
        </span>
        <span className="cq-sub-d">
          {urgent && <em>{L('ui.cards.urgent')}</em>}
          {due !== undefined && <span className={dueSoon(due, b.now) ? 'is-warn' : ''}> {dueWords(due, b.now)}</span>}
        </span>
      </button>
      {kind === 'queue' && agent && (
        <span className="cq-tm-a">
          {ready.length ? (
            <button className="cq-btn is-sm" onClick={ownClick(() => void claim(v, [[member.id, ready]], data.first))}>{L('ui.cards.startN', { n: ready.length })}</button>
          ) : back ? (
            <button className="cq-btn is-sm" onClick={ownClick(() => void start(b, v, back, data.first(member.id)))}>{L('ui.cards.continue')}</button>
          ) : (
            <span className="cq-lockt"><CqIcon name="lock" size={14} />{L('ui.cards.locked')}</span>
          )}
        </span>
      )}
    </li>
  )
}

function Group({ title, lots, kind, member, ...part }: { title: string; lots: Lot[]; kind: 'now' | 'queue' | 'waiting'; member: Member } & Pick<ViewProps, 'b' | 'data' | 'onOpen'>): ReactNode {
  const [all, setAll] = useState(false)
  if (!lots.length) return null
  const list = all || lots.length < SHOWN + 2 ? lots : lots.slice(0, SHOWN)
  return (
    <section className="cq-grp">
      <h4>{title}<span>{lots.reduce((n, l) => n + l.tasks.length, 0)}</span></h4>
      <ul className="cq-list">{list.map((l) => <LotRow key={l.v.key} lot={l} member={member} kind={kind} {...part} />)}</ul>
      {list.length < lots.length && <button className="cq-link" onClick={() => setAll(true)}>{L('ui.cards.seeMoreCards', { n: lots.length - list.length })}</button>}
    </section>
  )
}

export function TeamView({ b, data, onOpen }: ViewProps): ReactNode {
  const [picked, setPicked] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)
  const members = useMemo(() => {
    // Every agent of the team, me, and the other people who hold something.
    const ids = new Set([...(b.you ? [b.you] : []), ...data.team.map((a) => a.id)])
    for (const t of b.all) {
      const who = t.state === 'done' || t.suggestedBy ? undefined : holderOf(b, t)
      if (who) ids.add(who)
    }
    return [...ids].map((id) => memberData(b, id))
  }, [b, data.team])
  // Answering someone in a conversation is work too, even with no task.
  const talking = new Map(data.work.doing.map((c) => [c.agentId, c]))
  const weight = (m: Member): number => m.nNow + m.nWaiting
  const sorted = [...members].sort((x, y) => weight(y) - weight(x) || fold(data.name(x.id)).localeCompare(fold(data.name(y.id))))
  const me = sorted.filter((m) => m.id === b.you)
  const busy = sorted.filter((m) => m.id !== b.you && (m.nNow || talking.has(m.id)))
  const idle = sorted.filter((m) => m.id !== b.you && !m.nNow && !talking.has(m.id))
  const current = members.find((m) => m.id === picked) ?? me[0] ?? sorted[0]

  const say = (m: Member): string => {
    const words = [
      m.nNow ? (m.id === b.you ? L('ui.cards.nToAnswer', { n: m.nNow }) : L('ui.cards.nDoing', { n: m.nNow })) : '',
      m.nQueue ? L('ui.cards.nQueued', { n: m.nQueue }) : '',
      m.nWaiting ? L('ui.cards.nWaiting', { n: m.nWaiting }) : ''
    ].filter(Boolean)
    if (words.length) return words.join(' · ')
    return talking.has(m.id) ? L('ui.cards.inAConversation') : L('ui.cards.nothingOpen')
  }
  const row = (m: Member): ReactNode => (
    <li key={m.id}>
      <button aria-current={current?.id === m.id ? 'true' : undefined} onClick={() => (setPicked(m.id), setShowDone(false))}>
        <Face id={m.id} data={data} size={38} busy={m.id !== b.you && m.nNow > 0} />
        <span className="cq-pj-t">
          <b><span>{m.id === b.you ? L('ui.cards.you') : data.name(m.id)}</span></b>
          <small className={m.id === b.you && m.nNow ? 'is-warn' : ''}>{say(m)}</small>
        </span>
      </button>
    </li>
  )
  const groups: [string, Member[]][] = [[L('ui.cards.you'), me], [L('ui.cards.workingNow'), busy], [L('ui.cards.noWorkGoing'), idle]]
  const part = { b, data, onOpen }
  const mine = current?.id === b.you
  const agent = current ? data.agents.get(current.id) : undefined
  const convo = current ? talking.get(current.id) : undefined
  const stats: [string, number, string][] = current
    ? [
        [mine ? L('ui.cards.toAnswer') : L('ui.cards.doing'), current.nNow, mine ? 'is-you' : 'is-doing'],
        [L('ui.cards.waitingColumn'), current.nWaiting, ''],
        [L('ui.cards.inQueue'), current.nQueue, '']
      ]
    : []
  return (
    <div className="cq-tm">
      <TeamControls {...part} />
      <div className={`cq-pj ${picked ? 'is-picked' : ''}`}>
        <nav className="cq-pj-nav" aria-label={L('ui.cards.tabTeam')}>
          {groups.map(([title, list]) => list.length > 0 && (
            <section key={title}>
              <h4>{title}</h4>
              <ul>{list.map(row)}</ul>
            </section>
          ))}
        </nav>
        {current ? (
          <div className="cq-pj-d" key={current.id}>
            <button className="cq-link cq-back" onClick={() => setPicked(null)}><CqIcon name="chev" />{L('ui.cards.tabTeam')}</button>
            <header className="cq-pj-h">
              <Face id={current.id} data={data} size={56} />
              <div className="cq-pj-name">
                <h2>{mine ? L('ui.cards.you') : data.name(current.id)}</h2>
                {agent?.role && <p>{agent.role}</p>}
              </div>
              <dl className="cq-tm-stats">
                {stats.map(([label, n, tone]) => (
                  <div key={label} className={n ? tone : 'is-zero'}><dt>{label}</dt><dd>{n}</dd></div>
                ))}
              </dl>
            </header>
            {convo && <p className="cq-hint">{L('ui.cards.answeringNow', { title: liveStep(convo) ?? convo.title })}</p>}
            <Group title={mine ? L('ui.cards.waitsForYouGroup') : L('ui.cards.doingNow')} lots={current.now} kind="now" member={current} {...part} />
            <Group title={L('ui.cards.inQueue')} lots={current.queue} kind="queue" member={current} {...part} />
            <Group title={L('ui.cards.waitingColumn')} lots={current.waiting} kind="waiting" member={current} {...part} />
            {!current.nNow && !current.nQueue && !current.nWaiting && <p className="cq-empty">{L('ui.cards.nothingOpenNow')}</p>}
            {current.done.length > 0 && (
              <section className="cq-grp is-fin">
                <button className="cq-fold" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}><CqIcon name="chev" />{L('ui.cards.doneThisWeek', { n: current.done.length })}</button>
                {showDone && (
                  <ul className="cq-list">
                    {current.done.slice(0, 20).map((t) => (
                      <li key={t.id} className="cq-tm-done">
                        <span>{t.title}</span>
                        <small>{new Date(t.acceptedAt ?? t.doneAt ?? 0).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })}</small>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        ) : (
          <div className="cq-none-found"><h2>{L('ui.cards.noTeamYet')}</h2></div>
        )}
      </div>
    </div>
  )
}
