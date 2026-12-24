// Whether the link program on this machine was built with call support: its `-version` line says `calls`.
// A program without it must never be started with `-calls` (an unknown flag stops it, and messages with it).
import { execFile } from 'node:child_process'
import { resolveLinkBinary } from '../whatsapp/link'

const asked = new Map<string, Promise<boolean>>()

export function linkTakesCalls(bin = resolveLinkBinary()): Promise<boolean> {
  if (!bin) return Promise.resolve(false)
  let p = asked.get(bin)
  if (!p) {
    p = new Promise<boolean>((resolve) => {
      execFile(bin, ['-version'], { timeout: 5_000 }, (error, stdout) => {
        if (error) asked.delete(bin) // a look that failed is taken again next time
        resolve(!error && /\bcalls\b/.test(String(stdout)))
      })
    })
    asked.set(bin, p)
  }
  return p
}
