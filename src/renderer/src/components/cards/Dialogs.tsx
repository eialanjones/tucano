// The two small dialogs: a new card, and dividing a card's free subtasks among agents.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_CARD_TEXT, MAX_CARD_TITLE, MAX_CARD_TASKS } from '../../../../shared/cards'
import { toast, useStore } from '../../store'
import { confirmDialog } from '../Dialogs'
import { Modal } from '../Modal'
import { resolveWho, whoHits, WhoPicker, type Who } from '../WhoPicker'
import { claim, createCard, likeCard, linesOf, type Made, putInCard, sharePlan } from './actions'
import { fold, type Board, type CardView } from './model'
import { CqIcon, Face } from './ui'
import type { CardsData } from './useCards'

export function NewCardDialog({ b, data, project, onClose, onDone }: { b: Board; data: CardsData; project: string; onClose: () => void; onDone: (cardId: string) => void }): ReactNode {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [subs, setSubs] = useState('')
  const [who, setWho] = useState('')
  const [epicId, setEpicId] = useState(project)
  const [missing, setMissing] = useState(false)
  const [busy, setBusy] = useState(false)
  // The card is made but some of its subtasks were not saved: the next try adds those to this card.
  const [partial, setPartial] = useState<{ id: string; n: number } | null>(null)
  // "@name" in the title says who does it, as the old quick add did.
  const people = useStore((s) => s.people)
  const [sel, setSel] = useState(0)
  const [shut, setShut] = useState(false)
  const typed = /(?:^|\s)@([^\s@]*)$/.exec(title)
  const hits = typed && !shut ? whoHits(typed[1]!, people, data.team) : []
  const idOf = (w: Who): string => (w.kind === 'agent' ? w.agent.id : `p:${w.person.id}`)
  const pickWho = (w: Who): void => {
    setTitle(title.replace(/@[^\s@]*$/, ''))
    setWho(idOf(w))
    setSel(0)
  }
  // The title without the names typed out in full, and who they point at.
  let named = ''
  const clean = title
    .replace(/@([\p{L}\p{N}_.-]+)/gu, (all, n: string) => {
      const w = resolveWho(n, people, data.team)
      if (!w) return all
      named = idOf(w)
      return ''
    })
    .replace(/\s+/g, ' ')
    .trim()
  const like = likeCard(clean, b.views)
  const done = async (job: Promise<Made | undefined>): Promise<void> => {
    setBusy(true)
    const r = await job
    setBusy(false)
    if (!r) return
    // Some lines failed: the card exists, so the dialog stays with only those lines.
    if (r.left.length) {
      setPartial({ id: r.id, n: r.left.length })
      setSubs(r.left.join('\n'))
      return
    }
    onClose()
    onDone(r.id)
  }
  const create = (): void => {
    if (busy) return
    if (!clean) return setMissing(true)
    const lines = linesOf(subs)
    if (lines.length > MAX_CARD_TASKS) return void toast(L('ui.cards.tooManySubtasks', { n: MAX_CARD_TASKS }))
    void done(createCard({ title: clean, description: description.trim(), epicId, subtasks: lines, who: named || who }, partial?.id))
  }
  const keep = (into: CardView): void => {
    const lines = linesOf(subs)
    void done(putInCard(into, lines.length ? lines : [clean], description.trim(), named || who))
  }
  // Esc, a click outside and the close mark come here: what was typed is only dropped on a yes.
  const hasText = !!(title.trim() || description.trim() || subs.trim())
  const askClose = async (): Promise<void> => {
    if (busy) return
    if (hasText && !(await confirmDialog({ title: L('ui.cards.discardCardTitle'), body: L('ui.cards.discardCardBody'), confirm: L('ui.cards.discard') }))) return
    onClose()
  }
  return (
    <Modal title={L('ui.cards.newCard')} onClose={askClose} className="cq-dlg">
      <form className="cq cq-dlg-in" onSubmit={(e) => (e.preventDefault(), create())}>
        <div className="cq-mention">
          <label className="cq-lbl">
            {L('ui.cards.whatNeedsDoing')}
            <input autoFocus value={title} maxLength={MAX_CARD_TITLE} placeholder={L('ui.cards.oneSubjectPerCard')} aria-invalid={missing && !clean} {...(hits.length ? { 'data-own-esc': true } : {})} onChange={(e) => (setTitle(e.target.value), setMissing(false), setShut(false), setSel(0))} onKeyDown={(e) => {
              if (!hits.length || e.nativeEvent.isComposing) return
              if (e.key === 'ArrowDown') (e.preventDefault(), setSel((sel + 1) % hits.length))
              else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((sel + hits.length - 1) % hits.length))
              else if (e.key === 'Enter' || e.key === 'Tab') (e.preventDefault(), pickWho(hits[sel] ?? hits[0]!))
              else if (e.key === 'Escape') (e.preventDefault(), setShut(true))
            }} />
          </label>
          {hits.length > 0 && <div className="bd cq-bd"><WhoPicker hits={hits} sel={sel} tasks={b.all} you={b.you} onPick={pickWho} /></div>}
          <small className="cq-hint">{L('ui.cards.mentionHint')}</small>
        </div>
        {missing && !clean && <p className="cq-err" role="alert">{L('ui.cards.writeWhatNeedsDoing')}</p>}
        {like && !partial && (
          <div className="cq-like" role="status">
            <span><b>{L('ui.cards.similarCardExists')}</b><small>{like.title}</small></span>
            <button type="button" className="cq-btn is-sm" disabled={busy} onClick={() => keep(like)}>{L('ui.cards.putThereAsSubtask')}</button>
          </div>
        )}
        <label className="cq-lbl">
          {L('ui.cards.descriptionOptional')}
          <textarea rows={3} value={description} maxLength={MAX_CARD_TEXT} placeholder={L('ui.cards.descriptionHint')} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label className="cq-lbl">
          {L('ui.cards.subtasksOnePerLine')}
          <textarea rows={3} value={subs} onChange={(e) => setSubs(e.target.value)} />
        </label>
        {partial && <p className="cq-err" role="alert">{L('ui.cards.cardMadeSomeNotSaved', { n: partial.n })}</p>}
        <div className="cq-two">
          <label className="cq-lbl">
            {L('ui.cards.whoDoesIt')}
            <select value={named || who} onChange={(e) => {
              // The choice here wins over a name typed in the title.
              if (named) setTitle(clean)
              setWho(e.target.value)
            }}>
              <option value="">{L('ui.cards.chooseLater')}</option>
              {data.team.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              {people.map((p) => <option key={p.id} value={`p:${p.id}`}>{p.name}</option>)}
            </select>
          </label>
          <label className="cq-lbl">
            {L('ui.cards.project')}
            <select value={epicId} onChange={(e) => setEpicId(e.target.value)}>
              <option value="">{L('ui.cards.noProject')}</option>
              {data.epics.filter((e) => e.state !== 'done').map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
            </select>
          </label>
        </div>
        <div className="cq-dlg-f">
          <span className="cq-gap" />
          <button type="button" className="cq-btn is-ghost" onClick={onClose}>{L('ui.cards.cancel')}</button>
          <button className="cq-btn is-ink" disabled={busy}>{busy ? L('ui.cards.creating') : L('ui.cards.createCard')}</button>
        </div>
      </form>
    </Modal>
  )
}

export function ShareDialog({ b, v, data, onClose }: { b: Board; v: CardView; data: CardsData; onClose: () => void }): ReactNode {
  const plan = sharePlan(b, v, data.team)
  const titles = plan.reduce((n, [, l]) => n + l.length, 0)
  return (
    <Modal title={plan.length ? L('ui.cards.splitAmongCount', { n: plan.length }) : L('ui.cards.splitAmongAgents')} onClose={onClose} className="cq-dlg">
      <div className="cq cq-dlg-in">
        <p className="cq-hint">{plan.length ? L('ui.cards.eachTakesItsPart') : L('ui.cards.pickWhoFirst')}</p>
        {plan.map(([id, list]) => (
          <div key={id} className="cq-part">
            <Face id={id} data={data} size={28} />
            <div>
              <b>{data.name(id)}</b>
              <ul>{list.map((t) => <li key={t.id}>{t.title}</li>)}</ul>
            </div>
          </div>
        ))}
        <div className="cq-dlg-f">
          <span className="cq-gap" />
          <button className="cq-btn is-ghost" onClick={onClose}>{L('ui.cards.cancel')}</button>
          <button className="cq-btn is-ink" disabled={!titles} onClick={() => (onClose(), void claim(v, plan, data.first))}>{L('ui.cards.startNow')}</button>
        </div>
      </div>
    </Modal>
  )
}

// Which open card to join with: a search over all of them, the first twenty matches shown.
export function JoinDialog({ others, onPick, onClose }: { others: CardView[]; onPick: (v: CardView) => void; onClose: () => void }): ReactNode {
  const [q, setQ] = useState('')
  const found = others.filter((x) => fold(x.title).includes(fold(q.trim()))).slice(0, 20)
  return (
    <Modal title={L('ui.cards.joinWith')} onClose={onClose} className="cq-dlg">
      <div className="cq cq-dlg-in">
        <label className="cq-field">
          <CqIcon name="search" />
          <input autoFocus value={q} placeholder={L('ui.cards.searchCards')} aria-label={L('ui.cards.searchCards')} onChange={(e) => setQ(e.target.value)} />
        </label>
        {found.length ? (
          <div className="cq-doc-list">
            {found.map((x) => (
              <button key={x.key} className="cq-doc" onClick={() => onPick(x)}>
                <span className="cq-doc-t"><b>{x.title}</b></span>
              </button>
            ))}
          </div>
        ) : (
          <p className="cq-empty">{L('ui.cards.noCardFound')}</p>
        )}
      </div>
    </Modal>
  )
}
