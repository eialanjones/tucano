// What an agent reads of a video I attached, and ver_video, the tool it looks again with. The text
// goes in with the reply to the message that brought the video (with the contact sheet as an image);
// later turns only name it, as attached images and files do (runs.ts).
import { readFile } from 'node:fs/promises'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { L } from '../shared/lang'
import type { Artifact, Step } from '../shared/types'
import { stamp, type VideoIndex } from '../shared/video'
import { snip } from './context'
import { textResult, type ToolDef } from './gateway'
import type { VideoService } from './video'

export const VER_VIDEO_NAME = 'ver_video'
const INDEX_MAX = 30_000 // characters of the index a turn carries; the rest is a call away
const STRETCH_S = 10 // a stretch with only its start: this many seconds from there

// A video I attached: its block goes to you only in the reply to the message that brought it; then
// ver_video shows it again, a stretch of it, or (with Gemini) answers a question about it.
export function verVideo(opts: { gemini: boolean }): ToolDef {
  return {
    name: VER_VIDEO_NAME,
    description: L('core.videoTool.looksAgainAtAVideoAttached', { hasGemini: !!opts.gemini }),
    inputSchema: {
      type: 'object',
      properties: {
        nome: { type: 'string', description: L('core.videoTool.nameAsInAttachedVideoName') },
        de: { type: 'number', description: L('core.videoTool.startOfTheStretchInSeconds') },
        ate: { type: 'number', description: L('core.videoTool.endOfTheStretchInSeconds') },
        ...(opts.gemini ? { pergunta: { type: 'string', description: L('core.videoTool.whatYouWantToKnowAboutThe') } } : {})
      }
    }
  }
}

// The block the agent reads about a video, pure: from its index, or why there is none.
// `tool` is the tool the agent looks again with: ver_video, or whatsapp_midia for a video of a WhatsApp message.
export function indexText(name: string, index: VideoIndex | undefined, tool = VER_VIDEO_NAME): string {
  const status = index?.status
  if (!index || !status || status.phase === 'failed') return L('core.videoTool.attachedVideoNameThisVideo', { name })
  if (status.phase !== 'ready') return L('core.videoTool.attachedVideoNameItIsStill', { name, tool })
  const length = status.duration > 0 ? L('core.videoTool.stampLong', { stamp: stamp(status.duration) }) : ''
  const lines: string[] = [L('core.videoTool.attachedVideoNameLength', { name, length })]
  if (index.description) lines.push(L('core.videoTool.whatGeminiSawInIt'), index.description.trim())
  else if (index.transcript?.length) lines.push(L('core.videoTool.whatIsSaidWithTimestamps'), ...index.transcript.map((l) => `[${stamp(l.from)}] ${l.text}`))
  else if (status.noVoice) lines.push(L('core.videoTool.speechWasntTranscribedThis'))
  else if (index.speechFailed) lines.push(L('core.videoTool.thisVideoHasSoundButItsSpeech'))
  else lines.push(L('core.videoTool.thereIsNoTranscribedSpeech'))
  lines.push(L('core.videoTool.recordingMayEndInTheMiddle'))
  const look = [
    index.sheet && L('core.videoTool.imageWithItIsASheetOfFrames'),
    index.frames.length > 0 && L('core.videoTool.toSeeAStretchUpCloseUseTool', { tool }),
    index.gemini && L('core.videoTool.toAskSomethingAboutTheVideo', { tool })
  ].filter(Boolean)
  lines.push(...(look as string[]))
  const tail = L('core.videoTool.endOfName', { name })
  const text = lines.join('\n')
  if (text.length <= INDEX_MAX) return `${text}\n${tail}`
  return `${text.slice(0, INDEX_MAX)}\n${L('core.videoTool.restDidntFitHereSeeItWith', { tool })}\n${tail}`
}

// The step a call leaves on the reply.
export function videoStep(name: string, look: { from: number; to: number } | { question: string } | undefined, status: Step['status'] = 'done'): Omit<Step, 'id'> {
  if (look && 'question' in look) return { label: L('core.videoTool.askedAboutTheVideo'), detail: `${name} · ${snip(look.question, 100)}`, tool: VER_VIDEO_NAME, status }
  if (look) return { label: L('core.videoTool.watchedStampToStamp2OfThe', { stamp: stamp(look.from), stamp2: stamp(look.to) }), detail: name, tool: VER_VIDEO_NAME, status }
  return { label: L('core.videoTool.lookedAtAnAttachedVideo'), detail: name, tool: VER_VIDEO_NAME, status }
}

// The names of the videos each message brought, for its line in the transcript.
export function videoNames(videos: Artifact[]): Map<string, string[]> {
  const names = new Map<string, string[]>()
  for (const a of videos) names.set(a.messageId, [...(names.get(a.messageId) ?? []), a.name])
  return names
}

// What the videos of the messages not answered yet add to this turn: their block's text, and the
// contact sheet as an image (it counts among the turn's images).
export function videoTurn(video: VideoService, videos: Artifact[], unanswered: Set<string>): { texts: { messageId: string; text: string }[]; sheets: { messageId: string; path: string; mime: string }[] } {
  const fresh = videos.filter((a) => unanswered.has(a.messageId))
  return {
    texts: fresh.map((a) => ({ messageId: a.messageId, text: indexText(a.name, video.index(a.id)) })),
    sheets: fresh.flatMap((a) => {
      const s = video.sheet(a.id)
      return s ? [{ messageId: a.messageId, ...s }] : []
    })
  }
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

// ver_video's answer, and the step it leaves (none when the video wasn't found).
export async function videoCall(video: VideoService, videos: Pick<Artifact, 'id' | 'name'>[], args: Record<string, unknown>, tool = VER_VIDEO_NAME): Promise<{ result: CallToolResult; step?: Omit<Step, 'id'> }> {
  const nome = typeof args['nome'] === 'string' ? args['nome'].trim().replace(/^\[?(?:vídeo anexado|video anexado|attached video):\s*/i, '').replace(/\]$/, '') : ''
  const found = nome ? (videos.findLast((a) => a.name === nome) ?? videos.findLast((a) => a.name.toLowerCase() === nome.toLowerCase())) : videos.at(-1)
  if (!found)
    return { result: textResult(L('core.videoTool.iCouldntFindTheVideoNome', { nome, videos: videos.map((a) => a.name).join(', ') }), true) }
  const index = video.index(found.id)
  if (index?.status.phase !== 'ready') return { result: textResult(indexText(found.name, index, tool), true) }
  const de = num(args['de'])
  const ate = num(args['ate'])
  const stretch = de !== undefined || ate !== undefined ? { from: de ?? Math.max(0, (ate ?? 0) - STRETCH_S), to: ate !== undefined && ate > (de ?? 0) ? ate : (de ?? 0) + STRETCH_S } : undefined
  const pergunta = typeof args['pergunta'] === 'string' ? args['pergunta'].trim() : ''

  if (pergunta) {
    if (!video.hasKey()) return { result: textResult(L('core.videoTool.geminiIsntConnectedSoYou'), true) }
    try {
      const answer = await video.ask(found.id, pergunta, stretch?.from, stretch?.to)
      return { result: textResult(answer), step: videoStep(found.name, { question: pergunta }) }
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      return { result: textResult(L('core.videoTool.geminiDidntAnswerWhy', { why }), true), step: { ...videoStep(found.name, { question: pergunta }, 'error'), error: why } }
    }
  }

  if (stretch) {
    try {
      const frames = await video.see(found.id, stretch.from, stretch.to)
      if (!frames)
        return {
          result: textResult(
            video.hasKey()
              ? L('core.videoTool.framesArentAvailableForThis')
              : L('core.videoTool.framesArentAvailableForThis2'),
            true
          )
        }
      const said = frames.length ? L('core.videoTool.framesOfNameAtFrames', { name: found.name, frames: frames.map((f) => stamp(f.at)).join(', ') }) : L('core.videoTool.noFrameCameOutOfThatStretch', { name: found.name })
      return { result: { content: [...frames.map((f) => ({ type: 'image' as const, data: f.data, mimeType: 'image/jpeg' })), { type: 'text', text: said }] }, step: videoStep(found.name, stretch) }
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      return { result: textResult(L('core.videoTool.iCouldntTakeFramesOfThat', { why }), true), step: { ...videoStep(found.name, stretch, 'error'), error: why } }
    }
  }

  const sheet = video.sheet(found.id)
  const image = sheet ? await readFile(sheet.path).then((b) => b.toString('base64'), () => undefined) : undefined
  return { result: { content: [...(image ? [{ type: 'image' as const, data: image, mimeType: 'image/jpeg' }] : []), { type: 'text', text: indexText(found.name, index, tool) }] }, step: videoStep(found.name, undefined) }
}
