// One suggestion at a time: a sentence from what the person did with the notices, and two ways to answer.
// "Deixar quieto" applies it (the agent goes quiet); "Agora não" asks the core not to show it again.
import { useState, type ReactNode } from 'react'
import { L } from '../../../../shared/lang'
import { dismissSuggestion, savePrefs, type PrefsInfo, type Suggestion } from './attention-data'

export function AttentionSuggestions({ suggestions, info }: { suggestions: Suggestion[] | null; info: PrefsInfo }): ReactNode {
  const [busy, setBusy] = useState(false)
  // Only agents can be made quiet one by one: a routine suggestion would need to turn off every routine's results, so it is not offered.
  const one = suggestions?.find((x) => x.kind === 'agent_quiet')
  if (!one) return null
  const quiet = async (): Promise<void> => {
    setBusy(true)
    // An agent that keeps calling goes quiet.
    // Gone from the list only once the setting is really saved; otherwise it stays, to try again.
    if (await savePrefs({ agents: { ...info.prefs.agents, [one.targetId]: 'quiet' } })) await dismissSuggestion(one.id)
    setBusy(false)
  }
  return (
    <div className="att-sug">
      <p>
        <b>{L('ui.attention.attentionSuggestions.suggestion')}</b> {one.words}
      </p>
      <div className="att-actions">
        <button className="btn btn--sm btn--primary" disabled={busy} onClick={() => void quiet()}>
          {L('ui.attention.attentionSuggestions.makeItQuiet')}
        </button>
        <button className="btn btn--sm" disabled={busy} onClick={() => void dismissSuggestion(one.id)}>
          {L('ui.attention.attentionSuggestions.notNow')}
        </button>
      </div>
    </div>
  )
}
