// A WhatsApp number's "ignored messages": the rules that keep some arrivals from waking the agent, the form that
// makes one (on the number's screen and in the conversation's popover), and the list of what they caught.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { L, locale } from '../../../shared/lang'
import { ALL_CHATS, answererOf, type WhatsAppNumber } from '../../../shared/whatsapp'
import { IGNORE_MIN, normalizeIgnore, ruleMatches, type IgnoreMode, type WhatsAppIgnoreRule, type WhatsAppIgnored } from '../../../shared/whatsapp-ignore'
import { call } from '../rpc'
import { toast, useStore } from '../store'
import { Modal } from './Modal'
import { Card, Toggle } from './Pages'
import { Select } from './Select'
import { AgentAvatar, Icon, time } from './ui'
import { errText } from './WhatsAppParts'

export interface IgnoreDraft {
  text: string
  chat: string
  mode: IgnoreMode
}

const clock = (at: number): string => new Date(at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
const isToday = (at: number): boolean => new Date(at).toDateString() === new Date().toDateString()
// "hoje 15:52", or the date and the time for an older one.
const whenText = (at: number): string => (isToday(at) ? L('ui.whatsAppIgnore.todayAt', { time: clock(at) }) : time(at))
const kindText = (mode: IgnoreMode): string => (mode === 'is' ? L('ui.whatsAppIgnore.isEqualTo') : L('ui.whatsAppIgnore.contains'))
// A rule's text on a filter chip: long ones are cut with "…"; the whole text stays in the tooltip.
const chipText = (text: string): string => (text.length > 24 ? `${text.slice(0, 24)}…` : text)

// The agent that answers a conversation of the number, for "Entregar à …".
export function useAnswerer(n: WhatsAppNumber, chat: string): { id: string; name: string } | undefined {
  const agents = useStore((s) => s.agents)
  const id = answererOf(n.access, chat)
  const agent = id ? agents.find((a) => a.id === id) : undefined
  return agent ? { id: agent.id, name: agent.name } : undefined
}

// ---------- the form ----------

// One form for both places. `sample`: a message the rule is tried on, live, when the caller has one (the line the
// popover opened from). Without it, the box only says whether the text is long enough to be safe.
export function IgnoreForm({ n, initial, sample, inline, onSubmit, onCancel }: {
  n: WhatsAppNumber
  initial?: Partial<IgnoreDraft>
  sample?: { chat: string; text: string }
  inline?: boolean
  onSubmit: (d: IgnoreDraft) => Promise<void>
  onCancel: () => void
}): ReactNode {
  const id = useId()
  const [text, setText] = useState(initial?.text ?? '')
  const [chat, setChat] = useState(initial?.chat ?? n.chats[0]?.id ?? ALL_CHATS)
  const [mode, setMode] = useState<IgnoreMode>(initial?.mode ?? 'has')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])

  const norm = normalizeIgnore(text)
  const valid = norm.length >= IGNORE_MIN
  const wide = chat === ALL_CHATS && norm.length < 8
  const hits = !!sample && valid && ruleMatches({ chat, text, mode, on: true }, sample.chat, sample.text)
  const options = [...n.chats.map((c) => ({ value: c.id, label: L('ui.whatsAppIgnore.onlyInName', { name: c.name }) })), { value: ALL_CHATS, label: L('ui.whatsAppIgnore.allChatsOfThisNumber') }]

  let tone = ''
  let icon: 'info' | 'check' | 'warn' = 'info'
  let say: string
  if (!valid) say = L('ui.whatsAppIgnore.writeAtLeastNLettersTooShort', { n: IGNORE_MIN })
  else if (wide) {
    tone = ' is-wide'
    icon = 'warn'
    say = L('ui.whatsAppIgnore.shortTextInAllChats')
  } else if (hits) {
    icon = 'check'
    say = L('ui.whatsAppIgnore.wouldCatchThisMessage')
  } else say = sample ? L('ui.whatsAppIgnore.wouldNotCatchThisOneOnlyNext') : L('ui.whatsAppIgnore.appliesToNextMessages')

  const submit = async (): Promise<void> => {
    if (!valid || busy) return
    setBusy(true)
    setError('')
    try {
      await onSubmit({ text: text.trim(), chat, mode })
    } catch (e) {
      setError(errText(e))
      setBusy(false)
    }
  }

  return (
    <form className={`wa-ign-form ${inline ? 'is-inline' : ''}`} onSubmit={(e) => (e.preventDefault(), void submit())}>
      <div>
        <label className="wa-ign-lbl" htmlFor={id}>{L('ui.whatsAppIgnore.whenTheMessageHas')}</label>
        <input ref={input} id={id} className="wa-ign-input" value={text} maxLength={200} autoComplete="off" onChange={(e) => setText(e.target.value)} />
      </div>
      <div>
        <span className="wa-ign-lbl">{L('ui.whatsAppIgnore.where')}</span>
        <Select aria-label={L('ui.whatsAppIgnore.where')} value={chat} onChange={(v) => v && setChat(v)} options={options} />
      </div>
      <div className="wa-ign-span">
        <div className="segmented wa-ign-seg" role="radiogroup" aria-label={L('ui.whatsAppIgnore.howToCompare')}>
          {(['has', 'is'] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? 'is-active' : ''} onClick={() => setMode(m)}>
              {m === 'has' ? L('ui.whatsAppIgnore.containsThisText') : L('ui.whatsAppIgnore.exactlyTheSame')}
            </button>
          ))}
        </div>
      </div>
      <div className={`wa-ign-hit wa-ign-span${tone}${hits ? ' is-ok' : ''}`} role="status">
        <Icon name={icon} size={14} />
        <span>{say}</span>
      </div>
      {error && <p className="note note--error wa-ign-span" role="alert">{error}</p>}
      <div className="wa-ign-foot wa-ign-span">
        <span className="muted wa-ign-foot__note">{L('ui.whatsAppIgnore.keptInIgnoredCanUndo')}</span>
        <span className="row wa-ign-foot__btns">
          <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>{L('ui.whatsAppIgnore.cancel')}</button>
          <button type="submit" className="btn btn--primary btn--sm" disabled={!valid || busy}>
            {busy ? (
              <>
                <span className="spinner wa-inline-spinner" />
                {L('ui.whatsAppIgnore.saving')}
              </>
            ) : (
              L('ui.whatsAppIgnore.ignore')
            )}
          </button>
        </span>
      </div>
    </form>
  )
}

// ---------- the card on the number's screen ----------

export function IgnoreCard({ n, onChanged }: { n: WhatsAppNumber; onChanged: (n: WhatsAppNumber) => void }): ReactNode {
  const agents = useStore((s) => s.agents)
  const [adding, setAdding] = useState(false)
  const [list, setList] = useState<{ ruleId?: string } | null>(null)
  const [error, setError] = useState('')
  const [busyRule, setBusyRule] = useState<string | null>(null)
  const chatName = (chat: string): string => (chat === ALL_CHATS ? L('ui.whatsAppIgnore.allChats') : (n.chats.find((c) => c.id === chat)?.name ?? L('ui.whatsAppIgnore.aChat')))

  // Resolves true when the change went through; a failure shows here and the caller stays quiet.
  const run = async (p: Promise<WhatsAppNumber>): Promise<boolean> => {
    setError('')
    try {
      onChanged(await p)
      return true
    } catch (e) {
      setError(errText(e))
      return false
    }
  }
  // One rule's change: its toggle and trash stay disabled until the call comes back.
  const runRule = async (ruleId: string, p: Promise<WhatsAppNumber>): Promise<boolean> => {
    setBusyRule(ruleId)
    try {
      return await run(p)
    } finally {
      setBusyRule(null)
    }
  }
  const add = async (d: IgnoreDraft): Promise<void> => {
    onChanged(await call('whatsappIgnoreAdd', { id: n.id, ...d }))
    setAdding(false)
  }
  const remove = async (r: WhatsAppIgnoreRule): Promise<void> => {
    if (!(await runRule(r.id, call('whatsappIgnoreRemove', { id: n.id, ruleId: r.id })))) return
    toast(L('ui.whatsAppIgnore.ruleDeletedTextComesBack', { text: r.text }), {
      label: L('ui.whatsAppIgnore.undo'),
      run: () => void run(call('whatsappIgnoreAdd', { id: n.id, chat: r.chat, text: r.text, mode: r.mode }))
    })
  }

  const empty = n.ignore.length === 0 && !adding
  return (
    <Card
      title={L('ui.whatsAppIgnore.ignoredMessages')}
      lead={L('ui.whatsAppIgnore.keptButNotDeliveredLead')}
      action={
        !adding && (
          <button className="btn btn--sm" onClick={() => setAdding(true)}>
            <Icon name="plus" size={14} />
            {L('ui.whatsAppIgnore.ignoreAText')}
          </button>
        )
      }
    >
      {error && <p className="note note--error" role="alert">{error}</p>}
      <div className="wa-ign-rules">
        {empty && (
          <div className="wa-ign-empty">
            <p><strong>{L('ui.whatsAppIgnore.noIgnoredMessages')}</strong></p>
            <p className="muted small">{L('ui.whatsAppIgnore.noIgnoredMessagesHint')}</p>
          </div>
        )}
        {n.ignore.map((r) => {
          const agent = r.by.kind === 'agent' ? agents.find((a) => a.id === (r.by as { id: string }).id) : undefined
          return (
            <div key={r.id} className={`wa-ign-rule ${r.on ? '' : 'is-off'}`}>
              <div className="wa-ign-rule__q">
                <span className="wa-ign-rule__kind">{kindText(r.mode)}</span>
                <span className="wa-ign-rule__text">{r.text}</span>
                <div className="wa-ign-rule__meta">
                  <span>{chatName(r.chat)}</span>
                  <span aria-hidden>·</span>
                  {r.by.kind === 'agent' ? (
                    <span className="wa-ign-by">
                      {agent && <AgentAvatar agent={agent} size={14} still />}
                      {L('ui.whatsAppIgnore.createdByAgent', { name: agent?.name ?? L('ui.whatsAppIgnore.theAgent') })}
                    </span>
                  ) : (
                    <span>{L('ui.whatsAppIgnore.createdByYou')}</span>
                  )}
                  <span aria-hidden>·</span>
                  {r.hits > 0 ? (
                    <button className="wa-ign-count" onClick={() => setList({ ruleId: r.id })}>
                      {L('ui.whatsAppIgnore.nIgnoredLastAt', { n: r.hits, time: r.lastHitAt ? clock(r.lastHitAt) : '' })}
                    </button>
                  ) : (
                    <span>{L('ui.whatsAppIgnore.noneYet')}</span>
                  )}
                </div>
              </div>
              <Toggle on={r.on} label={L('ui.whatsAppIgnore.ruleOn')} disabled={busyRule === r.id} onChange={(on) => void runRule(r.id, call('whatsappIgnoreSet', { id: n.id, ruleId: r.id, on }))} />
              <button className="icon-btn icon-btn--sm" title={L('ui.whatsAppIgnore.deleteRule')} aria-label={L('ui.whatsAppIgnore.deleteRule')} disabled={busyRule === r.id} onClick={() => void remove(r)}>
                <Icon name="trash" size={14} />
              </button>
            </div>
          )
        })}
        {adding && (
          <div className="wa-ign-add">
            <IgnoreForm n={n} inline onSubmit={add} onCancel={() => setAdding(false)} />
          </div>
        )}
      </div>
      <p className="wa-ign-tip">
        <Icon name="info" size={14} />
        <span>{L('ui.whatsAppIgnore.tipHoverALine')}</span>
      </p>
      {list && <IgnoredList n={n} ruleId={list.ruleId} onClose={() => setList(null)} />}
    </Card>
  )
}

// ---------- the list of what was ignored ----------

// `ruleId` / `chat`: the list opens already filtered (from a rule's count, or from the day's line in the conversation).
export function IgnoredList({ n, ruleId, chat, onClose }: { n: WhatsAppNumber; ruleId?: string; chat?: string; onClose: () => void }): ReactNode {
  const [filter, setFilter] = useState(ruleId ?? 'all')
  const [rows, setRows] = useState<WhatsAppIgnored[] | null>(null)
  const [error, setError] = useState('')
  const [tries, setTries] = useState(0)
  const [sent, setSent] = useState<Set<string>>(new Set())
  const [sending, setSending] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setRows(null)
    setError('')
    call('whatsappIgnored', { id: n.id, ...(filter !== 'all' ? { ruleId: filter } : {}), ...(chat ? { chat } : {}) }).then(
      (r) => live && setRows(r),
      (e: unknown) => live && setError(errText(e))
    )
    return () => {
      live = false
    }
  }, [n.id, filter, chat, tries])

  const deliver = async (row: WhatsAppIgnored): Promise<void> => {
    setSending(row.id)
    try {
      await call('whatsappIgnoredDeliver', { id: n.id, chat: row.chat, ids: [row.id] })
      setSent((s) => new Set(s).add(row.id))
    } catch (e) {
      toast(errText(e))
    } finally {
      setSending(null)
    }
  }

  return (
    <Modal usage="whatsapp_ignore" title={L('ui.whatsAppIgnore.ignoredMessages')} onClose={onClose} className="wa-ign-modal">
      <p className="muted small wa-ign-keep">{L('ui.whatsAppIgnore.keptFor30Days')}</p>
      {n.ignore.length > 1 && (
        <div className="segmented wa-ign-filter" role="radiogroup" aria-label={L('ui.whatsAppIgnore.filterByRule')}>
          <button type="button" role="radio" aria-checked={filter === 'all'} className={filter === 'all' ? 'is-active' : ''} onClick={() => setFilter('all')}>{L('ui.whatsAppIgnore.all')}</button>
          {n.ignore.map((r) => (
            <button key={r.id} type="button" role="radio" aria-checked={filter === r.id} title={r.text} className={filter === r.id ? 'is-active' : ''} onClick={() => setFilter(r.id)}>{chipText(r.text)}</button>
          ))}
        </div>
      )}
      <div className="wa-ign-log" aria-busy={!rows && !error}>
        {error ? (
          <div className="wa-ign-empty">
            <p className="note note--error" role="alert">{error}</p>
            <button className="btn btn--sm" onClick={() => setTries((t) => t + 1)}>{L('ui.whatsAppIgnore.tryAgain')}</button>
          </div>
        ) : !rows ? (
          <>
            <div className="wa-ign-skel" />
            <div className="wa-ign-skel" />
          </>
        ) : rows.length === 0 ? (
          <div className="wa-ign-empty">
            <p><strong>{L('ui.whatsAppIgnore.nothingIgnoredYet')}</strong></p>
            <p className="muted small">{L('ui.whatsAppIgnore.nothingIgnoredYetHint')}</p>
          </div>
        ) : (
          rows.map((row) => <IgnoredRow key={row.id} n={n} row={row} done={sent.has(row.id)} busy={sending === row.id} onDeliver={() => void deliver(row)} />)
        )}
      </div>
    </Modal>
  )
}

function IgnoredRow({ n, row, done, busy, onDeliver }: { n: WhatsAppNumber; row: WhatsAppIgnored; done: boolean; busy: boolean; onDeliver: () => void }): ReactNode {
  const answerer = useAnswerer(n, row.chat)
  return (
    <div className="wa-ign-item">
      <div className="wa-ign-item__body">
        <div className="wa-ign-item__head">
          <span>{row.chatName}</span>
          {row.senderName && (
            <>
              <span aria-hidden>·</span>
              <span>{row.senderName}</span>
            </>
          )}
          <span aria-hidden>·</span>
          <span>{whenText(row.at)}</span>
        </div>
        <div className="wa-ign-item__text">{row.text}</div>
        <div className="wa-ign-item__why">
          {row.ruleMode === 'is' ? L('ui.whatsAppIgnore.ignoredBecauseEqual') : L('ui.whatsAppIgnore.ignoredBecauseContains')} <code>{row.ruleText}</code>
        </div>
      </div>
      {done ? (
        <span className="tag tag--ok"><Icon name="check" size={11} />{L('ui.whatsAppIgnore.delivered')}</span>
      ) : (
        <button className="btn btn--sm btn--ghost" disabled={busy} onClick={onDeliver}>
          {busy ? <span className="spinner wa-inline-spinner" /> : <Icon name="send" size={14} />}
          {answerer ? L('ui.whatsAppIgnore.deliverToName', { name: answerer.name }) : L('ui.whatsAppIgnore.deliverToTheAgent')}
        </button>
      )}
    </div>
  )
}
