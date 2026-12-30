// What listens, on loopback only: nginx brings Attendee's sound from outside, nothing else.

import { timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { createHook } from './hook'
import type { Hub } from './hub'
import { guard } from './log'
import { digest } from './room'

const PING_MS = 10_000
const CONTROL_MAX = 4 << 20
const SOUND_MAX = 1 << 20

export function createBridgeServer(hub: Hub, hookSecret: string): { server: Server; stop: () => void } {
  const hookHash = digest(hookSecret)
  const hook = createHook(hub)
  const control = new WebSocketServer({ noServer: true, maxPayload: CONTROL_MAX })
  const sound = new WebSocketServer({ noServer: true, maxPayload: SOUND_MAX })
  const unanswered = new WeakSet<WebSocket>()

  // A half-open socket is only found out by asking.
  const heartbeat = setInterval(() => {
    for (const socket of [...control.clients, ...sound.clients]) {
      if (unanswered.has(socket)) {
        socket.terminate()
        continue
      }
      unanswered.add(socket)
      socket.ping()
    }
  }, PING_MS)

  const watch = (socket: WebSocket): void => {
    socket.on('error', () => {}) // 'close' follows
    socket.on('pong', () => unanswered.delete(socket))
  }

  const server = createServer((req, res) =>
    guard('answering a request', () => {
      req.on('error', () => {})
      const path = (req.url ?? '').split('?')[0] ?? ''
      if (req.method === 'GET' && path === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' })
        return void res.end(JSON.stringify({ ok: true, rooms: hub.rooms.size, core: hub.hasCore }))
      }
      if (req.method === 'POST' && path.startsWith('/hook/') && timingSafeEqual(digest(path.slice('/hook/'.length)), hookHash)) return hook(req, res)
      res.writeHead(404).end()
    }, () => res.destroy())
  )

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {})
    guard('accepting a socket', () => {
      const path = (req.url ?? '').split('?')[0] ?? ''
      const refuse = (status: string): void => void socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
      if (path === '/control') {
        if (req.headers.origin !== undefined) return refuse('403 Forbidden') // a browser has no business here
        return control.handleUpgrade(req, socket, head, (ws) => {
          watch(ws)
          hub.control(ws)
        })
      }
      if (!path.startsWith('/meet/ws/')) return refuse('404 Not Found')
      const token = path.slice('/meet/ws/'.length)
      if (!hub.roomByToken(token)) return refuse('403 Forbidden')
      sound.handleUpgrade(req, socket, head, (ws) => {
        watch(ws)
        const room = hub.roomByToken(token)
        if (room) room.attach(ws)
        else ws.close(1000)
      })
    }, () => socket.destroy())
  })

  const stop = (): void => {
    clearInterval(heartbeat)
    server.close()
    hub.close()
    for (const socket of sound.clients) socket.close(1001)
  }

  return { server, stop }
}
