// An audio of any kind as the 16 kHz mono WAV dictation takes, through ffmpeg (the same as the server's WhatsApp media).
import { spawn } from 'node:child_process'
import { findOnPath, spawnable } from './platform'

const WAV_TIMEOUT_MS = 60_000
const WAV_MAX = 30 * 1024 * 1024 // 16 kHz mono PCM16 is 32 KB a second: 15 minutes of it is about 29 MB, the most the transcriber takes

// ffmpeg writes a WAV to a pipe without knowing its length, so both sizes in the header are left as
// "unknown". Readers that trust the header need the real ones.
function fixWavHeader(wav: Buffer): Buffer {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF') return wav
  wav.writeUInt32LE(Math.min(wav.length - 8, 0xffffffff), 4)
  for (let at = 12; at + 8 <= wav.length; ) {
    const id = wav.toString('ascii', at, at + 4)
    if (id === 'data') {
      wav.writeUInt32LE(wav.length - at - 8, at + 4)
      break
    }
    at += 8 + wav.readUInt32LE(at + 4) + (wav.readUInt32LE(at + 4) % 2)
  }
  return wav
}

// 16 kHz mono PCM16 WAV (what dictation takes) from any audio, through the ffmpeg found on PATH.
// undefined when ffmpeg is not installed, the audio can't be read or it takes too long.
export function toWav(data: Buffer): Promise<Buffer | undefined> {
  return new Promise((resolveWav) => {
    let done = false
    const finish = (out: Buffer | undefined): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolveWav(out)
    }
    const bin = findOnPath('ffmpeg')
    const timer = setTimeout(() => {
      child?.kill()
      finish(undefined)
    }, WAV_TIMEOUT_MS)
    timer.unref()
    let child: ReturnType<typeof spawn> | undefined
    if (!bin || data.length === 0) return finish(undefined)
    try {
      // The bytes come from strangers: ffmpeg may read only the pipe, never a file or an address the audio names. Output is capped at 15 minutes.
      const run = spawnable(bin, ['-v', 'error', '-nostdin', '-protocol_whitelist', 'pipe', '-i', 'pipe:0', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-t', '900', '-f', 'wav', 'pipe:1'])
      child = spawn(run.file, run.args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, windowsVerbatimArguments: run.verbatim })
      const parts: Buffer[] = []
      let size = 0
      child.stdout?.on('data', (chunk: Buffer) => {
        if (size > WAV_MAX) return // over the cap already: what is left of the output is not read
        size += chunk.length
        if (size > WAV_MAX) {
          child?.stdout?.destroy() // stop reading, and ffmpeg is killed too
          child?.kill()
          finish(undefined)
          return
        }
        parts.push(chunk)
      })
      child.on('error', () => finish(undefined))
      child.on('close', (code) => finish(code === 0 && size > 44 ? fixWavHeader(Buffer.concat(parts)) : undefined))
      // ffmpeg may stop reading early (a broken file): that closes the pipe, which is not our error.
      child.stdin?.on('error', () => {})
      child.stdin?.end(data)
    } catch {
      finish(undefined)
    }
  })
}
