// A new card in two moments: the person says it their own way, with whatever they have (pictures, files, documents), and
// an agent of theirs (or the app) puts it together with them: the card on one side, the talk on the other. Everything can
// be changed before it exists, by hand or by asking; nothing starts by itself. It is a draft in the core (useNewCard.ts):
// closing keeps it.
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { MAX_CARD_TITLE } from '../../../../shared/cards'
import { call } from '../../rpc'
import { stopRun, toast, useStore } from '../../store'
import { confirmDialog } from '../Dialogs'
import { ACCEPT } from '../docs/upload'
import { Modal } from '../Modal'
import { TucaMark } from '../ui'
import { likeCard, putInCard } from './actions'
import type { Board, CardView } from './model'
import { Check } from './NewCardCheck'
import { bytesOf, canCarry, useFiles } from './newCardFiles'
import { Foot, useUnread } from './NewCardFoot'
import { Attached, PickDocument } from './NewCardGiven'
import { blankCard, filled, type FormCard, newRow, settle, toDraft } from './newCardModel'
import { Say, Waiting } from './NewCardSay'
import { type Helper, liveReply, seeConversation, Talk } from './NewCardTalk'
import { CqIcon, Face, Menu, menuFrom, type MenuAt } from './ui'
import type { CardsData } from './useCards'
import { hasContent, useNewCard } from './useNewCard'

export function NewCard({ b, data, project, onClose, onDone }: { b: Board; data: CardsData; project: string; onClose: () => void; onDone: (cardId: string) => void }): ReactNode {
  const d = useNewCard(project, onClose)
  const files = useFiles(d)
  const paused = useStore((s) => !!s.settings.paused)
  const [editing, setEditing] = useState(false) // back to what was asked, with a card or an answer on its way
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const [picking, setPicking] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const lock = useRef(false)
  const lastAsk = useRef<string | undefined>(undefined)
  const joined = useRef(false) // the subtasks went into a similar card; only files were left behind

  const { form, draft } = d
  const card = form.card
  const working = !!d.asking || draft?.stand === 'working'
  const screen = d.read !== 'ready' || d.resume ? d.read === 'ready' ? 'resume' : d.read : !editing && card ? 'check' : !editing && (working || !!draft?.stand) ? 'wait' : 'say'
  const rows = card ? settle(filled(card.rows), card.rows) : []
  const agents = [...new Set(rows.flatMap((r) => r.agentId ?? []))]
  // With an agent anywhere on it: the first steps start now and the others when their turn comes, a person's first too.
  const start = !paused && agents.length > 0
  const mineFirst = start && !rows.some((r) => r.after === undefined && !!r.agentId)
  const unread = useUnread(d, screen === 'check' && !working ? rows.flatMap((r) => r.agentId ?? r.personId ?? []) : [], screen === 'check' && !working ? (draft?.files.map((f) => f.id) ?? []) : [])
  const helper: Helper = {
    id: form.helper,
    name: form.helper ? data.first(form.helper) : L('ui.newCard.app'),
    face: (size, on) => (form.helper ? <Face id={form.helper} data={data} size={size} busy={!!on} /> : <TucaMark size={size} />)
  }

  const ask = (words?: string): Promise<boolean> => {
    lastAsk.current = words
    setEditing(false)
    return d.ask(words, files.ready)
  }
  // What didn't get into the talk is sent again; what did is only answered again.
  const retry = (): void => {
    const words = lastAsk.current
    void ask(words && draft?.said.findLast((s) => s.by === 'me')?.text !== words ? words : undefined)
  }
  const make = (): void => {
    if (!working && (form.text.trim() || files.list.length)) void ask()
  }
  const onCard = (c: Partial<FormCard>): void => d.edit((f) => (f.card ? { ...f, card: { ...f.card, ...c } } : f))
  // Without the app's help: the same card, empty, with what was written as its title.
  const byHand = (): void => {
    d.setError('')
    if (!card) d.edit((f) => ({ ...f, card: blankCard(f.text.trim().split('\n')[0]!.slice(0, MAX_CARD_TITLE), project) }))
    setEditing(false)
  }
  const ready = !!card?.title.trim()
  const create = async (go: boolean): Promise<void> => {
    if (lock.current || !ready || working) return
    lock.current = true
    setBusy(true)
    const made = await d.make({ start: go, share: unread.share }, files.ready)
    lock.current = false
    setBusy(false)
    if (made) (onClose(), onDone(made.id))
  }
  const join = async (into: CardView): Promise<void> => {
    if (lock.current || !card || working) return
    lock.current = true
    setBusy(true)
    try {
      if (!(await files.ready())) return
      await d.flush()
      const now = d.now()
      const r = await putInCard(into, toDraft(now.form.card!), now.draft?.files ?? [], bytesOf, joined.current && !filled(now.form.card!.rows).length)
      if (!r) return
      if (r.from === r.total && !r.lost.length) {
        if (await d.drop()) (onClose(), onDone(r.id))
        return
      }
      // What didn't go stays in the draft, for another try.
      joined.current = r.from === r.total
      const all = now.form.card!.rows
      const left = settle(filled(all).slice(r.from), all)
      onCard({ description: '', rows: left.length ? left : [newRow()] })
      for (const f of (now.draft?.files ?? []).filter((f) => !r.lost.includes(f))) d.receive(await call('cardDraftDetach', { fileId: f.id }))
    } catch {
      toast(L('ui.cards.couldntDoThat'))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const like = screen === 'check' ? likeCard(card!.title.trim(), b.views) : undefined
  const carries = (draft?.files ?? []).every(canCarry) // after a reload a document from the computer can't be read back to join it

  const close = (): void => {
    if (lock.current) return // being made: it opens in a moment
    const now = d.now()
    const had = hasContent(now.form, now.draft) || files.list.length > 0
    onClose()
    if (had) void d.flush().then(() => toast(L('ui.newCard.kept')), () => toast(L('ui.newCard.couldntKeep')))
  }
  const startOver = async (): Promise<void> => {
    if ((draft?.files.length || card) && !(await confirmDialog({ title: L('ui.newCard.dropTitle'), body: L('ui.newCard.dropBody'), confirm: L('ui.newCard.startOver'), danger: true }))) return
    setEditing(false)
    await d.drop()
  }
  const see = (): void => {
    if (!draft) return
    close()
    seeConversation(draft)
  }
  const attach = (el: Element): void =>
    setMenu(menuFrom(el, L('ui.newCard.attachTitle'), [
      { key: 'file', label: L('ui.newCard.fileOrPicture'), note: L('ui.newCard.fromComputer'), icon: <CqIcon name="image" size={20} />, run: () => file.current?.click() },
      { key: 'doc', label: L('ui.newCard.teamDocument'), note: L('ui.newCard.fromDocuments'), icon: <CqIcon name="doc" size={20} />, run: () => queueMicrotask(() => setPicking(true)) }
    ]))
  // The agent takes too long: it is let go, what there is stays, and the app helps from here on.
  const stop = (): void => {
    const reply = liveReply(draft)
    d.edit((f) => ({ ...f, helper: '' }))
    void d.flush(true).then(() => reply && stopRun(reply), () => {})
    if (!card) setEditing(true)
  }
  const pickHelper = (el: Element): void => {
    // Picked after a failure: it tries right away.
    const failed = draft?.stand === 'failed' && screen !== 'say'
    const set = (id: string): void => {
      d.setError('')
      d.edit((f) => ({ ...f, helper: id }))
      if (failed) retry()
    }
    setMenu(menuFrom(el, L('ui.newCard.whoHelps'), [
      { key: 'app', label: L('ui.newCard.app'), note: L('ui.newCard.appNote'), icon: <TucaMark size={24} />, checked: !form.helper, run: () => set('') },
      ...data.team.map((a) => ({ key: a.id, label: a.name, ...(a.role ? { note: a.role } : {}), icon: <Face id={a.id} data={data} />, checked: form.helper === a.id, run: () => set(a.id) }))
    ]))
  }
  const go = (e: KeyboardEvent): void => {
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || (e.target as Element).closest('.cq-dlg')) return
    e.preventDefault()
    if (screen === 'say') make()
    else if (screen === 'check') void create(start)
  }
  const preview = card?.title.trim() || form.text.trim()

  return (
    <Modal usage="board_card_new" title={L('ui.cards.newCard')} variant="form" onClose={close} className={`cq-nc is-${screen}`}>
      <div
        className="cq cq-nc-in"
        onKeyDown={go}
        onInput={(e) => d.typed((e.target as HTMLElement).dataset.field)}
        onPaste={(e) => screen !== 'resume' && e.clipboardData.files.length && (e.preventDefault(), files.addFiles([...e.clipboardData.files]))}
        onDragOver={(e) => screen !== 'resume' && e.dataTransfer.types.includes('Files') && (e.preventDefault(), files.setOver(true))}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && files.setOver(false)}
        onDrop={(e) => screen !== 'resume' && e.dataTransfer.files.length && (e.preventDefault(), e.stopPropagation(), files.setOver(false), files.addFiles([...e.dataTransfer.files]))}
      >
        {files.over && <div className="cq-drop">{L('ui.newCard.dropHere')}</div>}
        <input ref={file} type="file" multiple hidden accept={ACCEPT} onChange={(e) => (files.addFiles([...(e.target.files ?? [])]), (e.target.value = ''))} />
        <button type="button" className="cq-icon cq-nc-x" aria-label={L('ui.cards.close')} onClick={close}><CqIcon name="x" size={20} /></button>
        {screen === 'loading' && <div className="cq-nc-ghost is-first" aria-busy="true" aria-label={L('ui.cards.loading')}><i /><i /><i /></div>}
        {screen === 'failed' && (
          <div className="cq-none-found" role="alert">
            <h2>{L('ui.newCard.couldntOpen')}</h2>
            <button type="button" className="cq-btn is-ink" onClick={d.reload}>{L('ui.cards.tryAgain')}</button>
          </div>
        )}
        {screen === 'resume' && (
          <>
            <h2>{L('ui.newCard.hadOne')}</h2>
            {preview && <p className="cq-nc-quote">{preview}</p>}
            {!!draft?.files.length && <p className="cq-nc-hint">{L('ui.newCard.nFiles', { n: draft.files.length })}</p>}
            {d.error && <p className="cq-err" role="alert">{d.error}</p>}
            <footer>
              <button type="button" className="cq-btn is-ghost" onClick={() => void startOver()}>{L('ui.newCard.startOver')}</button>
              <span className="cq-gap" />
              <button type="button" className="cq-btn is-ink is-big" autoFocus onClick={d.carryOn}>{L('ui.newCard.carryOn')}</button>
            </footer>
          </>
        )}
        {screen === 'say' && (
          <Say
            text={form.text}
            files={files.list}
            helper={helper}
            error={d.error || (draft?.stand === 'failed' ? (draft.error ?? '') : '')}
            onText={(change) => d.edit((f) => ({ ...f, text: change(f.text) }))}
            onError={d.setError}
            onAttach={attach}
            onHelper={pickHelper}
            onMake={make}
            onByHand={byHand}
            {...(card ? { onCard: () => setEditing(false) } : {})}
            working={working}
            {...(working || draft?.stand === 'needs' ? { status: L(working ? 'ui.newCard.makingName' : 'ui.newCard.needsYou', { name: helper.name }) } : {})}
            onSee={() => setEditing(false)}
          />
        )}
        {screen === 'wait' && <Waiting draft={draft} asking={!!d.asking} text={form.text} files={files.list.length} sending={files.sending} helper={helper} error={d.error} onBack={() => setEditing(true)} onRetry={retry} onHelper={pickHelper} onByHand={byHand} onSee={see} onStop={stop} />}
        {screen === 'check' && (
          <>
            <div className={`cq-nc-two ${draft && (draft.said.length || draft.stand || d.asking) ? '' : 'is-alone'}`}>
              <div className="cq-nc-card">
                {(form.text.trim() || files.list.length > 0) && <p className="cq-nc-from"><span>{form.text.trim()}</span><button type="button" className="cq-link" onClick={() => setEditing(true)}>{L('ui.newCard.change')}</button></p>}
                <Check data={data} now={b.now} card={card!} flashed={d.flashed} onChange={onCard} />
                <section className="cq-nc-given">
                  {files.list.length > 0 && <h3>{L('ui.newCard.attached')}<small>{files.list.length}</small></h3>}
                  <Attached list={files.list} />
                  <button type="button" className="cq-fold cq-nc-add" aria-haspopup="menu" onClick={(e) => attach(e.currentTarget)}><CqIcon name="plus" />{L('ui.newCard.attach')}</button>
                </section>
                {like && (
                  <div className="cq-like" role="status">
                    <span><b>{L('ui.cards.similarCardExists')}</b><small>{like.title}</small>{!carries && <small>{L('ui.newCard.cantJoinFiles')}</small>}</span>
                    {carries && <button type="button" className="cq-btn is-sm" disabled={busy || working} onClick={() => void join(like)}>{L('ui.cards.putThereAsSubtask')}</button>}
                  </div>
                )}
                {d.unsaved && (
                  <p className="cq-err" role="alert">
                    {L('ui.newCard.notSaved')} <button type="button" className="cq-link" onClick={() => void d.flush(false).catch(() => {})}>{L('ui.cards.tryAgain')}</button>
                  </p>
                )}
              </div>
              {draft && (draft.said.length > 0 || draft.stand || d.asking) && <Talk draft={draft} helper={helper} asking={d.asking} onAsk={ask} onRetry={retry} onHelper={pickHelper} onSee={see} onStop={stop} />}
            </div>
            <Foot data={data} d={d} unread={unread} agents={agents} start={start} mineFirst={mineFirst} anyone={rows.some((r) => r.personId)} helper={helper.name} working={working} busy={busy} ready={ready} error={d.error === draft?.error && draft?.stand === 'failed' ? '' : d.error} onCreate={(x) => void create(x)} />
          </>
        )}
        {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
        {picking && <PickDocument has={files.docIds} onPick={(doc) => (files.addDoc(doc), setPicking(false))} onClose={() => setPicking(false)} />}
      </div>
    </Modal>
  )
}
