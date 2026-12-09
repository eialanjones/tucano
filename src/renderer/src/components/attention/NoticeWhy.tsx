// "Por que recebi isto?": the reasons in a short list, and two ways to get less of it.
import { useEffect, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { typeLabel, type Level } from '../../../../shared/attention'
import type { Result } from '../../../../shared/rpc'
import { call } from '../../rpc'
import { agentById, toast, useStore } from '../../store'
import { Modal } from '../Modal'
import { setMute, setTypeLevel, type PrefsInfo } from './attention-data'
import { NEVER_OFF } from './AttentionTypes'

type Why = Result<'noticeWhy'>

export function NoticeWhy({ id, onClose }: { id: string; onClose: () => void }): ReactNode {
  const [why, setWhy] = useState<Why | null>(null)
  const [failed, setFailed] = useState(false)
  const [info, setInfo] = useState<PrefsInfo | null>(null)
  const [infoFailed, setInfoFailed] = useState(false)
  const agent = useStore((s) => (why?.notice.agentId ? agentById(s, why.notice.agentId) : undefined))
  const load = (): void => {
    setFailed(false)
    call('noticeWhy', { id }).then(setWhy, () => setFailed(true))
  }
  const loadInfo = (): void => {
    setInfoFailed(false)
    call('attentionPrefs').then(setInfo, () => setInfoFailed(true))
  }
  useEffect(load, [id])
  useEffect(loadInfo, [])
  const t = why?.notice.type
  const quietOnly = !!t && NEVER_OFF.includes(t)
  // What this kind was before, so "Desfazer" can put it back (undefined: what the mode says).
  const lessOfThis = async (): Promise<void> => {
    if (!t || !info) return
    const before = info.prefs.types?.[t]
    const level: Level = quietOnly ? 'quiet' : 'off'
    if (!(await setTypeLevel(t, level))) return
    toast(quietOnly ? L(`${typeLabel(t)} agora chega quieto.`, `${typeLabel(t)} now arrives quietly.`) : L('Avisos deste tipo desligados.', 'Notices of this kind are off.'), {
      label: L('Desfazer', 'Undo'),
      run: () => void setTypeLevel(t, before)
    })
    onClose()
  }
  const mute = async (): Promise<void> => {
    if (!why?.notice.agentId) return
    if (await setMute('agent', why.notice.agentId, '1h')) toast(L(`${agent?.name ?? 'O agente'} fica em silêncio por 1 hora.`, `${agent?.name ?? 'The agent'} is muted for 1 hour.`))
    onClose()
  }
  return (
    <Modal title={L('Por que recebi isto?', 'Why did I get this?')} onClose={onClose}>
      {failed ? (
        <div className="att-error">
          <p>{L('Não consegui ler isto.', "I couldn't read this.")}</p>
          <button className="btn btn--sm" onClick={load}>
            {L('Tentar de novo', 'Try again')}
          </button>
        </div>
      ) : !why ? (
        <div aria-busy="true">
          <div className="att-skel att-skel--line" />
          <div className="att-skel att-skel--line" />
        </div>
      ) : (
        <div className="att-why">
          <b>{why.notice.title}</b>
          <ul>
            {why.words.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
          <div className="att-actions">
            {!info && infoFailed ? (
              <div className="att-error">
                <p>{L('Não consegui carregar.', "Couldn't load.")}</p>
                <button className="btn btn--sm" onClick={loadInfo}>
                  {L('Tentar de novo', 'Try again')}
                </button>
              </div>
            ) : (
              <button className="btn btn--sm" disabled={!info} onClick={() => void lessOfThis()}>
                {quietOnly ? L('Receber isto sem som', 'Get this quietly') : L('Não avisar mais deste tipo', 'Stop notifying this kind')}
              </button>
            )}
            {why.notice.agentId && (
              <button className="btn btn--sm" onClick={() => void mute()}>
                {L(`Silenciar ${agent?.name ?? 'o agente'} por 1 hora`, `Mute ${agent?.name ?? 'the agent'} for 1 hour`)}
              </button>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
