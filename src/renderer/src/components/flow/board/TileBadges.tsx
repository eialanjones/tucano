// What a card's front says about how it stands: one badge only, the first thing that matters. Everything else about it
// is in its window.
import type { ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowTile } from '../../../../../shared/flow/view'
import { flowNow, useNow } from '../../../store/flow'
import type { Who } from '../Face'
import { FlIcon, type FlIconName } from '../symbols'
import { Icon } from '../../ui'
import { atWords, clockWords, dayWords, dueWords, isLate, longWords } from '../when'
import { quoted } from '../words'

// act: the reader has to say something; you: it is theirs; work: an agent is on it; warn: it stopped; idea: not work yet;
// wait and next: nothing to do now.
type Tone = 'act' | 'you' | 'work' | 'warn' | 'idea' | 'wait' | 'next'
export interface Badge { tone: Tone; text: string; more?: string; icon?: FlIconName | 'link' | 'clock' | 'spark'; since?: number }

const MINE = { ok: 'ui.flow.tile.needsOk', step_ok: 'ui.flow.tile.needsOk', question: 'ui.flow.tile.question', steps: 'ui.flow.tile.withYou' } as const

// `first`: the title of the card this one comes after.
export function badgeOf(t: FlowTile, who: (id: string) => Who, first: string | undefined): Badge | undefined {
  const runs = (state: string) => t.runs?.filter((r) => r.state === state) ?? []
  const working = runs('working')
  // Its steps with the reader don't hide that someone is on it: that is why it is at the top.
  if (t.mine && !(t.mine === 'steps' && working.length)) return { tone: t.mine === 'steps' ? 'you' : 'act', text: L(MINE[t.mine]) }
  if (t.suggestedBy) return { tone: 'idea', text: L('ui.flow.tile.suggestion'), icon: 'spark', more: L('ui.flow.tile.suggestedBy', { name: who(t.suggestedBy).name }) }
  if (working.length > 1) return { tone: 'work', text: L('ui.flow.tile.manyWorking', { n: working.length }), more: working.map((r) => who(r.agentId).name).join(', ') }
  if (working[0]) return { tone: 'work', text: L('ui.flow.tile.working', { agent: who(working[0].agentId).name }), ...(working[0].at ? { since: working[0].at } : {}) }
  if (runs('stuck').length || (!t.runs?.length && t.why?.why === 'stuck')) return { tone: 'warn', text: L('ui.flow.tile.stuck') }
  const asked = runs('asked')[0]
  if (asked) return { tone: 'wait', icon: 'hourglass', text: asked.to ? L('ui.flow.tile.asked', { person: who(asked.to).first }) : L('ui.flow.tile.askedOnly') }
  if (t.you) return { tone: 'wait', icon: 'hourglass', text: t.you.for === 'ok' ? L('ui.flow.tile.okOf', { person: who(t.you.who).first }) : L('ui.flow.tile.with', { person: who(t.you.who).first }), ...(t.you.for ? {} : { more: t.you.what }) }
  if (t.after?.length) return { tone: 'wait', icon: 'link', text: t.after.length === 1 && first ? L('ui.flow.tile.after', { card: quoted(first) }) : L('ui.flow.tile.afterMany', { n: t.after.length }), ...(first ? { more: first } : {}) }
  if (t.waits) return { tone: 'wait', icon: 'hourglass', text: L('ui.flow.tile.waits', { text: t.waits.text }), more: t.waits.until ? L('ui.flow.wait.until', { what: t.waits.text, when: clockWords(t.waits.until, flowNow()) }) : t.waits.text }
  const resting = runs('resting')[0]
  if (resting) return { tone: 'wait', icon: 'clock', text: resting.at ? L('ui.flow.tile.retry', { when: atWords(resting.at, flowNow()) }) : L('ui.flow.run.waiting') }
  const next = runs('next')[0]
  return next && { tone: 'next', icon: 'clock', text: L('ui.flow.tile.next', { agent: who(next.agentId).name }) }
}

function Since({ at }: { at: number }): ReactNode {
  const now = useNow()
  return now - at < 60_000 ? null : <small>{longWords(now - at)}</small>
}

export function BadgeRow({ badge, urgent, id }: { badge: Badge | undefined; urgent: boolean; id: string }): ReactNode {
  if (!badge && !urgent) return null
  const { icon } = badge ?? {}
  return (
    <p className="fl-badges" id={id}>
      {badge && (
        <span className={`fl-badge is-${badge.tone}`} title={badge.more ?? badge.text}>
          {badge.tone === 'work' && <i className="fl-live" />}
          {icon && (icon === 'link' || icon === 'clock' || icon === 'spark' ? <Icon name={icon} size={13} /> : <FlIcon name={icon} size={13} />)}
          <span>{badge.text}</span>
          {badge.since !== undefined && !urgent && <Since at={badge.since} />}
        </span>
      )}
      {urgent && <span className="fl-badge is-urgent"><Bang />{L('ui.flow.tile.urgent')}</span>}
    </p>
  )
}
// Two bars going up: a mark that reads without its color.
const Bang = (): ReactNode => <svg width={11} height={12} viewBox="0 0 11 12" aria-hidden="true"><path d="M1.5 6 5.5 2l4 4M1.5 10.5l4-4 4 4" /></svg>

export function Due({ at }: { at: number }): ReactNode {
  const now = useNow()
  const late = isLate(at, now)
  const near = !late && at - now < 2 * 86_400_000
  return <span className={`fl-due ${late ? 'is-late' : near ? 'is-near' : ''}`} title={L('ui.flow.tile.due', { day: dayWords(at, now) })}><Icon name="calendar" size={13} />{dueWords(at, now)}</span>
}
export function DoneOn({ at }: { at: number }): ReactNode {
  return <span className="fl-doneon"><FlIcon name="check" size={14} />{dayWords(at, useNow())}</span>
}

// A number under an icon, in words for who doesn't see it.
export function Count({ n, words, children }: { n: number; words: string; children: ReactNode }): ReactNode {
  return <span className="fl-count" title={words}>{children}<b aria-hidden="true">{n}</b><span className="sr-only">{words}</span></span>
}
