// The voice an agent speaks with: the watch reads its replies aloud with it. Chosen on the agent's
// profile from the voices of the connected ElevenLabs (src/core/agent-voices.ts).

export type VoiceProviderId = 'elevenlabs'

export const VOICE_PROVIDERS: Record<VoiceProviderId, { name: string; connector: string }> = {
  // `connector`: how the connector of this service is recognised among the connected ones (its address).
  elevenlabs: { name: 'ElevenLabs', connector: 'api.elevenlabs.io' }
}

export interface VoiceChoice {
  provider: VoiceProviderId
  voiceId: string
  name: string
}

export interface VoiceOption {
  voiceId: string
  name: string
  description?: string // "feminina · calma"
  preview?: string // an https address with a sample to play
}
