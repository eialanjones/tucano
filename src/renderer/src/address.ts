// The screen in the page's address, for Tucano in a browser: a phone that puts the tab
// away reloads it when it comes back, and the page opens where it was, not on the first
// channel. "#/c/<id>", "#/agent/<id>", "#/wiki/page/<title>", "#/settings"… The desktop app
// has no address bar and keeps its screen in memory, so it doesn't use this.
import type { View } from './store'

type Simple = Extract<View['kind'], 'board' | 'approvals' | 'usage' | 'connectors' | 'memory' | 'routines' | 'skills' | 'report' | 'settings' | 'missions' | 'new-agent' | 'home' | 'pedidos' | 'feito' | 'arquivos' | 'conversas' | 'time' | 'pessoas' | 'apps'>
const SIMPLE: readonly Simple[] = ['board', 'approvals', 'usage', 'connectors', 'memory', 'routines', 'skills', 'report', 'settings', 'missions', 'new-agent', 'home', 'pedidos', 'feito', 'arquivos', 'conversas', 'time', 'pessoas', 'apps']
const WIKI_TABS = ['pages', 'pending', 'sources', 'review'] as const

const part = (s: string): string => encodeURIComponent(s)

// A place in the new board (components/flow). Always made here: two views of the same place are the same text, which is
// how the app knows a step from standing still.
export const boardAt = (p: { board?: string; tab?: 'epics' | 'plan'; epic?: string; card?: string }): View => ({
  kind: 'board',
  ...(p.board ? { board: p.board } : {}),
  ...(p.epic ? { tab: 'epics' } : p.tab ? { tab: p.tab } : {}),
  ...(p.epic ? { epic: p.epic } : {}),
  ...(p.card ? { card: p.card } : {})
})

// The address of a screen, or undefined for one that can't come back from a reload (the
// builder with the Tuca: its conversation lives only in this page).
// `flow`: the new board is on (src/shared/types.ts, flowOn): a board and an open card have an address too.
export function viewToHash(view: View, flow = false): string | undefined {
  switch (view.kind) {
    case 'conversation':
      return `#/c/${part(view.id)}`
    case 'app':
      return `#/app/${part(view.id)}`
    case 'agent':
      return `#/agent/${part(view.id)}${view.study ? '/study' : ''}`
    case 'wiki':
      if (view.source) return `#/wiki/source/${part(view.source)}`
      if (view.title) return `#/wiki/page/${part(view.title)}`
      if (view.tab) return `#/wiki/tab/${view.tab}`
      return '#/wiki'
    case 'documents':
      if (view.folder && view.doc) return `#/documents/${part(view.folder)}/${part(view.doc)}`
      return view.folder ? `#/documents/${part(view.folder)}` : '#/documents'
    case 'board':
      if (flow && view.card) return `#/board/card/${part(view.card)}`
      if (view.epic) return `#/board/epics/${part(view.epic)}`
      if (view.tab) return view.tab === 'plan' ? '#/board/plan' : '#/board/epics'
      return flow && view.board ? `#/board/b/${part(view.board)}` : '#/board'
    case 'store':
      return view.item ? `#/store/item/${part(view.item)}` : view.tab === 'teams' ? '#/store/teams' : view.tab === 'mine' ? '#/store/mine' : '#/store'
    case 'tuca':
    case 'decide':
    case 'espera':
    case 'pergunta':
      return undefined
    default:
      return `#/${view.kind}`
  }
}

// The screen an address names, or undefined (nothing, or a hash that isn't one of these,
// like a #wiki/… link in a message).
export function hashToView(hash: string, flow = false): View | undefined {
  if (!hash.startsWith('#/')) return undefined
  let parts: string[]
  try {
    parts = hash.slice(2).split('/').map(decodeURIComponent)
  } catch {
    return undefined
  }
  const [kind, a, ...rest] = parts
  const tail = [a, ...rest].filter((p) => p !== undefined).join('/')
  if (kind === 'c' && a) return { kind: 'conversation', id: a }
  if (kind === 'app' && a) return { kind: 'app', id: a }
  if (kind === 'agent' && a) return rest[0] === 'study' ? { kind: 'agent', id: a, study: true } : { kind: 'agent', id: a }
  if (kind === 'wiki') {
    if (!a) return { kind: 'wiki' }
    const value = rest.join('/')
    if (a === 'source' && value) return { kind: 'wiki', source: value }
    if (a === 'page' && value) return { kind: 'wiki', title: value }
    if (a === 'tab' && (WIKI_TABS as readonly string[]).includes(value)) return { kind: 'wiki', tab: value as (typeof WIKI_TABS)[number] }
    return { kind: 'wiki' }
  }
  if (kind === 'board' && a === 'epics') return rest[0] ? { kind: 'board', tab: 'epics', epic: rest[0] } : { kind: 'board', tab: 'epics' }
  if (flow && kind === 'board' && a === 'plan' && !rest[0]) return boardAt({ tab: 'plan' })
  if (flow && kind === 'board' && rest[0] && !rest[1]) {
    if (a === 'b') return boardAt({ board: rest[0] })
    if (a === 'card') return boardAt({ card: rest[0] })
  }
  if (!flow && kind === 'board' && a) return { kind: 'board' } // a place of the new board while it is off: the board there is
  if (kind === 'documents') {
    if (!a) return { kind: 'documents' }
    return rest[0] ? { kind: 'documents', folder: a, doc: rest[0] } : { kind: 'documents', folder: a }
  }
  if (kind === 'store') {
    if (a === 'item' && rest[0]) return { kind: 'store', item: rest[0] }
    return a === 'teams' ? { kind: 'store', tab: 'teams' } : a === 'mine' ? { kind: 'store', tab: 'mine' } : { kind: 'store' }
  }
  if ((SIMPLE as readonly string[]).includes(kind ?? '') && !tail) return { kind: kind as Simple }
  return undefined
}
