// Compact command output (RTK): an agent with this option on gets its shell commands rewritten to `rtk <command>`,
// which keeps what matters (errors, counts) and drops the rest, so the output costs fewer tokens.
import { execFile } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'

const DEFAULT_PATH = '/usr/local/bin/rtk'
let cached: { path: string | undefined } | undefined

const runnable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

// The rtk binary on this machine: TUCANO_RTK, the usual place, or the PATH. Looked up once.
export function rtkPath(): string | undefined {
  if (cached) return cached.path
  const fromEnv = process.env['TUCANO_RTK']
  const candidates = [...(fromEnv ? [fromEnv] : []), DEFAULT_PATH, ...(process.env['PATH'] ?? '').split(delimiter).filter(Boolean).map((d) => join(d, 'rtk'))]
  cached = { path: candidates.find(runnable) }
  return cached.path
}

// The same binary for the Linux containers (x86_64): only where this machine's own binary can run there.
export function rtkForContainers(): string | undefined {
  return process.platform === 'linux' && process.arch === 'x64' ? rtkPath() : undefined
}

// Whether the option can work for that kind of computer on this install.
export function compactAvailable(kind: 'linux' | 'mac'): boolean {
  return kind === 'mac' ? rtkPath() !== undefined : rtkForContainers() !== undefined
}

// The command RTK would run instead, or the command itself when RTK has no equivalent, refuses it or fails.
export async function compactCommand(command: string): Promise<string> {
  const bin = rtkPath()
  if (!bin || command.includes('<<')) return command
  const env = { ...process.env }
  delete env['RTK_REWRITE_HOST']
  return new Promise<string>((resolve) => {
    try {
      execFile(bin, ['rewrite', '--', command], { timeout: 3000, env, maxBuffer: 1024 * 1024 }, (error, stdout) => {
        const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : -1) : 0
        const out = String(stdout ?? '').trim()
        const rewritten = (code === 0 || code === 3) && out ? out : command
        // Wrapped so a missing rtk binary never breaks the command: it just runs as typed.
        resolve(rewritten === command ? command : `if command -v rtk >/dev/null 2>&1; then\n${rewritten}\nelse\n${command}\nfi`)
      })
    } catch {
      resolve(command)
    }
  })
}
