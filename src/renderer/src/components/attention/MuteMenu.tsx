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
  if (muted.has(`${kind}:${id}`)) return [{ label: L('Religar avisos', 'Turn notices back on'), icon: 'bell', onClick: () => void setMute(kind, id, null).then(say(L(`Avisos de ${name} ligados de novo.`, `Notices from ${name} are back on.`))) }]
  return [
    { label: L('Silenciar por 1 hora', 'Mute for 1 hour'), icon: 'bell-off', onClick: () => void setMute(kind, id, '1h').then(say(L(`${name} em silêncio por 1 hora.`, `${name} muted for 1 hour.`))) },
    { label: L('Silenciar até amanhã', 'Mute until tomorrow'), icon: 'bell-off', onClick: () => void setMute(kind, id, 'tomorrow').then(say(L(`${name} em silêncio até amanhã.`, `${name} muted until tomorrow.`))) },
    { label: L('Silenciar até eu religar', 'Mute until I turn it back on'), icon: 'bell-off', onClick: () => void setMute(kind, id, 'forever').then(say(L(`${name} em silêncio até você religar.`, `${name} muted until you turn it back on.`))) }
  ]
}

export function MutedMark({ kind, id }: { kind: 'agent' | 'conversation'; id: string }): ReactNode {
  const muted = useMuted(false)
  if (!muted.has(`${kind}:${id}`)) return null
  return (
    <span className="att-muted" title={L('Avisos silenciados', 'Notices muted')}>
      <Icon name="bell-off" size={12} />
    </span>
  )
}

// The conversation header's bell: opens the same mute choices under it.
export function MuteButton({ conversationId, name }: { conversationId: string; name: string }): ReactNode {
  const muted = useMuted()
  const [menu, setMenu] = useState<MenuState>(null)
  const on = muted.has(`conversation:${conversationId}`)
  const label = on ? L('Avisos silenciados. Toque para religar.', 'Notices muted. Tap to turn back on.') : L('Silenciar avisos desta conversa', 'Mute notices from this conversation')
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
