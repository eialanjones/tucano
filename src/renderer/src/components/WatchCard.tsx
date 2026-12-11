import { useState, type ReactNode } from 'react'
import { L } from '../../../shared/lang'
import { toast } from '../store'
import { Card, Field } from './Pages'

// Conectar um relógio (server only): the Apple Watch shows 6 digits and has no camera, so you type
// them here, signed in; the watch then gets a key of its own (src/server/pair-watch.ts).
export function WatchCard(): ReactNode {
  const [digits, setDigits] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ready = digits.length === 6
  const connect = (): void => {
    if (!ready || busy) return
    setBusy(true)
    setError('')
    void fetch('./pair/watch/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ short: digits }) })
      .then((r) => {
        if (r.ok) {
          setDigits('')
          toast(L('ui.watchCard.watchConnected'))
          return
        }
        setError(r.status === 410 ? L('ui.watchCard.thatCodeIsntGoodAnymoreAsk') : r.status === 429 ? L('ui.watchCard.tooManyTriesWaitALittle') : L('ui.watchCard.iCouldntConnectTryAgain'))
      })
      .catch(() => setError(L('ui.watchCard.iCouldntConnectTryAgain')))
      .finally(() => setBusy(false))
  }
  return (
    <Card title={L('ui.watchCard.connectAWatch')} lead={L('ui.watchCard.onTheAppleWatchOpenTucano')}>
      <Field label={L('ui.watchCard.watchCode')} error={error || null}>
        <div className="row">
          <input inputMode="numeric" autoComplete="off" maxLength={6} placeholder="000000" value={digits} onChange={(e) => (setDigits(e.target.value.replace(/\D/g, '').slice(0, 6)), setError(''))} onKeyDown={(e) => e.key === 'Enter' && connect()} />
          <button className="btn btn--primary btn--sm" disabled={!ready || busy} onClick={connect}>
            {L('ui.watchCard.connect')}
          </button>
        </div>
      </Field>
    </Card>
  )
}
