// What the core and the meeting bridge (src/meet-bridge) say to each other. The bridge is a process of its own that
// only carries sound: the robot in the Google Meet (Attendee) on one side, the voice service (ElevenLabs) on the
// other. Every decision is the core's (src/core/meetings): when the voice opens, what it is told, what it may do.
//
// The core connects to ws://127.0.0.1:<port>/control and says `hello` with the shared secret first; nothing else is
// answered before it. One core at a time: a new one takes the place of the old. When the core goes away its rooms
// stay for CORE_GRACE_MS, with their voices closed, and it may open them again with the same room and token.
//
// Attendee reaches the bridge two ways: wss://<public host>/meet/ws/<token> (sound, through nginx) and
// http://127.0.0.1:<port>/hook/<hook secret> (its webhooks, loopback only), which the bridge passes on as they are.
//
// No word of what people say, no signed address and no token is ever written to a log, on either side.

export const MEET_BRIDGE_PORT = 7341
export const MEET_AUDIO_RATE = 16_000 // PCM, 16 bit, mono, both ways and on both sides: nothing is converted
export const CORE_GRACE_MS = 30_000
export const TOOL_WAIT_MS = 15_000
export const HELP_WAIT_MS = 120_000
export const MEET_HELP_TOOL = 'pedir_ajuda' // the one tool that waits HELP_WAIT_MS

// ---------- core -> bridge ----------

export type MeetCommand =
  | { type: 'hello'; secret: string }
  // A room exists from here: only then is its token accepted from Attendee. Again with the same token: no change.
  | { type: 'room_open'; room: string; token: string }
  | { type: 'room_close'; room: string }
  // Opens the voice. `url`: the voice service's signed address; `init`: the first message sent on it, as is.
  // Once it is ready: `context` goes as contextual_update and `question`, if any, as user_message, and only then
  // does the room's sound start going in. A room has one voice at a time: opening a second one is refused.
  | { type: 'voice_open'; room: string; url: string; init: Record<string, unknown>; context?: string; question?: string }
  | { type: 'voice_context'; room: string; text: string } // told, without asking for an answer
  | { type: 'voice_ask'; room: string; text: string } // as if someone had said it: the voice answers
  | { type: 'voice_close'; room: string }
  // On: nothing the voice says is heard in the room, from this moment. What it had left to say is dropped.
  | { type: 'mute'; room: string; on: boolean }
  | { type: 'tool_result'; room: string; id: string; result: string; isError?: boolean }

// ---------- bridge -> core ----------

export interface MeetVoiceStats {
  seconds: number // from ready to closed
  firstSoundMs?: number // from voice_open to its first sound sent to the room
  replies: number[] // ms from the end of someone's sentence (or voice_ask) to the first sound of the answer
  interruptions: number
  gaps: number // times the voice ran dry in the middle of a sentence
  lateMaxMs: number // how late, at worst, the pacing timer fired
}

export type MeetEvent =
  | { type: 'ready' } // the answer to a good hello
  | { type: 'room_sound'; room: string; on: boolean } // Attendee's socket for the room is up, or fell
  | { type: 'voice_ready'; room: string; conversation: string }
  | { type: 'voice_failed'; room: string; why: 'unreachable' | 'refused' | 'busy' | 'no_room' }
  // Once for each voice_ready. `asked`: the core closed it.
  | { type: 'voice_closed'; room: string; conversation: string; asked: boolean; stats: MeetVoiceStats }
  | { type: 'turn'; room: string; who: 'agent' | 'person'; text: string; fix?: boolean } // fix: replaces the agent's last turn, cut short
  | { type: 'speaking'; room: string; on: boolean } // the voice is being heard in the room
  | { type: 'tool'; room: string; id: string; name: string; args: Record<string, unknown> }
  | { type: 'hook'; body: AttendeeHook }

// A webhook as Attendee sends it (docs/webhooks.md there). `data` depends on the trigger and is not to be trusted.
export interface AttendeeHook {
  idempotency_key: string
  bot_id?: string
  bot_metadata?: Record<string, unknown> | null // { room } : ours, given when the robot was made
  trigger: 'bot.state_change' | 'transcript.update' | 'chat_messages.update' | 'participant_events.join_leave' | 'participant_events.speech_start_stop' | 'participant_events.screenshare_start_stop' | (string & {})
  data: Record<string, unknown>
}
