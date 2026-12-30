// "Por que recebi isto?": the reasons in a short list, and two ways to get less of it.
import { useEffect, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { typeLabel, type Level } from '../../../../shared/attention'
import { flowOn } from '../../../../shared/types'
import type { Result } from '../../../../shared/rpc'
import { call } from '../../rpc'
import { agentById, toast, useStore } from '../../store'
import { Modal } from '../Modal'
import { setMute, setTypeLevel, type PrefsInfo } from './attention-data'
import { NEVER_OFF, noticeLabel } from './AttentionTypes'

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
  const flow = useStore((s) => flowOn(s.settings))
  const t = why?.notice.type
  const quietOnly = !!t && NEVER_OFF.includes(t)
  // What this kind was before, so "Desfazer" can put it back (undefined: what the mode says).
  const lessOfThis = async (): Promise<void> => {
    if (!t || !info) return
    const before = info.prefs.types?.[t]
    const level: Level = quietOnly ? 'quiet' : 'off'
    if (!(await setTypeLevel(t, level))) return
    toast(quietOnly ? L('ui.attention.noticeWhy.typelabelNowArrivesQuietly', { typeLabel: noticeLabel(t, flow) }) : L('ui.attention.noticeWhy.noticesOfThisKindAreOff'), {
      label: L('ui.attention.noticeWhy.undo'),
      run: () => void setTypeLevel(t, before)
    })
    onClose()
  }
  const mute = async (): Promise<void> => {
    if (!why?.notice.agentId) return
    if (await setMute('agent', why.notice.agentId, '1h')) toast(L('ui.attention.noticeWhy.agentIsMutedFor1Hour', { name: agent?.name, hasName: agent?.name != null }))
    onClose()
  }
  return (
    <Modal usage="notice_why" title={L('ui.attention.noticeWhy.whyDidIGetThis')} onClose={onClose}>
      {failed ? (
        <div className="att-error">
          <p>{L('ui.attention.noticeWhy.iCouldntReadThis')}</p>
          <button className="btn btn--sm" onClick={load}>
            {L('ui.attention.noticeWhy.tryAgain')}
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
              <li key={i}>{t && i === 0 ? w.replace(typeLabel(t), noticeLabel(t, flow)) : w}</li>
            ))}
          </ul>
          <div className="att-actions">
            {!info && infoFailed ? (
              <div className="att-error">
                <p>{L('ui.attention.noticeWhy.couldntLoad')}</p>
                <button className="btn btn--sm" onClick={loadInfo}>
                  {L('ui.attention.noticeWhy.tryAgain')}
                </button>
              </div>
            ) : (
              <button className="btn btn--sm" disabled={!info} onClick={() => void lessOfThis()}>
                {quietOnly ? L('ui.attention.noticeWhy.getThisQuietly') : L('ui.attention.noticeWhy.stopNotifyingThisKind')}
              </button>
            )}
            {why.notice.agentId && (
              <button className="btn btn--sm" onClick={() => void mute()}>
                {L('ui.attention.noticeWhy.muteTheAgentFor1Hour', { name: agent?.name, hasName: agent?.name != null })}
              </button>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
