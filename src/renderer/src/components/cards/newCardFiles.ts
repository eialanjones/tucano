// What comes with the new card: pictures and files from the person, documents the team already has. Each is sent to
// the draft as soon as it is chosen, one after the other, with its own state and its own error.
import { useEffect, useRef, useState } from 'react'
import { L } from '../../../../shared/lang'
import type { DraftFile } from '../../../../shared/cards'
import type { Doc } from '../../../../shared/docs'
import { call } from '../../rpc'
import { toast } from '../../store'
import { refusalFor } from '../docs/upload'
import { said } from './actions'
import type { NewCardDraft } from './useNewCard'

const MAX_GIVEN = 8
const PICTURE = /\.(png|jpe?g|gif|webp)$/i

// What is seen of each file of the draft, kept while the app is open.
const previews = new Map<string, string>()
// The bytes of what was sent from here: the core only gives pictures back.
const sent = new Map<string, string>()
export const canCarry = (f: DraftFile): boolean => !!f.docId || f.kind === 'image' || sent.has(f.id)
export const bytesOf = async (f: DraftFile): Promise<string> => sent.get(f.id) ?? (await call('cardDraftFile', { fileId: f.id })).data
let uploads: Promise<unknown> = Promise.resolve()
let last = 0

const readUrl = (f: File): Promise<string> =>
  new Promise((done, fail) => {
    const r = new FileReader()
    r.onload = () => done(String(r.result))
    r.onerror = () => fail(r.error ?? new Error('read'))
    r.readAsDataURL(f)
  })

interface Sending {
  key: number
  name: string
  url?: string
  file?: File // from the person, read when its turn to go comes
  data?: string // base64
  docId?: string
  error?: string
  off?: boolean // taken off while it was going up
}
export interface Given {
  key: string
  name: string
  url?: string // a picture, to be seen
  sending?: boolean
  error?: string
  remove: () => void
  retry?: () => void
}

export function useFiles(d: NewCardDraft): { list: Given[]; docIds: string[]; over: boolean; setOver: (on: boolean) => void; sending: boolean; addFiles: (files: File[]) => void; addDoc: (doc: Doc) => void; ready: () => Promise<boolean> } {
  const [pending, setPending] = useState<Sending[]>([])
  const [over, setOver] = useState(false)
  const [, setSeen] = useState(0) // a preview arrived
  const all = useRef<Sending[]>([])
  const draft = useRef(d)
  draft.current = d
  const here = useRef(true)
  useEffect(() => ((here.current = true), () => void (here.current = false)), [])
  const show = (): void => setPending([...all.current])
  const forget = (s: Sending): void => {
    all.current = all.current.filter((x) => x !== s)
    show()
  }

  const detach = (fileId: string): void => {
    void call('cardDraftDetach', { fileId }).then(
      (state) => draft.current.receive(state),
      (e) => draft.current.setError(said(e, L('ui.cards.couldntDoThat')))
    )
  }
  const send = (s: Sending): void => {
    uploads = uploads.then(async () => {
      if (s.off) return
      try {
        if (s.file && !s.data) {
          const read = await readUrl(s.file)
          s.data = read.split(',')[1] ?? ''
          if (PICTURE.test(s.name)) s.url = read
          show()
        }
        await draft.current.open()
        const had = new Set(draft.current.now().draft?.files.map((f) => f.id))
        const state = await call('cardDraftAttach', s.docId ? { docId: s.docId } : { name: s.name, data: s.data! })
        const made = state.files.find((f) => !had.has(f.id) && (s.docId ? f.docId === s.docId : true))
        if (made && s.url) previews.set(made.id, s.url)
        if (made && s.data) sent.set(made.id, s.data)
        draft.current.receive(state)
        forget(s)
        if (s.off && made) detach(made.id)
      } catch (e) {
        s.error = said(e, L('ui.newCard.couldntAttach', { name: s.name }))
        show()
        // With the window closed there is no tile to say it on.
        if (!here.current) toast(L('ui.newCard.couldntAttach', { name: s.name }))
      }
    })
  }
  const count = (): number => (draft.current.now().draft?.files.length ?? 0) + all.current.length
  const add = (s: Omit<Sending, 'key'>): void => {
    if (count() >= MAX_GIVEN) return void toast(L('ui.newCard.tooManyFiles', { n: MAX_GIVEN }))
    const item = { ...s, key: ++last }
    all.current.push(item)
    show()
    send(item)
  }
  const addFiles = (files: File[]): void => {
    draft.current.setError(files.flatMap((f) => refusalFor(f) ?? []).join(' '))
    for (const f of files.filter((x) => !refusalFor(x))) add({ name: f.name, file: f })
  }
  // Waits for what is still going up; false, with why on screen, when one of them didn't.
  const ready = async (): Promise<boolean> => {
    let waited: Promise<unknown>
    do await (waited = uploads)
    while (waited !== uploads)
    const failed = all.current.find((s) => s.error)
    if (failed) draft.current.setError(L('ui.newCard.fileNotSent', { name: failed.name }))
    return !failed
  }

  const files = d.draft?.files ?? []
  const missing = files.filter((f) => !previews.has(f.id) && (f.kind === 'image' || (f.kind === 'file' && PICTURE.test(f.name))))
  useEffect(() => {
    for (const f of missing) {
      previews.set(f.id, '') // asked for once
      void call('cardDraftFile', { fileId: f.id }).then(
        (p) => (previews.set(f.id, `data:${p.mime};base64,${p.data}`), setSeen((n) => n + 1)),
        () => {} // shown as a plain file
      )
    }
  }, [missing.map((f) => f.id).join()])

  const list: Given[] = [
    ...files.map((f): Given => ({ key: f.id, name: f.name, ...(previews.get(f.id) ? { url: previews.get(f.id)! } : {}), remove: () => detach(f.id) })),
    ...pending.map(
      (s): Given => ({
        key: `p${s.key}`,
        name: s.name,
        ...(s.url ? { url: s.url } : {}),
        ...(s.error ? { error: s.error, retry: () => (delete s.error, show(), send(s)) } : { sending: true }),
        remove: () => ((s.off = true), forget(s))
      })
    )
  ]
  return { list, docIds: [...files.flatMap((f) => f.docId ?? []), ...pending.flatMap((s) => s.docId ?? [])], over, setOver, sending: pending.some((s) => !s.error), addFiles, addDoc: (doc) => add({ name: doc.name, docId: doc.id }), ready }
}
