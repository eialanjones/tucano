// A card being put together (src/shared/cards.ts CardDraftState): one per person, theirs alone, kept until it is made or
// dropped. Its files live in dataDir/card-drafts/<draft id>/ under names made here. Every change is told to that person
// only ('card-draft'); nothing here reads the board or tells anyone's board to reload. Making the card: card-make.ts.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { isPriority, MAX_CARD_TASKS, MAX_CARD_TEXT, MAX_CARD_TITLE, NORMAL, type Card, type CardDraft, type CardDraftState, type DraftSaid, type DraftUnread } from '../shared/cards'
import { agentMayFor, effectiveAccess, personMay } from '../shared/doc-access'
import { acceptsDoc, docKind, MAX_DOC_BYTES } from '../shared/docs'
import { UserError } from '../shared/errors'
import { L } from '../shared/lang'
import type { CoreEvent } from '../shared/rpc'
import { IMAGE_MIMES, isTeam, MAX_IMAGE_BYTES, MAX_TASK_TITLE, type Agent, type BoardNote, type ImageUpload, type Person, type Settings } from '../shared/types'
import { agentsFor, hiddenAgentError } from './access-policy'
import { draftCard } from './card-draft'
import { askHelper, helperBusy, settleLost } from './card-helper'
import { makeCard } from './card-make'
import type { Db } from './db'
import type { Draft, StoredFile } from './db-card-drafts'
import type { DeliveryDeps } from './delivery'
import type { Docs } from './docs'
import { trashedError, unsupported } from './docs-core'
import { typeOfImage } from './docs-tools'
import type { TurnImage } from './engines/types'

export interface DraftDeps {
  db: Db
  docs: Docs
  dataDir: string
  emit: (e: CoreEvent) => void
  llm: (system: string, prompt: string, images: TurnImage[]) => Promise<string>
  ready: () => boolean // the app's model is there to be asked
  delivery: DeliveryDeps
  settings: () => Settings
  helper: HelperRunner // for a card put together with an agent (card-helper.ts)
}
export interface HelperRunner {
  send: (conversationId: string, text: string, images: ImageUpload[], threadId: string | undefined, by: string, opts: { id: string; fresh: true; board: BoardNote }) => void
  paused: () => boolean
  replying: (agentId: string, conversationId: string, threadId: string) => boolean // running, or on its way
}
export interface GivenFile {
  file: StoredFile
  name: string
  text?: string
  image?: { path: string; mime: string } | 'unseen' // 'unseen': too big or of a kind no model is shown
}
export interface DraftChange {
  card?: CardDraft
  base?: CardDraft | undefined // the card as it was when the answer was asked for
  said?: DraftSaid
  stand?: NonNullable<Draft['stand']> | null
  error?: string | null
  conversationId?: string
  threadId?: string
}

const MAX_FILES = 8
const MAX_NAME = 200
const KEEP_MS = 14 * 86_400_000
const MIMES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }

const gone = (): UserError => new UserError(L('core.cardDrafts.gone'))
const busy = (): UserError => new UserError(L('core.cardDrafts.busy'))
// As it was typed (nothing trimmed: it may still be being written), without control characters.
const typed = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, max) : '')

// The card as the person's screen sent it, kept to its limits. Empty lines stay: they may still be writing one.
function cleanCard(c: CardDraft): CardDraft {
  const subtasks = (Array.isArray(c.subtasks) ? c.subtasks : []).slice(0, MAX_CARD_TASKS).map((s, i) => ({
    title: typed(s?.title, MAX_TASK_TITLE),
    ...(typeof s?.agentId === 'string' && s.agentId ? { agentId: s.agentId } : typeof s?.personId === 'string' && s.personId ? { personId: s.personId } : {}),
    ...(Number.isInteger(s?.after) && s.after! >= 0 && s.after! < i ? { after: s.after! } : {})
  }))
  return {
    title: typed(c.title, MAX_CARD_TITLE),
    description: typed(c.description, MAX_CARD_TEXT),
    priority: isPriority(c.priority) ? c.priority : NORMAL,
    subtasks,
    ...(typeof c.epicId === 'string' && c.epicId ? { epicId: c.epicId } : {}),
    ...(typeof c.due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.due) && !Number.isNaN(Date.parse(c.due)) ? { due: c.due } : {})
  }
}

// An answer meets the card as it stands now: field by field, what the person changed since it was asked for stays theirs.
// The subtasks are one field, since their order points at places in the list.
function merge(base: CardDraft | undefined, now: CardDraft | undefined, answer: CardDraft): CardDraft | undefined {
  if (!now) return base ? undefined : answer // they took the card away meanwhile
  const empty = (v: unknown): boolean => v === undefined || v === '' || v === NORMAL || (Array.isArray(v) && !v.length)
  const out: Record<string, unknown> = {}
  for (const k of ['title', 'description', 'epicId', 'priority', 'due', 'subtasks'] as const) {
    const untouched = base ? JSON.stringify(now[k]) === JSON.stringify(base[k]) : empty(now[k])
    const v = untouched ? answer[k] : now[k]
    if (v !== undefined) out[k] = v
  }
  return out as unknown as CardDraft
}

export class CardDrafts {
  private running = new Set<string>() // drafts the app is answering right now
  private making = new Set<string>() // drafts whose card is being made
  constructor(readonly deps: DraftDeps) {}

  private get store() {
    return this.deps.db.cardDrafts
  }
  private root = (): string => join(this.deps.dataDir, 'card-drafts')
  dir = (id: string): string => join(this.root(), id)
  path = (id: string, f: StoredFile): string => join(this.dir(id), `${f.id}${f.ext ?? ''}`)

  private view(d: Draft): CardDraftState {
    const { owner: _o, files, ...rest } = d
    return { ...rest, files: files.map(({ ext: _e, sentIn: _s, ...f }) => f) }
  }
  private put(d: Draft): CardDraftState {
    d.updatedAt = Date.now()
    this.store.save(d)
    const state = this.view(d)
    this.deps.emit({ type: 'card-draft', for: d.owner, draft: state })
    return state
  }

  load(owner: string): Draft | undefined {
    const d = this.store.of(owner)
    // Left 'working' by a restart: no answer is coming for it.
    if (d?.stand === 'working' && !d.helper && !this.running.has(d.id)) this.put(Object.assign(d, { stand: 'failed' as const, error: L('core.cardDrafts.interrupted') }))
    return d?.helper && settleLost(this, d) ? this.store.of(owner) : d
  }
  current(owner: string): CardDraftState | null {
    const d = this.load(owner)
    return d ? this.view(d) : null
  }
  private open(owner: string): Draft {
    return this.load(owner) ?? { id: randomUUID(), owner, text: '', files: [], said: [], updatedAt: Date.now() }
  }
  private free(d: Draft): Draft {
    if (this.making.has(d.id)) throw busy()
    return d
  }

  save(person: Person, p: { text?: string; helper?: string | null; card?: CardDraft | null }): CardDraftState {
    const d = this.open(person.id)
    if (this.making.has(d.id)) return this.view(d)
    if (typeof p.text === 'string') d.text = typed(p.text, MAX_CARD_TEXT)
    if (p.helper !== undefined && (p.helper || undefined) !== d.helper) {
      if (p.helper && !this.agents(person).some((a) => a.id === p.helper)) throw new Error(hiddenAgentError())
      // Another helper: the thread and how it stood were the other one's.
      delete d.conversationId
      delete d.threadId
      delete d.stand
      delete d.error
      if (p.helper) d.helper = p.helper
      else delete d.helper
    }
    if (p.card === null) delete d.card
    else if (p.card) d.card = cleanCard(p.card)
    return this.put(d)
  }
  private agents = (person: Person): Agent[] => agentsFor(this.deps.db, person, this.deps.db.agents()).filter((a) => !a.deleted && isTeam(a))

  attach(person: Person, p: { name?: string; data?: string; docId?: string }): CardDraftState {
    const d = this.free(this.open(person.id))
    if (!p.docId === !p.data) throw new UserError(L('core.cardDrafts.pickOneFile'))
    if (p.docId && d.files.some((f) => f.docId === p.docId)) return this.view(d)
    if (d.files.length >= MAX_FILES) throw new UserError(L('core.cardDrafts.tooManyFiles', { max: MAX_FILES }))
    if (p.docId) {
      this.deps.docs.need()
      const doc = this.deps.docs.docFor(person, p.docId) // throws when they may not see it
      if (doc.trashedAt) throw trashedError()
      d.files.push({ id: randomUUID(), kind: 'doc', name: doc.name, docId: doc.id, ext: extname(doc.name).toLowerCase() })
      return this.put(d)
    }
    const name = basename(typed(p.name, MAX_NAME * 2).replace(/\\/g, '/')).trim().slice(-MAX_NAME)
    if (!acceptsDoc(name)) throw unsupported()
    const tooBig = (): UserError => new UserError(L('core.docsCore.fileIsOverMaxdocbytesMb', { maxDocBytes: MAX_DOC_BYTES / 1024 / 1024 }))
    if (p.data!.length > Math.ceil(MAX_DOC_BYTES / 3) * 4 + 4) throw tooBig()
    const data = Buffer.from(p.data!, 'base64')
    if (!data.length) throw new UserError(L('core.cardDrafts.emptyFile'))
    if (data.length > MAX_DOC_BYTES) throw tooBig()
    const file: StoredFile = { id: randomUUID(), kind: docKind(name) === 'image' ? 'image' : 'file', name, ext: extname(name).toLowerCase() }
    // The row first: a folder with no row is swept away.
    this.store.save(d)
    mkdirSync(this.dir(d.id), { recursive: true, mode: 0o700 })
    writeFileSync(this.path(d.id, file), data, { mode: 0o600 })
    d.files.push(file)
    return this.put(d)
  }

  detach(person: Person, fileId: string): CardDraftState {
    const d = this.free(this.open(person.id))
    const file = d.files.find((f) => f.id === fileId)
    if (!file) return this.view(d)
    d.files = d.files.filter((f) => f.id !== fileId)
    this.forget(d.id, file.id)
    return this.put(d)
  }
  private forget(draftId: string, fileId: string): void {
    try {
      for (const n of readdirSync(this.dir(draftId))) if (n.startsWith(fileId)) rmSync(join(this.dir(draftId), n), { force: true })
    } catch {}
  }

  // A picture, to show it again after a reload.
  file(person: Person, fileId: string): { mime: string; data: string } {
    const d = this.load(person.id)
    const f = d?.files.find((x) => x.id === fileId)
    const mime = f && MIMES[f.ext ?? '']
    if (!d || !f || !mime) throw new UserError(L('core.cardDrafts.noSuchFile'))
    if (f.docId) {
      this.deps.docs.need()
      return { mime, data: this.deps.docs.bytes(this.deps.docs.docFor(person, f.docId)).toString('base64') }
    }
    try {
      return { mime, data: readFileSync(this.path(d.id, f)).toString('base64') }
    } catch {
      throw new UserError(L('core.cardDrafts.noSuchFile'))
    }
  }

  drop(person: Person): void {
    const d = this.store.of(person.id)
    if (d) this.remove(this.free(d))
  }
  remove(d: Draft): void {
    this.store.remove(d.id)
    rmSync(this.dir(d.id), { recursive: true, force: true })
    this.deps.emit({ type: 'card-draft', for: d.owner, draft: null })
  }

  // Drafts left alone for two weeks, and folders whose draft is no longer there.
  // Once a minute: a helper's draft left 'working' with nothing coming.
  settleLost(): void {
    for (const d of this.store.working()) settleLost(this, d)
  }

  sweep(now = Date.now()): void {
    this.settleLost()
    for (const d of this.store.olderThan(now - KEEP_MS)) if (!this.making.has(d.id) && !this.running.has(d.id)) this.remove(d)
    if (!existsSync(this.root())) return
    const kept = new Set(this.store.ids())
    for (const name of readdirSync(this.root())) if (!kept.has(name)) rmSync(this.dir(name), { recursive: true, force: true })
  }

  // Each file read: a text is taken out once and kept beside it, not on every message.
  async given(person: Person, d: Draft): Promise<GivenFile[]> {
    const { docs } = this.deps
    const out: GivenFile[] = []
    for (const file of d.files) {
      try {
        const doc = file.docId ? (docs.need(), docs.docFor(person, file.docId)) : undefined
        const name = doc?.name ?? file.name
        const kind = docKind(name)!
        if (kind === 'image') {
          const data = doc ? docs.bytes(doc) : readFileSync(this.path(d.id, file))
          const mime = typeOfImage(data) // what it is, whatever its name says: a model refuses one named wrong
          if (!mime || !IMAGE_MIMES.includes(mime) || data.length > MAX_IMAGE_BYTES) {
            out.push({ file, name, image: 'unseen' })
            continue
          }
          if (doc) {
            mkdirSync(this.dir(d.id), { recursive: true, mode: 0o700 })
            writeFileSync(this.path(d.id, file), data, { mode: 0o600 })
          }
          out.push({ file, name, image: { path: this.path(d.id, file), mime } })
          continue
        }
        const cache = join(this.dir(d.id), `${file.id}.v${doc?.version ?? 0}.txt`)
        let text: string
        if (existsSync(cache)) text = readFileSync(cache, 'utf8')
        else {
          const data = doc ? docs.bytes(doc) : readFileSync(this.path(d.id, file))
          text = await docs.textOf(name, kind, data).catch((e: unknown) => docs.cleanError(e))
          // Dropped or taken off while it was read: nothing is left behind.
          if (this.store.byId(d.id)?.files.some((f) => f.id === file.id)) {
            mkdirSync(this.dir(d.id), { recursive: true, mode: 0o700 })
            writeFileSync(cache, text, { mode: 0o600 })
          }
        }
        out.push({ file, name, text })
      } catch {
        out.push({ file, name: file.name, text: L('core.cardDrafts.couldNotRead') })
      }
    }
    return out
  }

  apply(owner: string, draftId: string, change: DraftChange): boolean {
    const d = this.store.of(owner)
    if (!d || d.id !== draftId) return false
    if (change.card) {
      const card = merge(change.base, d.card, change.card)
      if (card) d.card = card
    }
    if (change.said) d.said.push(change.said)
    if (change.stand === null) delete d.stand
    else if (change.stand) d.stand = change.stand
    if (change.error === null) delete d.error
    else if (change.error) d.error = change.error
    if (change.conversationId) d.conversationId = change.conversationId
    if (change.threadId) d.threadId = change.threadId
    this.put(d)
    return true
  }

  // Puts the card together, or changes it as asked. What the person wrote is kept before anyone is asked.
  async ask(person: Person, p: { text?: string; today: string }): Promise<CardDraftState> {
    const d = this.free(this.open(person.id))
    if (this.running.has(d.id) || helperBusy(this, d)) throw new UserError(L('core.cardDrafts.stillWorking'))
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.today) || Number.isNaN(Date.parse(p.today))) throw new UserError(L('core.cardDrafts.couldNotPutTogether'))
    const words = typed(p.text, MAX_CARD_TEXT).trim()
    // The first words are the request itself; later ones are said in the conversation.
    if (words && !d.card && !d.said.length) d.text = words
    else if (words) d.said.push({ by: 'me', text: words, at: Date.now() })
    if (!d.text.trim() && !d.files.length && !d.said.length) throw new UserError(L('core.cards.writeSomethingFirst'))
    if (d.helper) {
      this.put(d)
      return askHelper(this, person, d, { ...(words ? { words } : {}), today: p.today })
    }
    d.stand = 'working'
    delete d.error
    this.running.add(d.id)
    try {
      this.put(d)
      const base = d.card
      if (!this.deps.ready()) return this.failed(d, L('core.cardDrafts.noModel'))
      const given = await this.given(person, d)
      const images = given.flatMap((g): TurnImage[] => (typeof g.image === 'object' ? [{ block: 0, ...g.image }] : []))
      const { db } = this.deps
      const out = await draftCard((system, prompt) => this.deps.llm(system, prompt, images), { text: d.text, ...(base ? { card: base } : {}), said: d.said }, {
        me: person,
        agents: this.agents(person),
        people: db.people(),
        epics: db.epics(person.id).filter((e) => e.state !== 'done'),
        given: given.map((g) => ({ name: g.name, ...(g.image ? { image: g.image === 'unseen' ? ('unseen' as const) : ('seen' as const) } : { text: g.text ?? '' }) })),
        today: p.today
      })
      const said: DraftSaid = { by: 'helper', text: out.say || (out.question ? '' : L('core.cardDrafts.ready')), at: Date.now(), ...(out.question ? { question: out.question, options: out.options ?? [] } : {}) }
      if (!this.apply(person.id, d.id, { card: out.card, base, said, stand: null, error: null })) throw gone()
      return this.view(this.store.of(person.id)!)
    } catch (e) {
      if (this.store.of(person.id)?.id !== d.id) throw gone()
      console.warn('[card-draft]', e instanceof Error ? e.message : e)
      return this.failed(d, L('core.cardDrafts.couldNotPutTogether'))
    } finally {
      this.running.delete(d.id)
    }
  }
  // Files already in the helper's thread.
  sent(owner: string, draftId: string, fileIds: string[], threadId: string): void {
    const d = this.store.of(owner)
    if (!d || d.id !== draftId || !fileIds.length) return
    for (const f of d.files) if (fileIds.includes(f.id)) f.sentIn = threadId
    this.store.save(d)
  }
  failed(d: Draft, error: string): CardDraftState {
    if (!this.apply(d.owner, d.id, { stand: 'failed', error })) throw gone()
    return this.view(this.store.of(d.owner)!)
  }

  // For each file, who on the card could not open it once the card exists. Agents work for the card's owner, in their DM
  // (agentMayFor with that one person), so they open the owner's personal folder; other people never do.
  check(person: Person): DraftUnread[] {
    const d = this.load(person.id)
    if (!d?.card || !d.files.length) return []
    const { db, docs } = this.deps
    const agentIds = [...new Set(d.card.subtasks.flatMap((s) => s.agentId ?? []))]
    const personIds = [...new Set(d.card.subtasks.flatMap((s) => (s.personId && s.personId !== person.id ? [s.personId] : [])))]
    if (!agentIds.length && !personIds.length) return []
    docs.need()
    const folders = docs.index.folders()
    const agents = db.agents()
    const people = db.people().filter((x) => personIds.includes(x.id))
    return d.files.flatMap((f): DraftUnread[] => {
      // The person's own go into their personal folder.
      if (!f.docId) return people.length ? [{ fileId: f.id, who: people.map((x) => x.id), canShare: true }] : []
      const doc = docs.index.doc(f.docId)
      if (!doc) return []
      const own = effectiveAccess(folders, doc.folderId).privateTo === person.id
      const who = [
        ...agents.filter((a) => agentIds.includes(a.id) && !agentMayFor(a, agents, person, folders, doc.folderId, 'read')).map((a) => a.id),
        ...people.filter((x) => !personMay(x, folders, doc.folderId, 'view')).map((x) => x.id)
      ]
      return who.length ? [{ fileId: f.id, who, canShare: own }] : []
    })
  }

  async make(person: Person, p: { start: boolean; share?: string[]; dueAt?: number }): Promise<Card> {
    const d = this.load(person.id)
    if (!d) throw gone()
    this.free(d)
    this.making.add(d.id)
    try {
      return await makeCard(this, person, d, p)
    } finally {
      this.making.delete(d.id)
    }
  }
}
