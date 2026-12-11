// Silencing one agent or one conversation, from the menus that already list what you can do with it,
// and the small mark that says "muted" on its row.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { toast } from '../../store'
import { ContextMenu, type MenuItem, type MenuState } from '../Dialogs'
import { Icon } from '../ui'
import { setMute, useMuted } from './attention-data'

// The menu rows. `muted`: the set from useMuted(false). `name`: what the toast calls it.
export function muteItems(kind: 'agent' | 'conversation', id: string, name: string, muted: Set<string>): MenuItem[] {
  const say = (text: string) => (ok: boolean): void => {
    if (ok) toast(text)
  }
  if (muted.has(`${kind}:${id}`)) return [{ label: L('ui.attention.muteMenu.turnNoticesBackOn'), icon: 'bell', onClick: () => void setMute(kind, id, null).then(say(L('ui.attention.muteMenu.noticesFromNameAreBackOn', { name }))) }]
  return [
    { label: L('ui.attention.muteMenu.muteFor1Hour'), icon: 'bell-off', onClick: () => void setMute(kind, id, '1h').then(say(L('ui.attention.muteMenu.nameMutedFor1Hour', { name }))) },
    { label: L('ui.attention.muteMenu.muteUntilTomorrow'), icon: 'bell-off', onClick: () => void setMute(kind, id, 'tomorrow').then(say(L('ui.attention.muteMenu.nameMutedUntilTomorrow', { name }))) },
    { label: L('ui.attention.muteMenu.muteUntilITurnItBackOn'), icon: 'bell-off', onClick: () => void setMute(kind, id, 'forever').then(say(L('ui.attention.muteMenu.nameMutedUntilYouTurnItBack', { name }))) }
  ]
}

export function MutedMark({ kind, id }: { kind: 'agent' | 'conversation'; id: string }): ReactNode {
  const muted = useMuted(false)
  if (!muted.has(`${kind}:${id}`)) return null
  return (
    <span className="att-muted" title={L('ui.attention.muteMenu.noticesMuted')}>
      <Icon name="bell-off" size={12} />
    </span>
  )
}

// The conversation header's bell: opens the same mute choices under it.
export function MuteButton({ conversationId, name }: { conversationId: string; name: string }): ReactNode {
  const muted = useMuted()
  const [menu, setMenu] = useState<MenuState>(null)
  const on = muted.has(`conversation:${conversationId}`)
  const label = on ? L('ui.attention.muteMenu.noticesMutedTapToTurnBack') : L('ui.attention.muteMenu.muteNoticesFromThisConversation')
  return (
    <>
      <button
        className={`icon-btn ${on ? 'is-active' : ''}`}
        title={label}
        aria-label={label}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          setMenu({ x: r.left, y: r.bottom + 4, items: muteItems('conversation', conversationId, name, muted) })
        }}
      >
        <Icon name={on ? 'bell-off' : 'bell'} size={16} />
      </button>
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
    </>
  )
}
