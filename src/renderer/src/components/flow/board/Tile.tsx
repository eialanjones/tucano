// The front of a card: what people look at all day. From top to bottom: how it stands, what it is, where it belongs,
// how far it is and who has it. What is empty isn't there. It only draws: the board hears its presses (data-act), so a
// card is drawn again only when something of its own changes.
import { memo, useId, type ReactNode } from 'react'
import { L } from '../../../../../shared/lang'
import type { FlowField, FlowType } from '../../../../../shared/flow/types'
import type { FlowTile } from '../../../../../shared/flow/view'
import { flowNow } from '../../../store/flow'
import { Icon } from '../../ui'
import { Face, Faces, type Who } from '../Face'
import { fieldWords } from '../FieldInput'
import { FlIcon, Glyph } from '../symbols'
import { Bar } from '../ui'
import { BadgeRow, badgeOf, Count, DoneOn, Due } from './TileBadges'

// What every card needs of the board. It changes with the board's rules and its people, never with a card.
export interface TileCtx {
  who: (id: string) => Who
  edits: boolean
  types: Map<string, FlowType>
  shown: FlowField[] // the ones the board wants on the front
}
export interface TileProps {
  t: FlowTile
  x: TileCtx
  done: boolean // in the last stage
  tab: boolean // the one Tab stops at
  place?: string // its project, or else its category
  color?: string // of that category
  isProject?: boolean
  first?: string // the title of the card it comes after
}
const MAX_FIELDS = 4

// A value that doesn't say what it is goes with its name.
function chipOf(f: FlowField, t: FlowTile, who: TileCtx['who']): { key: string; name?: string; text: string; title: string } | undefined {
  const v = t.vals?.[f.id]
  if (v === undefined || v === '' || (f.kind === 'yesno' && v !== true)) return undefined
  if (f.kind === 'yesno') return { key: f.id, text: f.name, title: f.name }
  const text = f.kind === 'person' ? who(String(v)).first : fieldWords(f, v, { who, now: flowNow() })
  return { key: f.id, text, title: `${f.name}: ${text}`, ...(f.kind === 'choice' || f.kind === 'link' ? {} : { name: f.name }) }
}

export const Tile = memo(function Tile({ t, x, done, tab, place, color, isProject, first }: TileProps): ReactNode {
  const id = useId()
  const { who } = x
  const badge = done ? undefined : badgeOf(t, who, first)
  const type = t.typeId ? x.types.get(t.typeId) : undefined
  const chips = x.shown.flatMap((f) => chipOf(f, t, who) ?? []).slice(0, MAX_FIELDS)
  const helpers = done ? [] : (t.helpers ?? []).filter((h) => h !== t.lead && !t.people.includes(h)).map(who)
  const working = badge?.tone === 'work'
  const left = [
    done && t.doneAt && <DoneOn key="on" at={t.doneAt} />,
    t.steps && !done && <span key="steps" className="fl-tile-bar" title={L('ui.flow.tile.steps', { done: t.steps[0], total: t.steps[1] })}><Bar done={t.steps[0]} total={t.steps[1]} />{t.steps[0]}/{t.steps[1]}</span>,
    t.dueAt && !done && <Due key="due" at={t.dueAt} />,
    t.notes && <Count key="notes" n={t.notes} words={L('ui.flow.tile.comments', { n: t.notes })}><Icon name="bubble" size={14} /></Count>,
    t.docs && <Count key="docs" n={t.docs} words={L('ui.flow.tile.documents', { n: t.docs })}><Icon name="doc" size={14} /></Count>,
    t.frees && !done && <Count key="frees" n={t.frees} words={L('ui.flow.tile.frees', { n: t.frees })}><Icon name="link" size={14} /></Count>,
    t.draft && !done && <span key="draft" className="fl-count" title={L('ui.flow.tile.draftWhy')}><Icon name="edit" size={13} />{L('ui.flow.tile.draft')}</span>
  ].filter(Boolean)
  const at = place && <p className="fl-tile-at" title={isProject ? L('ui.flow.tile.project', { name: place }) : L('ui.flow.tile.category', { name: place })}><i className={isProject ? 'is-project' : ''} style={{ ['--c' as string]: color ?? 'var(--text-3)' }} /><span>{place}</span></p>
  const others = t.people.filter((p) => p !== t.lead).map(who)
  const take = !t.lead && !done && x.edits && !t.suggestedBy
  return (
    <article className={`fl-tile ${working ? 'is-working' : ''} ${done ? 'is-done' : ''} ${t.suggestedBy && !done ? 'is-idea' : ''}`} data-tile={t.id} data-after={t.after?.join(' ')} aria-labelledby={`${id}t`}>
      <BadgeRow badge={badge} urgent={!!t.urgent && !done} id={`${id}b`} />
      <h3>
        <button type="button" data-act="open" id={`${id}t`} tabIndex={tab ? 0 : -1} aria-describedby={badge || t.urgent ? `${id}b` : undefined}>
          <span>{type && <Glyph icon={type.icon} size={18} label={type.name} />}{t.title}</span>
        </button>
      </h3>
      {left.length > 0 && at}
      {chips.length > 0 && <p className="fl-tile-f">{chips.map((c) => <span key={c.key} title={c.title}>{c.name && <small>{c.name}</small>}{c.text}</span>)}</p>}
      {helpers.length > 0 && <p className="fl-tile-also"><Faces all={helpers} max={2} size={20} /><span>{L('ui.flow.tile.also', { names: helpers.map((h) => h.first).join(', ') })}</span></p>}
      {(left.length > 0 || at || t.lead || others.length > 0 || take) && (
        <div className="fl-tile-foot">
          <div className="fl-tile-l">{left.length > 0 ? left : at}</div>
          <span className="fl-tile-who">
            <Faces all={others} max={2} size={24} />
            {t.lead ? <span title={L('ui.flow.tile.owner', { name: who(t.lead).name })}><Face who={who(t.lead)} size={24} ring /></span> : take && <button type="button" className="fl-take" data-act="take" tabIndex={tab ? 0 : -1} aria-label={L('ui.flow.tile.takeThis', { title: t.title })} title={L('ui.flow.card.take')}><FlIcon name="plus" size={13} /></button>}
          </span>
        </div>
      )}
      {t.mine === 'ok' && !done && (
        <div className="fl-tile-ok">
          <button type="button" className="fl-btn is-main is-small" data-act="approve" tabIndex={tab ? 0 : -1} aria-label={L('ui.flow.tile.approveThis', { title: t.title })}>{L('ui.flow.tile.approve')}</button>
          <button type="button" className="fl-btn is-plain is-small" data-act="notyet" tabIndex={tab ? 0 : -1} aria-label={L('ui.flow.tile.notYetThis', { title: t.title })}>{L('ui.flow.tile.notYet')}</button>
        </div>
      )}
      <button type="button" className="fl-tile-more" data-act="menu" tabIndex={tab ? 0 : -1} aria-haspopup="menu" aria-label={L('ui.flow.tile.optionsOf', { title: t.title })}><FlIcon name="dots" size={17} /></button>
    </article>
  )
})
