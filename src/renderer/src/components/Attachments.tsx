// What a message can carry besides its text: images and files, picked, pasted or dropped. The
// conversation's composer and the Team page's ask box share it, so both take the same things.
import { L } from '../../../shared/lang'
import { withMessage } from '../../../shared/attach'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type SetStateAction, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IMAGE_MIMES, MAX_FILE_BYTES, MAX_FILES_PER_MESSAGE, MAX_IMAGES_PER_MESSAGE, type FileUpload, type ImageUpload } from '../../../shared/types'
import { isVideoName, type VideoUpload } from '../../../shared/video'
import { amAdmin, getState } from '../store'
import { bytes } from './FileViewer'
import { Icon } from './ui'
import { openSettingsAt, prepareVideo, videoLimit, type VideoChip, type VideoNote } from './VideoAttach'

// Images go to the models as they are when small; big ones are scaled down
// (longest side MAX_SIDE) and re-encoded, so any screenshot or photo fits.
export const MAX_SIDE = 2000
export const MAX_RAW = 3_700_000 // base64 under the models' 5 MB

// An image (with what shows it) or, in the app, any other file: `url` empty, its text goes to the agents.
// A video has `video` too: it is no file whose text goes along, but one the core reads from where it is.
export type Attached = ImageUpload & { url: string; size?: number; video?: VideoChip }
export const isFile = (a: Attached): boolean => !a.url && !a.video

export const dataUrlOf = (blob: Blob): Promise<string> =>
  new Promise((ok, fail) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result))
    r.onerror = () => fail(r.error)
    r.readAsDataURL(blob)
  })

export async function prepareFile(file: File): Promise<Attached | string> {
  if (file.size === 0) return L('ui.attachments.nameIsEmpty', { name: file.name })
  if (file.size > MAX_FILE_BYTES) return L('ui.attachments.nameIsOverMaxfilebytesMb', { name: file.name, maxFileBytes: MAX_FILE_BYTES / 1024 / 1024 })
  try {
    const url = await dataUrlOf(file)
    return { name: file.name || L('ui.attachments.file'), mime: file.type || 'application/octet-stream', data: url.slice(url.indexOf(',') + 1), url: '', size: file.size }
  } catch {
    return L('ui.attachments.nameCouldntBeOpened', { name: file.name })
  }
}

export async function prepareImage(file: File): Promise<Attached | string> {
  if (!file.type.startsWith('image/')) return L('ui.attachments.nameIsntAnImage', { name: file.name })
  try {
    const src = await dataUrlOf(file) // the page's CSP takes data: images, not blob:
    const img = new Image()
    img.src = src
    await img.decode()
    const side = Math.max(img.naturalWidth, img.naturalHeight)
    let blob: Blob = file
    if (!IMAGE_MIMES.includes(file.type) || side > MAX_SIDE || file.size > MAX_RAW) {
      const k = Math.min(1, MAX_SIDE / side)
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(img.naturalWidth * k)
      canvas.height = Math.round(img.naturalHeight * k)
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
      const encode = (type: string, q?: number): Promise<Blob | null> => new Promise((ok) => canvas.toBlob(ok, type, q))
      blob = (file.type === 'image/png' && (await encode('image/png'))) || file
      if (blob === file || blob.size > MAX_RAW) blob = (await encode('image/jpeg', 0.88)) ?? file
    }
    if (blob.size > MAX_RAW) return L('ui.attachments.nameIsTooBig', { name: file.name })
    const url = blob === file ? src : await dataUrlOf(blob)
    return { name: file.name || L('ui.attachments.image'), mime: blob.type, data: url.slice(url.indexOf(',') + 1), url, size: blob.size }
  } catch {
    return L('ui.attachments.nameCouldntBeOpenedTrySaving', { name: file.name })
  }
}

// A phone or a tablet: focusing the message field there raises the keyboard over the
// conversation, so it only takes the focus when the person taps it.
export const touchScreen = (): boolean => typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches

// What a paste attaches. Copying text from a spreadsheet, a page or a document often brings a
// picture of it too: that pastes as the text, not as an image the person never meant to send.
// A file copied in Finder or Explorer comes with its name as the text, and still attaches.
export function pastedFiles(files: File[], text: string, server: boolean): File[] {
  const usable = files.filter((f) => server || f.type.startsWith('image/') || isVideoName(f.name))
  const typed = text.trim()
  if (!usable.length || !typed) return usable
  const names = new Set(files.map((f) => f.name))
  return typed.split(/\r?\n/).every((line) => names.has(line.trim().split('/').pop() ?? '')) ? usable : []
}

// What goes to sendMessage: pictures as they are, files by name and content.
export function uploadsOf(items: Attached[]): { images: ImageUpload[]; files: FileUpload[]; videos: VideoUpload[] } {
  return {
    images: items.filter((a) => a.url).map(({ name, mime, data }) => ({ name, mime, data })),
    files: items.filter(isFile).map(({ name, data }) => ({ name, data })),
    // Only a video the core can already read: one still going up waits (the send button does too).
    videos: items.flatMap((a) => (a.video?.upload ? [a.video.upload] : []))
  }
}

// A draft owns outstanding reads, uploads and the send acknowledgement. Keeping these together
// lets a completion update its original conversation even after the field has been unmounted.
// A video is a chip of its own: it shows the moment it is picked and holds the send until it is up.
type DraftState = { text: string; items: Attached[]; pending: number; note: string; sending: boolean; videoNote: VideoNote | null }
const empty = (): DraftState => ({ text: '', items: [], pending: 0, note: '', sending: false, videoNote: null })
const videoGoing = (items: Attached[]): boolean => items.some((a) => a.video && !a.video.upload)
export class MessageDraft {
  private state = empty()
  private listeners = new Set<() => void>()
  private videoId = 0
  read = (): DraftState => this.state
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private update(patch: Partial<DraftState>): void {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((fn) => fn())
  }
  setText = (text: SetStateAction<string>): void => this.update({ text: typeof text === 'function' ? text(this.state.text) : text })
  setItems = (items: SetStateAction<Attached[]>): void => this.update({ items: typeof items === 'function' ? items(this.state.items) : items })
  // Clearing the note clears the video's too: both are about what's in the field now.
  setNote = (note: string): void => this.update(note ? { note } : { note, videoNote: null })
  dismissVideoNote = (): void => this.update({ videoNote: null })

  async send(deliver: (text: string, uploads: ReturnType<typeof uploadsOf>) => Promise<boolean>): Promise<boolean> {
    const { text, items, pending, sending } = this.state
    if (pending || sending || videoGoing(items) || (!text.trim() && !items.length)) return false
    this.update({ sending: true })
    try {
      if (!(await deliver(text, uploadsOf(items)))) return false
      // Preserve edits made while the acknowledgement was in flight.
      this.update({
        text: this.state.text === text ? '' : this.state.text,
        items: this.state.items.filter((a) => !items.includes(a)),
        ...(this.state.pending ? {} : { note: '', videoNote: null })
      })
      return true
    } finally {
      this.update({ sending: false })
    }
  }

  // The chip appears the moment the file is picked; the limits are checked first, so a refused video
  // never shows as one. A second video takes the first one's place, as the last one picked does.
  private async addVideo(file: File, more: boolean): Promise<void> {
    const ctx = { gemini: !!getState().settings.videoGemini, admin: amAdmin(getState()), server: !!window.tucano?.upload }
    const refused = videoLimit(file, ctx)
    if (refused) return this.update({ videoNote: refused })
    const id = ++this.videoId
    const name = file.name || L('ui.attachments.video2')
    const chip: Attached = { name, mime: file.type || 'video/mp4', data: '', url: '', size: file.size, video: { id, name, upload: null, ...(ctx.server ? { pct: 0 } : {}) } }
    const replaced = more || this.state.items.some((a) => a.video)
    this.update({
      videoNote: replaced ? { text: L('ui.attachments.oneVideoPerMessageIKeptThe'), connect: false } : null,
      items: [...this.state.items.filter((a) => !a.video), chip]
    })
    const done = await prepareVideo(file, { ...ctx, onProgress: (pct) => this.setItems((cur) => cur.map((a) => (a.video?.id === id ? { ...a, video: { ...a.video, pct } } : a))) })
    if (this.videoId !== id) return // replaced by another video while this one went up
    if ('note' in done) {
      // A chip the person already took off has nothing for its error to be about: no note for it.
      const shown = this.state.items.some((a) => a.video?.id === id)
      this.update({ items: this.state.items.filter((a) => a.video?.id !== id), ...(shown ? { videoNote: done.note } : {}) })
      return
    }
    this.setItems((cur) => cur.map((a) => (a.video?.id === id ? { ...a, video: { ...a.video, upload: done.upload, pct: undefined } } : a)))
  }

  async add(picked: File[], upload?: Window['tucano']['upload']): Promise<void> {
    const videos = picked.filter((f) => isVideoName(f.name))
    const files = picked.filter((f) => !isVideoName(f.name))
    if (videos.length) void this.addVideo(videos.at(-1)!, videos.length > 1)
    if (!files.length) return
    this.update({ pending: this.state.pending + 1, ...(this.state.pending ? {} : { note: '' }) })
    const errors: string[] = []
    try {
      // Avoid reading an entire multi-file drop into memory when only a few can fit.
      const fits = upload ? withMessage(files.map((f) => ({ size: f.type.startsWith('image/') ? 0 : f.size, type: f.type }))) : undefined
      const prepared = await Promise.all(files.map(async (file, i) => {
        if (file.type.startsWith('image/')) return prepareImage(file)
        if (fits && !fits[i]) return null
        return prepareFile(file)
      }))
      // Commit the reservation before awaiting any upload. Another batch sees the new total.
      const items = [...this.state.items]
      let bytes = items.reduce((sum, item) => sum + (item.size ?? Math.ceil(item.data.length * 3 / 4)), 0)
      const remote: File[] = []
      for (const [i, item] of prepared.entries()) {
        if (typeof item === 'string') { errors.push(item); continue }
        const size = item?.size ?? files[i]!.size
        if (!item || (upload && !withMessage([{ size, type: files[i]!.type }], bytes)[0])) {
          remote.push(files[i]!)
          continue
        }
        const count = items.filter((a) => !a.video && isFile(a) === isFile(item)).length
        if (isFile(item) && count >= MAX_FILES_PER_MESSAGE) errors.push(L('ui.attachments.upToMaxfilespermessageFiles', { maxFilesPerMessage: MAX_FILES_PER_MESSAGE }))
        else if (!isFile(item) && count >= MAX_IMAGES_PER_MESSAGE) errors.push(L('ui.attachments.upToMaximagespermessageImages', { maxImagesPerMessage: MAX_IMAGES_PER_MESSAGE }))
        else { items.push(item); bytes += size }
      }
      this.setItems(items)
      if (upload && remote.length) {
        const sent = await Promise.allSettled(remote.map(async (f) => upload(f, 'message')))
        const lines: string[] = []
        for (const r of sent) {
          if (r.status === 'fulfilled') lines.push(L('ui.attachments.fileSentP', { p: r.value }))
          else errors.push(r.reason instanceof Error ? r.reason.message : String(r.reason))
        }
        if (lines.length) this.setText((text) => [...(text.trim() ? [text.trimEnd()] : []), ...lines].join('\n'))
      }
    } finally {
      this.update({ pending: this.state.pending - 1, note: [this.state.note, ...new Set(errors)].filter(Boolean).join(' ') })
    }
  }
}

export function useAttachments(focus: () => void, draft: MessageDraft) {
  const state = useSyncExternalStore(draft.subscribe, draft.read, draft.read)
  const active = useRef(draft)
  active.current = draft
  const add = useCallback(async (files: File[]): Promise<void> => {
    await draft.add(files, window.tucano?.upload)
    if (active.current === draft) focus()
  }, [draft, focus])
  return {
    ...state, note: state.pending ? L('ui.attachments.preparing') : state.note,
    setText: draft.setText, setItems: draft.setItems, setNote: draft.setNote, add,
    // Sending waits for a video still going up.
    uploading: state.pending > 0 || state.sending || videoGoing(state.items),
    videoNote: state.videoNote, dismissVideoNote: draft.dismissVideoNote
  }
}

// Why a video wasn't taken (too big, one at a time), over the field: it can be put away, it has at
// most one button, and it never keeps the text from being sent.
export function VideoNoteLine({ note, onDismiss }: { note: VideoNote | null; onDismiss: () => void }): ReactNode {
  if (!note) return null
  return (
    <div className="video-note" role="status" aria-live="polite">
      <span className="video-note__text">{note.text}</span>
      {note.connect && (
        <button type="button" className="btn btn--sm" onClick={() => (onDismiss(), openSettingsAt('app-video'))}>
          {L('ui.attachments.connectGemini')}
        </button>
      )}
      <button type="button" className="icon-btn" title={L('ui.attachments.closeThisNote')} aria-label={L('ui.attachments.closeThisNote')} onClick={onDismiss}>
        <Icon name="x" size={12} />
      </button>
    </div>
  )
}

// A file dragged over the window shows the overlay, and one dropped where `claim` says comes to
// `onFiles` (anywhere else it's only kept from opening in place of the app). True while dragging.
export function useFileDrop(claim: (e: DragEvent) => boolean, onFiles: (files: File[]) => void): boolean {
  const [dragging, setDragging] = useState(false)
  const latest = useRef({ claim, onFiles })
  latest.current = { claim, onFiles }
  useEffect(() => {
    let depth = 0
    const files = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent): void => {
      if (!files(e)) return
      depth++
      setDragging(true)
    }
    const over = (e: DragEvent): void => {
      if (files(e)) e.preventDefault()
    }
    const leave = (e: DragEvent): void => {
      if (files(e) && --depth <= 0) (depth = 0), setDragging(false)
    }
    const drop = (e: DragEvent): void => {
      if (!files(e)) return
      e.preventDefault()
      depth = 0
      setDragging(false)
      if (latest.current.claim(e)) latest.current.onFiles([...(e.dataTransfer?.files ?? [])])
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [])
  return dragging
}

// What covers the window while a file is dragged over it: where it goes, and who sees it.
export function DropOverlay({ who }: { who: string }): ReactNode {
  return createPortal(
    <div className="drop-overlay">
      <div className="drop-overlay__card">
        <Icon name="image" size={28} />
        <strong>{L('ui.attachments.dropToAttach')}</strong>
        <span className="muted">{who}</span>
      </div>
    </div>,
    document.body
  )
}

// The clip, and the system's file picker it opens.
export function AttachButton({ add }: { add: (files: File[]) => void }): ReactNode {
  const picker = useRef<HTMLInputElement>(null)
  return (
    <>
      <button type="button" className="icon-btn" title={L('ui.attachments.attachAFileOrAnImageOrDrag')} onClick={() => picker.current?.click()}>
        <Icon name="clip" size={15} />
      </button>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          add([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
    </>
  )
}

// The chips above a field: a picture with its thumbnail, a file with its name, each with a way to take it off.
export function AttachedList({ items, onRemove }: { items: Attached[]; onRemove: (index: number) => void }): ReactNode {
  if (!items.length) return null
  return (
    <div className="composer__images">
      {items.map((img, i) =>
        img.video ? (
          <div key={i} className="composer__file composer__video" title={img.name}>
            <Icon name="play" size={13} />
            <span className="composer__file-name">{img.name}</span>
            {img.video.upload ? (
              <span className="composer__video-size">{bytes(img.size ?? 0)}</span>
            ) : (
              <>
                <span className="sr-only" role="status" aria-live="polite">{L('ui.attachments.sendingVideo')}</span>
                <span className="composer__video-size" aria-hidden>
                  {img.video.pct === undefined ? L('ui.attachments.reading') : L('ui.attachments.sendingVideoPct', { pct: img.video.pct })}
                </span>
                <span className="composer__video-bar" role="progressbar" aria-label={L('ui.attachments.sendingVideo2')} aria-valuemin={0} aria-valuemax={100} {...(img.video.pct === undefined ? {} : { 'aria-valuenow': img.video.pct })}>
                  <i style={{ width: `${img.video.pct ?? 100}%` }} className={img.video.pct === undefined ? 'is-indeterminate' : ''} />
                </span>
              </>
            )}
            <button type="button" className="composer__file-x" title={L('ui.attachments.remove')} aria-label={L('ui.attachments.remove')} onClick={() => onRemove(i)}>
              <Icon name="x" size={11} />
            </button>
          </div>
        ) : isFile(img) ? (
          <div key={i} className="composer__file" title={img.name}>
            {img.mime.startsWith('video/') ? (
              <span className="composer__file-glyph" role="img" aria-label={L('ui.attachments.video')}><Icon name="play" size={13} /></span>
            ) : (
              <Icon name="clip" size={13} />
            )}
            <span className="composer__file-name">{img.name}</span>
            <button type="button" className="composer__file-x" title={L('ui.attachments.remove')} onClick={() => onRemove(i)}>
              <Icon name="x" size={11} />
            </button>
          </div>
        ) : (
          <div key={i} className="composer__image" title={img.name}>
            <img src={img.url} alt={img.name} />
            <button type="button" className="composer__image-x" title={L('ui.attachments.remove')} onClick={() => onRemove(i)}>
              <Icon name="x" size={11} />
            </button>
          </div>
        )
      )}
    </div>
  )
}
