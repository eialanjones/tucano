import { open, type FileHandle } from 'node:fs/promises'

// The last count Claude Code wrote in a session file (a cost-state line, written when its process exits): where a
// process resuming it starts counting. Read from the end, at most 8 MB back: these files carry whole tool results.
export async function lastCostState(file: string | undefined): Promise<number | undefined> {
  if (!file) return undefined
  let fh: FileHandle | undefined
  try {
    fh = await open(file, 'r')
    const size = (await fh.stat()).size
    const CHUNK = 256 * 1024
    let end = size
    let tail = ''
    while (end > 0 && size - end < 8 * 1024 * 1024) {
      const start = Math.max(0, end - CHUNK)
      const buf = Buffer.alloc(end - start)
      await fh.read(buf, 0, buf.length, start)
      tail = buf.toString('utf8') + tail
      end = start
      const lines = tail.split('\n')
      // The first line may be cut (unless the read reached the file's start): it is read again with the next chunk.
      for (let i = lines.length - 1; i >= (end > 0 ? 1 : 0); i--) {
        const line = lines[i]!
        if (!line.includes('"cost-state"')) continue
        try {
          const o = JSON.parse(line) as { type?: unknown; totalCostUSD?: unknown }
          if (o.type === 'cost-state' && typeof o.totalCostUSD === 'number') return o.totalCostUSD
        } catch {
          /* a half-written line */
        }
      }
      tail = end > 0 ? lines[0]! : ''
    }
  } catch {
    /* no file yet */
  } finally {
    await fh?.close().catch(() => {})
  }
  return undefined
}
