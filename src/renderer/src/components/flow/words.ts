// The board's states, reasons and history in the person's words. The core sends keys and ids; nothing it doesn't know
// how to say is ever shown raw.
import { L, locale } from '../../../../shared/lang'
import { isPaused, workStage } from '../../../../shared/flow/rules'
import type { FlowBoard, FlowCard, FlowEvent, FlowStage } from '../../../../shared/flow/types'
import type { FlowBoardView, FlowDone, FlowRun, FlowStepView, FlowTile, FlowWhy } from '../../../../shared/flow/view'
import type { Who } from './Face'
import { atWords, clockWords, longWords } from './when'

type WhoOf = (id: string) => Who
const capital = (s: string): string => s.charAt(0).toLocaleUpperCase(locale()) + s.slice(1)
export const quoted = (s: string): string => L('ui.flow.common.quoted', { text: s })
export const listWords = (all: string[]): string => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(all)
// "Com você" for the reader, the name for anyone else.
const orYou = (w: Who): string => (w.me ? L('ui.flow.common.you') : w.name)
const stageName = (v: Pick<FlowBoardView, 'board'>, id: unknown): string | undefined => v.board.stages.find((s) => s.id === id)?.name

// ---------- why it isn't moving ----------

const workOf = (v: FlowBoardView, t: FlowTile): FlowStage | undefined => workStage(v.board as FlowBoard, { ...t, vals: t.vals ?? {} } as unknown as FlowCard)

// `run`: the agent it is about, and how it got stuck. Without one it is about the agent the core says it asked about,
// or the first of the stage where the card would be worked on.
export function whyWords(w: FlowWhy, x: { view: FlowBoardView; tile: FlowTile; who: WhoOf; run?: FlowRun }): string {
  const { view, tile, who, run } = x
  const now = view.at
  const stage = workOf(view, tile)
  const about = run?.agentId ?? tile.whyAgent ?? stage?.people.find((id) => who(id).agent)
  const agent = about ? who(about).name : L('ui.flow.common.thisAgent')
  const here = stage?.name ?? ''
  const why = w as FlowWhy | { why: 'asker_out' }
  const say = (): string => {
    switch (why.why) {
      case 'done': return L('ui.flow.why.done')
      case 'suggested': return L('ui.flow.why.suggested')
      case 'stopped': return L('ui.flow.why.stopped')
      case 'paused': return L('ui.flow.why.paused')
      case 'hours': return view.now.nextAt ? L('ui.flow.why.hoursBack', { when: atWords(view.now.nextAt, now) }) : L('ui.flow.why.hours')
      case 'quiet': return L('ui.flow.why.quiet')
      case 'no_steps': return L('ui.flow.why.noSteps', { agent })
      case 'waits': return L('ui.flow.why.waits')
      case 'stage_paused': {
        const at = [view.board.stages.find((s) => s.id === tile.stageId), stage].find((s) => s && isPaused(s, now))?.name ?? here
        return why.until ? L('ui.flow.why.stagePausedUntil', { stage: at, when: clockWords(why.until, now) }) : L('ui.flow.why.stagePaused', { stage: at })
      }
      case 'after': return L('ui.flow.why.after', { cards: cardNames(view, why.cards) })
      case 'person': return L('ui.flow.why.person', { who: orYou(who(why.who)) })
      case 'with_person': return L('ui.flow.why.withPerson', { who: orYou(who(why.who)) })
      case 'lead': return L('ui.flow.why.lead', { who: who(why.who).name })
      case 'role': return L('ui.flow.why.role', { agent })
      case 'not_here': return L('ui.flow.why.notHere', { agent, stage: here })
      case 'did_it': return L('ui.flow.why.didIt', { agent })
      case 'full': return L('ui.flow.why.full', { stage: stageName(view, why.stage) ?? here })
      case 'busy_here': return L('ui.flow.why.busyHere', { agent, has: why.has })
      case 'team_full': return L('ui.flow.why.teamFull', { max: why.max })
      case 'running': return L('ui.flow.why.running', { agent })
      case 'awaiting_answer': return L('ui.flow.why.awaitingAnswer', { agent })
      case 'asked': return L('ui.flow.why.asked', { agent })
      case 'resting': return L('ui.flow.why.resting', { when: atWords(why.until, now) })
      case 'stuck': return stuckWords(run?.stuck ?? why.how, agent)
      case 'asker_out': return L('ui.flow.why.askerOut', { asker: who(tile.askedBy).name })
      case 'no_reach': return L('ui.flow.why.noReach', { asker: who(tile.askedBy).name, agent })
      case 'no_lead': return L('ui.flow.why.noLead')
      case 'shelf': return L('ui.flow.why.shelf')
      case 'not_ready': return L('ui.flow.why.notReady')
      case 'later': return why.until === undefined ? L('ui.flow.why.later') : L('ui.flow.why.dated', { when: atWords(why.until, now) })
      case 'no_agent': return L('ui.flow.why.noAgent')
      default: return L('ui.flow.why.unknown') // a reason newer than this page
    }
  }
  return capital(say())
}
const stuckWords = (how: FlowRun['stuck'], agent: string): string =>
  how === 'stopped' ? L('ui.flow.why.stuckStopped') : how === 'rounds' ? L('ui.flow.why.stuckRounds', { agent }) : how === 'broke' ? L('ui.flow.why.stuckBroke') : how === 'stalled' ? L('ui.flow.why.stuckStalled', { agent }) : L('ui.flow.why.stuck', { agent })
// Two titles at most, then how many more.
function cardNames(v: FlowBoardView, ids: string[]): string {
  const names = ids.flatMap((id) => v.tiles.find((t) => t.id === id)?.title ?? []).map(quoted)
  const more = ids.length - Math.min(names.length, 2)
  return listWords([...names.slice(0, 2), ...(more > 0 ? [L('ui.flow.why.moreCards', { n: more })] : [])])
}

// ---------- what an agent is doing ----------

// With `view` and `tile`, one that is held says why.
export function runWords(r: FlowRun, x: { who: WhoOf; now: number; view?: FlowBoardView; tile?: FlowTile }): string {
  const { who, now, view, tile } = x
  const agent = who(r.agentId).name
  switch (r.state) {
    case 'working': return r.at ? L('ui.flow.run.workingFor', { time: longWords(now - r.at) }) : L('ui.flow.run.working')
    case 'asked': return r.to ? (who(r.to).me ? L('ui.flow.run.askedYou') : L('ui.flow.run.askedWho', { who: who(r.to).name })) : L('ui.flow.why.asked', { agent })
    case 'resting': return r.at ? L('ui.flow.why.resting', { when: atWords(r.at, now) }) : L('ui.flow.run.waiting')
    case 'stuck': return stuckWords(r.stuck, agent)
    case 'next': return !r.at || r.at - now < 120_000 ? L('ui.flow.run.soon') : L('ui.flow.run.around', { when: atWords(r.at, now) })
    default: return r.why && view && tile ? whyWords(r.why, { view, tile, who, run: r }) : L('ui.flow.run.waiting')
  }
}

// What a subtask waits for, in one line. A card of another board comes without its name: it is "something".
export function waitWords(w: NonNullable<FlowStepView['wait']>, x: { who: WhoOf; now: number }): string {
  const what =
    w.kind === 'task' && w.label
      ? L('ui.flow.wait.card', { card: w.label })
      : w.kind === 'person' && w.about
        ? x.who(w.about).me ? L('ui.flow.wait.you') : L('ui.flow.wait.person', { who: x.who(w.about).name })
        : L('ui.flow.wait.text', { text: w.text || (w.about && w.kind !== 'task' ? x.who(w.about).name : L('ui.flow.wait.something')) })
  if (w.over) return L('ui.flow.wait.over', { what })
  return w.until ? L('ui.flow.wait.until', { what, when: clockWords(w.until, x.now) }) : what
}

// ---------- what a move leaves to say ----------

// "Foi para “Conferir”." and, once, the first thing that matters about it. A person is never refused by a stage's
// rules: they are told. Without `to`, where it went isn't known, and isn't said.
export function moveWords(r: FlowDone, x: { view: FlowBoardView; to?: string; ok?: boolean }): string {
  const { view, to } = x
  const stage = to && stageName(view, to)
  const fields = r.missing?.flatMap((id) => view.board.fields.find((f) => f.id === id)?.name ?? []) ?? []
  const more = r.openSteps
    ? L('ui.flow.move.openSteps', { n: r.openSteps })
    : fields.length
      ? L('ui.flow.move.missing', { fields: listWords(fields) })
      : r.full && stage
        ? L('ui.flow.move.full', { stage })
        : r.noLeads
          ? L('ui.flow.move.noLead')
          : r.stopped
            ? L('ui.flow.move.stopped')
            : ''
  const went = x.ok ? (stage ? L('ui.flow.move.approved', { stage }) : L('ui.flow.move.approvedOnly')) : stage && L('ui.flow.move.moved', { stage })
  return [went, more].filter(Boolean).join(' ')
}

// ---------- the history ----------

// What an edit changed, by the card's and the project's own keys.
const PARTS: Record<string, string> = {
  title: 'ui.flow.event.part.title',
  name: 'ui.flow.event.part.name',
  description: 'ui.flow.event.part.description',
  typeId: 'ui.flow.event.part.type',
  categoryId: 'ui.flow.event.part.category',
  projectId: 'ui.flow.event.part.project',
  dueAt: 'ui.flow.event.part.due',
  urgent: 'ui.flow.event.part.urgent',
  people: 'ui.flow.event.part.people',
  askedBy: 'ui.flow.event.part.askedBy',
  lead: 'ui.flow.event.part.lead',
  vals: 'ui.flow.event.part.fields',
  fields: 'ui.flow.event.part.fields',
  start: 'ui.flow.event.part.start',
  end: 'ui.flow.event.part.end',
  why: 'ui.flow.event.part.why',
  doneWhen: 'ui.flow.event.part.doneWhen',
  outOfScope: 'ui.flow.event.part.outOfScope'
}
// The ones that need nothing else to be said.
const PLAIN: Record<string, string> = {
  created: 'ui.flow.event.created',
  suggested: 'ui.flow.event.suggested',
  migrated: 'ui.flow.event.migrated',
  linked: 'ui.flow.event.linked',
  unlinked: 'ui.flow.event.unlinked',
  taken: 'ui.flow.event.taken',
  dropped: 'ui.flow.event.dropped',
  started: 'ui.flow.event.started',
  discovered: 'ui.flow.event.discovered',
  urgent_by_agent: 'ui.flow.event.urgentByAgent',
  stopped: 'ui.flow.event.stopped',
  resumed: 'ui.flow.event.resumed',
  move_undone: 'ui.flow.event.moveUndone',
  ok_asked: 'ui.flow.event.okAsked',
  ok_given: 'ui.flow.event.okGiven',
  ok_refused: 'ui.flow.event.okRefused',
  reseated: 'ui.flow.event.reseated',
  steps_added: 'ui.flow.event.stepsAdded',
  step_edited: 'ui.flow.event.stepEdited',
  steps_reordered: 'ui.flow.event.stepsReordered',
  steps_removed: 'ui.flow.event.stepsRemoved',
  steps_given: 'ui.flow.event.stepsGiven',
  steps_reopened: 'ui.flow.event.stepsReopened',
  steps_waiting: 'ui.flow.event.stepsWaiting',
  steps_resumed: 'ui.flow.event.stepsResumed',
  step_ok_given: 'ui.flow.event.stepOkGiven',
  step_ok_refused: 'ui.flow.event.stepOkRefused',
  comment: 'ui.flow.event.comment',
  comment_edited: 'ui.flow.event.commentEdited',
  comment_removed: 'ui.flow.event.commentRemoved',
  doc_added: 'ui.flow.event.docAdded',
  doc_removed: 'ui.flow.event.docRemoved',
  change_merged: 'ui.flow.event.changeMerged',
  change_failed: 'ui.flow.event.changeFailed',
  change_conflict: 'ui.flow.event.changeConflict',
  change_closed: 'ui.flow.event.changeClosed',
  change_live: 'ui.flow.event.changeLive',
  archived: 'ui.flow.event.archived',
  restored: 'ui.flow.event.restored',
  suggestion_accepted: 'ui.flow.event.suggestionAccepted',
  suggestion_dismissed: 'ui.flow.event.suggestionDismissed',
  project_created: 'ui.flow.event.projectCreated',
  project_done: 'ui.flow.event.projectDone',
  project_reopened: 'ui.flow.event.projectReopened',
  project_linked: 'ui.flow.event.projectLinked',
  project_unlinked: 'ui.flow.event.projectUnlinked',
  milestone_saved: 'ui.flow.event.milestoneSaved',
  milestone_removed: 'ui.flow.event.milestoneRemoved',
  project_note: 'ui.flow.event.projectNote',
  project_note_edited: 'ui.flow.event.projectNoteEdited',
  project_note_removed: 'ui.flow.event.projectNoteRemoved'
}

// What comes after the author's name; undefined: an event this screen doesn't tell. `n`: how many in a row, when the
// list joins them.
export function eventWords(e: FlowEvent, x: { view: Pick<FlowBoardView, 'board'> | null; who: WhoOf; n?: number }): string | undefined {
  const d = e.data ?? {}
  if (e.what === 'moved' || e.what === 'sent_back') {
    const to = x.view && stageName(x.view, d['to'])
    if (!to) return L('ui.flow.event.movedOnly') // the stage is gone from the board
    return e.what === 'moved' ? L('ui.flow.event.moved', { to }) : L('ui.flow.event.sentBack', { to })
  }
  if (e.what === 'given') return typeof d['to'] === 'string' ? L('ui.flow.event.given', { to: x.who(d['to']).name }) : L('ui.flow.event.givenOnly')
  if (e.what === 'steps_done') return L('ui.flow.event.stepsDone', { n: x.n ?? (Array.isArray(d['steps']) ? d['steps'].length : 1) })
  if (e.what === 'edited' || e.what === 'project_edited') {
    const keys = [d['changed'], d['fields']].find(Array.isArray) as string[] | undefined
    const ids = [...new Set((keys ?? []).flatMap((k) => (Object.hasOwn(PARTS, k) ? PARTS[k]! : [])))]
    if (ids.length) return L('ui.flow.event.changed', { parts: listWords(ids.map((id) => L(id))) })
    return e.what === 'edited' ? L('ui.flow.event.edited') : L('ui.flow.event.projectEdited')
  }
  return Object.hasOwn(PLAIN, e.what) ? L(PLAIN[e.what]!) : undefined
}
