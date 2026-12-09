// The rows under the pacotes in Settings › Avisos. Each opens in place and saves on every change.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { activeMutes, levelLabel, typeLabel, type AgentLevel, type AttentionPrefs, type Channel, type NoticeRow, type NoticeType } from '../../../../shared/attention'
import { call } from '../../rpc'
import { useStore } from '../../store'
import { Select } from '../Select'
import { Toggle } from '../Pages'
import { ago } from '../ui'
import { savePrefs, setMute, type PrefsInfo } from './attention-data'
import { Check, Fold, Line, Seg } from './attention-parts'

const browserTz = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

// "America/Sao_Paulo" reads as "Sao Paulo (America)": the city with its spaces, the region in brackets.
// The value stays the zone's own name.
const zoneLabel = (zone: string): string => {
  const parts = zone.split('/')
  const city = (parts[parts.length - 1] ?? zone).replace(/_/g, ' ')
  return parts.length > 1 ? `${city} (${parts[0]})` : city
}

// The zones the browser knows, with the person's own added when the list lacks it.
function zones(current: string): { value: string; label: string }[] {
  const all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? []
  const list = all.includes(current) ? all : [current, ...all]
  return list.map((z) => ({ value: z, label: zoneLabel(z) }))
}

// What may pass during quiet hours: the things a person would still want to be woken for.
const MAY_PASS: NoticeType[] = ['approval_risk', 'approval', 'question', 'review_for_me', 'delivery_for_me', 'raised_hand', 'failed', 'direct_message']

function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }): ReactNode {
  return <input type="time" className="input input--short" aria-label={label} value={value} onChange={(e) => HHMM.test(e.target.value) && onChange(e.target.value)} />
}

export function QuietRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  const q = prefs.quiet
  const set = (patch: Partial<NonNullable<AttentionPrefs['quiet']>>): void => {
    if (q) void savePrefs({ quiet: { ...q, ...patch } })
  }
  return (
    <Fold label={L('Horário de silêncio', 'Quiet hours')} sub={L('Nesse horário, só passa o que você escolher.', 'During these hours only what you choose gets through.')} value={q ? `${q.from} ${L('às', 'to')} ${q.to}` : L('Desligado', 'Off')}>
      <Line label={L('Ligar o horário de silêncio', 'Turn quiet hours on')}>
        <Toggle on={!!q} label={L('Horário de silêncio', 'Quiet hours')} onChange={(on) => void savePrefs({ quiet: on ? { from: '22:00', to: '07:00', tz: browserTz(), allow: ['approval_risk'] } : null })} />
      </Line>
      {q && (
        <>
          <Line label={L('Começa às', 'Starts at')}>
            <TimeField label={L('Começa às', 'Starts at')} value={q.from} onChange={(from) => set({ from })} />
          </Line>
          <Line label={L('Termina às', 'Ends at')}>
            <TimeField label={L('Termina às', 'Ends at')} value={q.to} onChange={(to) => set({ to })} />
          </Line>
          <Line label={L('Fuso horário', 'Time zone')}>
            <Select options={zones(q.tz)} value={q.tz} searchable onChange={(tz) => tz && set({ tz })} />
          </Line>
          <div className="att-sub">{L('O que pode passar', 'What can get through')}</div>
          <div className="att-checks">
            {MAY_PASS.map((t) => (
              <Check key={t} label={typeLabel(t)} on={q.allow.includes(t)} onChange={(on) => set({ allow: on ? [...q.allow, t] : q.allow.filter((x) => x !== t) })} />
            ))}
          </div>
        </>
      )}
    </Fold>
  )
}

export function DigestRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  const d = prefs.digest
  return (
    <Fold label={L('Resumo do dia', 'Daily summary')} sub={L('Um aviso só com o que andou e o que espera você.', 'One notice with what moved and what waits on you.')} value={d ? L(`Todo dia às ${d.at}`, `Every day at ${d.at}`) : L('Desligado', 'Off')}>
      <Line label={L('Receber o resumo', 'Get the summary')}>
        <Toggle on={!!d} label={L('Resumo do dia', 'Daily summary')} onChange={(on) => void savePrefs({ digest: on ? { at: '18:00', tz: browserTz() } : null })} />
      </Line>
      {d && (
        <Line label={L('Horário', 'Time')}>
          <TimeField label={L('Horário do resumo', 'Summary time')} value={d.at} onChange={(at) => void savePrefs({ digest: { ...d, at } })} />
        </Line>
      )}
    </Fold>
  )
}

const BATCH = (): { value: string; label: string }[] => [
  { value: '0', label: L('Cada um', 'One by one') },
  { value: '30', label: L('30 min', '30 min') },
  { value: '60', label: L('1 hora', '1 hour') },
  { value: '120', label: L('2 horas', '2 hours') },
  { value: '240', label: L('4 horas', '4 hours') }
]

export function BatchRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  const now = BATCH().find((b) => b.value === String(prefs.batchMinutes))
  return (
    <Fold label={L('Juntar avisos calmos', 'Group calm notices')} sub={L('Em vez de um por um, um resumo a cada intervalo.', 'Instead of one by one, a roundup every so often.')} value={now?.label}>
      <Line label={L('Juntar a cada', 'Group every')}>
        <Select options={BATCH()} value={String(prefs.batchMinutes)} onChange={(v) => v && void savePrefs({ batchMinutes: Number(v) as AttentionPrefs['batchMinutes'] })} />
      </Line>
    </Fold>
  )
}

export function PresenceRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  return (
    <Fold label={L('Conversa aberta no computador', 'Conversation open on the computer')} value={prefs.presence ? L('Ligado', 'On') : L('Desligado', 'Off')}>
      <Line label={L('Se você já está lendo aqui, o relógio e o celular esperam 30 segundos.', 'If you are already reading here, the watch and the phone wait 30 seconds.')}>
        <Toggle on={prefs.presence} label={L('Conversa aberta no computador', 'Conversation open on the computer')} onChange={(presence) => void savePrefs({ presence })} />
      </Line>
    </Fold>
  )
}

export function EscalateRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  const opts: { value: `${AttentionPrefs['escalateHours']}`; label: string }[] = [
    { value: '0', label: L('Nunca', 'Never') },
    { value: '2', label: '2 h' },
    { value: '4', label: '4 h' },
    { value: '8', label: '8 h' }
  ]
  const now = opts.find((o) => o.value === String(prefs.escalateHours))
  return (
    <Fold label={L('Avisar de novo se eu não responder', "Remind me if I don't answer")} sub={L('Uma vez só, se algo seguir esperando você.', 'Once, if something keeps waiting on you.')} value={now?.label}>
      <Line label={L('Esperar antes de avisar de novo', 'Wait before reminding')}>
        <Seg label={L('Avisar de novo', 'Remind me')} value={String(prefs.escalateHours) as `${AttentionPrefs['escalateHours']}`} options={opts} onChange={(v) => void savePrefs({ escalateHours: Number(v) as AttentionPrefs['escalateHours'] })} />
      </Line>
    </Fold>
  )
}

const CHANNELS = (): { id: Channel; label: string; missing: string }[] => [
  { id: 'desktop', label: L('Computador', 'Computer'), missing: L('Só funciona no app do computador.', 'Only works in the desktop app.') },
  { id: 'phone', label: L('Celular', 'Phone'), missing: L('Conecte o celular em Celular e Telegram.', 'Connect your phone in Phone and Telegram.') },
  { id: 'watch', label: L('Relógio', 'Watch'), missing: L('Nenhum relógio conectado ainda.', 'No watch connected yet.') },
  { id: 'telegram', label: 'Telegram', missing: L('O Telegram ainda não está conectado.', 'Telegram is not connected yet.') }
]

export function ChannelsRow({ info, test }: { info: PrefsInfo; test?: ReactNode }): ReactNode {
  const { prefs, available } = info
  const on = CHANNELS().filter((c) => prefs.channels[c.id] && available[c.id]).length
  return (
    <Fold label={L('Onde avisar', 'Where to notify')} sub={L('Computador, celular, relógio e Telegram.', 'Computer, phone, watch and Telegram.')} value={L(on === 1 ? '1 ligado' : `${on} ligados`, `${on} on`)}>
      {CHANNELS().map((c) => (
        <Line key={c.id} label={c.label} {...(!available[c.id] ? { sub: c.missing } : c.id === 'phone' ? { sub: L('O celular só recebe o que chama.', 'The phone only gets what calls you.') } : {})}>
          <Toggle on={prefs.channels[c.id] && available[c.id]} disabled={!available[c.id]} label={c.label} onChange={(v) => void savePrefs({ channels: { ...prefs.channels, [c.id]: v } })} />
        </Line>
      ))}
      <Line label={L('Sons', 'Sounds')} sub={L('O toque quando algo chama você. Desligado, os avisos continuam, em silêncio.', 'A sound when something calls you. When off, notices still come, silently.')}>
        <Toggle on={prefs.sounds} label={L('Sons', 'Sounds')} onChange={(sounds) => void savePrefs({ sounds })} />
      </Line>
      <p className="note">{L('Para escolher por aparelho: Configurações › Workspace › Pessoas, na lista dos seus aparelhos.', 'To choose per device: Settings › Workspace › People, in the list of your devices.')}</p>
      {test}
    </Fold>
  )
}

export function AgentsRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  const agents = useStore((s) => s.agents.filter((a) => !a.deleted && !a.archived))
  const opts: { value: AgentLevel; label: string }[] = [
    { value: 'priority', label: L('Prioritário', 'Priority') },
    { value: 'normal', label: L('Normal', 'Normal') },
    { value: 'quiet', label: L('Quieto', 'Quiet') }
  ]
  const set = (id: string, level: AgentLevel): void => {
    const next = { ...prefs.agents }
    if (level === 'normal') delete next[id]
    else next[id] = level
    void savePrefs({ agents: next })
  }
  const changed = Object.values(prefs.agents ?? {}).length
  return (
    <Fold label={L('Por agente', 'By agent')} sub={L('Quieto: só chama quando precisa mesmo de você. Prioritário: avisa até o que terminou.', 'Quiet: only calls when it really needs you. Priority: tells you even what finished.')} value={changed ? L(`${changed} ajustados`, `${changed} adjusted`) : undefined}>
      {agents.length === 0 && <p className="note">{L('Você ainda não tem agentes.', 'You have no agents yet.')}</p>}
      {agents.map((a) => (
        <Line key={a.id} label={a.name}>
          <Seg label={a.name} value={prefs.agents?.[a.id] ?? 'normal'} options={opts} onChange={(l) => set(a.id, l)} />
        </Line>
      ))}
    </Fold>
  )
}

export function MutesRow({ prefs }: { prefs: AttentionPrefs }): ReactNode {
  const agents = useStore((s) => s.agents)
  const conversations = useStore((s) => s.conversations)
  const list = activeMutes(prefs, Date.now())
  const name = (m: (typeof list)[number]): string => {
    if (m.kind === 'agent') return agents.find((a) => a.id === m.id)?.name ?? L('Um agente', 'An agent')
    if (m.kind === 'type') return typeLabel(m.id as NoticeType)
    const c = conversations.find((x) => x.id === m.id)
    return c ? (c.kind === 'channel' ? `#${c.name}` : (agents.find((a) => a.id === c.name)?.name ?? L('Uma conversa', 'A conversation'))) : L('Uma conversa', 'A conversation')
  }
  const until = (m: (typeof list)[number]): string =>
    m.until === null ? L('até você religar', 'until you turn it back on') : L(`até ${new Date(m.until).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`, `until ${new Date(m.until).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`)
  return (
    <Fold label={L('Silenciados agora', 'Muted now')} value={list.length ? String(list.length) : L('Nenhum', 'None')}>
      {list.length === 0 && <p className="note">{L('Nada silenciado. Para silenciar, use o menu do agente ou da conversa.', 'Nothing muted. To mute, use the agent or conversation menu.')}</p>}
      {list.map((m) => (
        <Line key={`${m.kind}:${m.id}`} label={name(m)} sub={until(m)}>
          <button className="btn btn--sm" onClick={() => void setMute(m.kind, m.id, null)}>
            {L('Religar', 'Turn back on')}
          </button>
        </Line>
      ))}
    </Fold>
  )
}

export function RecentRow({ recent, onWhy }: { recent: NoticeRow[] | null; onWhy: (id: string) => void }): ReactNode {
  const [more, setMore] = useState<NoticeRow[]>([])
  const [done, setDone] = useState(false)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const rows = [...(recent ?? []), ...more]
  const last = rows[rows.length - 1]
  const showMore = (): void => {
    if (!last || busy) return
    setBusy(true)
    setFailed(false)
    call('noticeRecent', { before: last.at }).then(
      (r) => {
        setMore((cur) => [...cur, ...r])
        setDone(r.length === 0)
      },
      () => setFailed(true)
    ).finally(() => setBusy(false))
  }
  return (
    <Fold label={L('Avisos recentes', 'Recent notices')} sub={L('O que chegou até você e por quê.', 'What reached you and why.')}>
      {recent === null && <div className="att-skel att-skel--row" />}
      {recent !== null && rows.length === 0 && <p className="note">{L('Ainda não chegou nenhum aviso.', 'No notice has arrived yet.')}</p>}
      {rows.map((r) => (
        <div key={r.id} className="att-recent">
          <div className="att-recent__text">
            <b>{r.title}</b>
            <span>{ago(r.at)}</span>
            <button className="link" onClick={() => onWhy(r.id)}>
              {L('Por que recebi isto?', 'Why did I get this?')}
            </button>
          </div>
          <span className={`att-chip att-chip--${r.level}`}>{levelLabel(r.level)}</span>
        </div>
      ))}
      {rows.length >= 20 && !done && (
        <button className="btn btn--sm" disabled={busy} onClick={showMore}>
          {failed ? L('Não consegui carregar mais. Tentar de novo', "Couldn't load more. Try again") : L('Mostrar mais', 'Show more')}
        </button>
      )}
    </Fold>
  )
}
