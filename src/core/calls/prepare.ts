// What the voice is given for one call, whichever side dialled: the voice service's address and how to start it
// (the prompt, the first sentence, the voice). It also settles on the call what the person on the line may ask.
import { inLang } from '../../shared/lang'
import type { CallSettings } from '../../shared/calls'
import type { WhatsAppMessage } from '../../shared/whatsapp'
import { clientOf } from './client-account'
import { initData, type ElevenLabs } from './elevenlabs'
import type { CallNumber, CallsDeps } from './ports'
import { braceSafe, buildPrompt, defaultGreeting, outgoingGreeting } from './prompt'
import type { CallRecords, Live } from './record'
import type { CallDesk } from './serve'

export const GOODBYE_SECONDS = 12 // the voice says goodbye when the time is up, before the link cuts the line
const RECENT_MESSAGES = 12

export interface VoiceHost {
  deps: CallsDeps
  voice: ElevenLabs
  records: CallRecords
  desk: CallDesk
  recent(numberId: string, agentId: string, chat: string, limit: number): WhatsAppMessage[]
}

export interface Voice {
  url: string
  init: Record<string, unknown>
  signed: number // when the address came, for the log
}

type CallAgent = NonNullable<ReturnType<CallsDeps['agent']>>

export async function prepareVoice(h: VoiceHost, n: CallNumber, call: Live, agent: CallAgent, settings: CallSettings, maxSeconds: number, phone?: string): Promise<Voice> {
  const chat = call.row.chat
  const out = call.row.direction === 'out'
  const person = h.records.person(n.id, chat, phone)
  const current = h.voice.current // an older attendant may answer this call, without the newest tools
  const [url, client] = await Promise.all([h.voice.signedUrl(), h.desk.asksAsClient(settings, chat) ? clientOf(h.deps.lookups, person.phone, chat) : undefined])
  const signed = Date.now()
  const language = h.deps.language() === 'pt' ? ('pt' as const) : ('en' as const)
  const voiceId = h.deps.voice(agent.id)
  const recent = h.recent(n.id, agent.id, chat, RECENT_MESSAGES).map((m) => ({ fromMe: m.fromMe, text: m.text }))
  call.client = client
  call.lookups = h.desk.mayAsk(settings, call)
  const may = h.desk.lists(settings, call)
  // The number's own greeting is for whoever calls in: a call the agent places has its own first sentence.
  const words = inLang(language, () => ({
    prompt: buildPrompt({ agent, team: h.deps.workspace(), person, numberName: n.name, ...(out ? { outgoing: { reason: call.row.reason ?? '' } } : {}), recent, minutesPerCall: settings.minutesPerCall, extra: settings.instructions, ...(client && may.lookups ? { client: client.name } : {}), ...may, web: may.web && current, zone: settings.hours.tz }),
    firstMessage: out ? outgoingGreeting(agent.name, person.name) : settings.greeting ? braceSafe(settings.greeting) : defaultGreeting(agent.name)
  }))
  return { url, init: initData({ ...words, language, maxSeconds, ...(voiceId ? { voiceId } : {}) }), signed }
}
