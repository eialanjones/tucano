// Settings › Avisos: "Quando o Tucano deve chamar você?". Three pacotes first, one tap each; everything
// else is a closed row that opens in place. Each change shows at once and says "Salvo".
import { useEffect, useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import type { Preset } from '../../../../shared/attention'
import { savePrefs, useAttention, useSavedFlash, whatIf, type WhatIf } from './attention-data'
import { AgentsRow, BatchRow, ChannelsRow, DigestRow, EscalateRow, MutesRow, PresenceRow, QuietRow, RecentRow } from './AttentionRows'
import { AttentionSuggestions } from './AttentionSuggestions'
import { AttentionTypes } from './AttentionTypes'
import { AttentionError, AttentionSkeleton, Fold } from './attention-parts'
import { NoticeWhy } from './NoticeWhy'

export const PRESET_CARDS = (): { id: Preset; title: string; text: string; tip?: string }[] => [
  { id: 'needs_me', title: L('Só o que precisa de mim', 'Only what needs me'), text: L('Aprovações, perguntas, entregas para conferir e o que deu errado.', 'Approvals, questions, deliveries to check and what went wrong.'), tip: L('Recomendado', 'Recommended') },
  { id: 'everything', title: L('Tudo', 'Everything'), text: L('Cada resposta de cada agente chama você.', 'Every reply from every agent calls you.') },
  { id: 'focus', title: L('Foco', 'Focus'), text: L('Só aprovação de risco, perguntas e quando um agente chamar você.', 'Only risky approvals, questions and when an agent calls you.') }
]

function WhatIfLine({ shown, what, changes }: { shown: Preset; what: WhatIf | null; changes: string }): ReactNode {
  // Asked again when the pacote shown, or the one-by-one choices it is laid under, change.
  useEffect(() => whatIf(shown), [shown, changes])
  if (!what || what.preset !== shown) return <div className="att-whatif att-whatif--wait" aria-busy="true"><span className="att-skel att-skel--line" /></div>
  if (what.days < 7)
    return (
      <div className="att-whatif att-whatif--wait">
        <span>{L(`Juntando dados: ${Math.floor(what.days)} de 7 dias.`, `Gathering data: ${Math.floor(what.days)} of 7 days.`)}</span>
      </div>
    )
  const same = what.before === what.after
  return (
    <div className="att-whatif" aria-live="polite">
      <strong>{what.after.toLocaleString()}</strong>
      <span>{same ? L('avisos na última semana com este pacote.', 'notices in the last week with this mode.') : L(`avisos na última semana com este pacote, em vez de ${what.before.toLocaleString()}.`, `notices in the last week with this mode, instead of ${what.before.toLocaleString()}.`)}</span>
    </div>
  )
}

export function AttentionSettings({ test }: { test?: ReactNode }): ReactNode {
  const a = useAttention()
  const saved = useSavedFlash()
  const [hover, setHover] = useState<Preset | null>(null)
  const [why, setWhy] = useState<string | null>(null)
  if (a.error && !a.info) return <AttentionError onRetry={a.retry} />
  if (!a.info) return <AttentionSkeleton />
  const { info } = a
  const { prefs } = info
  const own = Object.keys(prefs.types ?? {}).length
  return (
    <div className="att">
      <div className="att-head">
        <div>
          <p className="att-title">{L('Quando o Tucano deve chamar você?', 'When should Tucano call you?')}</p>
          <p className="att-hint">{L('Escolha um pacote. Dá para ajustar depois.', 'Pick a mode. You can adjust later.')}</p>
        </div>
        <span className={`att-saved ${saved ? 'is-on' : ''}`} role="status" aria-live="polite">
          {saved ? L('Salvo', 'Saved') : ''}
        </span>
      </div>
      <div className="att-presets" role="group" aria-label={L('Pacotes de avisos', 'Notice modes')} onMouseLeave={() => setHover(null)}>
        {PRESET_CARDS().map((p) => (
          <button key={p.id} type="button" className="att-preset" aria-pressed={prefs.preset === p.id} onClick={() => void savePrefs({ preset: p.id })} onMouseEnter={() => setHover(p.id)} onFocus={() => setHover(p.id)} onBlur={() => setHover(null)}>
            {p.tip && <i>{p.tip}</i>}
            <b>{p.title}</b>
            <span>{p.text}</span>
          </button>
        ))}
      </div>
      <WhatIfLine shown={hover ?? prefs.preset} what={a.what} changes={JSON.stringify(prefs.types ?? {})} />
      {own > 0 && (
        <p className="att-own">
          {L(`Você mudou ${own} ${own === 1 ? 'tipo' : 'tipos'} de aviso um por um. Esses ajustes valem por cima do pacote.`, `You changed ${own} kind${own === 1 ? '' : 's'} of notice one by one. Those changes apply on top of the mode.`)}{' '}
          <button className="link" onClick={() => void savePrefs({ types: {} })}>
            {L('Limpar ajustes', 'Clear changes')}
          </button>
        </p>
      )}
      <AttentionSuggestions suggestions={a.suggestions} info={info} />
      <div className="att-rows">
        <QuietRow prefs={prefs} />
        <DigestRow prefs={prefs} />
        <BatchRow prefs={prefs} />
        <PresenceRow prefs={prefs} />
        <EscalateRow prefs={prefs} />
        <ChannelsRow info={info} test={test} />
        <AgentsRow prefs={prefs} />
        <MutesRow prefs={prefs} />
        <Fold label={L('Ajustar um por um', 'Adjust one by one')} sub={L('Para quem quer escolher cada tipo de aviso.', 'For those who want to choose each kind of notice.')}>
          <p className="note">{L('Chamar: som e aviso na tela. Quieto: chega sem som e fica na lista. Desligado: só dentro do app.', 'Call: sound and a notice on screen. Quiet: arrives with no sound and stays in the list. Off: only inside the app.')}</p>
          <AttentionTypes prefs={prefs} stats={a.stats} />
        </Fold>
        <RecentRow recent={a.recent} onWhy={setWhy} />
      </div>
      {why && <NoticeWhy id={why} onClose={() => setWhy(null)} />}
    </div>
  )
}
