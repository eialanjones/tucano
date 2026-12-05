// The app channel's own slots (docs/app-channel.md §1, "Fila"): replies to the app's contacts run at most
// `cap()` at a time, in the order they came, and never take or wait for the internal agents' slots
// (Runner.enqueue sends a job here when its conversation is an app one). A queued job waits its turn. It is
// dropped only when a stop cancels it (cancel) or the workspace goes away (clear): then its `drop` releases
// what the runner reserved for it, and `onDrop` tells the channel, which ends its conversation as stopped.
// The queue holds at most MAX_QUEUE jobs: a message past that is answered busy (channel.ts).

type Job = { conversationId: string; run: () => Promise<unknown>; drop?: () => void }

export const MAX_QUEUE = 50

export class AppPool {
  private queue: Job[] = []
  private active = 0
  private told = new Map<string, number>() // the position each queued conversation was last told
  // Set by the runner: paused ("Pausar tudo") holds what is queued; settled lets it see when all is idle.
  blocked: () => boolean = () => false
  onSettle: () => void = () => {}
  // Set by the channel: a queued job that will never run, by its conversation.
  onDrop: (conversationId: string) => void = () => {}

  constructor(
    private cap: () => number,
    private onPosition: (conversationId: string, position: number) => void = () => {}
  ) {}

  add(conversationId: string, run: () => Promise<unknown>, drop?: () => void): void {
    this.queue.push({ conversationId, run, ...(drop ? { drop } : {}) })
    this.pump()
  }

  // Where a conversation's next job waits (1 = next to start), or 0 when none of its jobs waits.
  position(conversationId: string): number {
    return this.queue.findIndex((j) => j.conversationId === conversationId) + 1
  }

  idle(): boolean {
    return this.active === 0 && this.queue.length === 0
  }

  full(): boolean {
    return this.queue.length >= MAX_QUEUE
  }

  // A stop that came while a conversation's reply waits: the job leaves the queue now and never starts.
  cancel(conversationId: string): boolean {
    const at = this.queue.findIndex((j) => j.conversationId === conversationId)
    if (at < 0) return false
    const [job] = this.queue.splice(at, 1)
    this.told.delete(conversationId)
    this.dropped(job!)
    this.tellPositions()
    return true
  }

  // The workspace is going away (Runner.stopAll): nothing queued starts any more, and each dropped job is ended.
  clear(): void {
    const dropped = this.queue.splice(0)
    this.told.clear()
    for (const job of dropped) this.dropped(job)
  }

  private dropped(job: Job): void {
    job.drop?.()
    this.onDrop(job.conversationId)
    this.onSettle()
  }

  pump(): void {
    while (!this.blocked() && this.active < Math.max(1, this.cap()) && this.queue.length) {
      const job = this.queue.shift()!
      this.told.delete(job.conversationId)
      this.active++
      void job
        .run()
        .catch((e: unknown) => console.error('[app-channel]', e))
        .finally(() => {
          this.active--
          this.pump()
          this.onSettle()
        })
    }
    this.tellPositions()
  }

  // Each waiting conversation hears its place again when it moved.
  private tellPositions(): void {
    this.queue.forEach((j, i) => {
      if (this.queue.findIndex((x) => x.conversationId === j.conversationId) !== i) return
      if (this.told.get(j.conversationId) === i + 1) return
      this.told.set(j.conversationId, i + 1)
      this.onPosition(j.conversationId, i + 1)
    })
  }
}
