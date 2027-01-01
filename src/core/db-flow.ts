// The board and its roadmap in the database (src/shared/flow/types.ts). Rows in, rows out: who may read or change what
// is checked by the caller (src/core/flow/). What is looked up has a column of its own; the rest of each thing is kept
// whole in `data`, so a new field needs no migration.
import type { DatabaseSync } from 'node:sqlite'
import type { FlowPlan } from '../shared/flow/plan'
import { doneSince } from '../shared/flow/progress'
import type { FlowBoard, FlowCard, FlowDocRow, FlowEvent, FlowNote, FlowPlace, FlowProject, FlowStep, FlowWork } from '../shared/flow/types'

export const FLOW_DONE_KEEP_MS = 7 * 86_400_000 // a finished card stays on the board this long, then archives itself

// Made by the reconciliation pass (freshSchema in db.ts), not by a numbered migration: builds number those differently.
export const FLOW_TABLES = `
  CREATE TABLE IF NOT EXISTS flow_boards (id TEXT PRIMARY KEY, position REAL NOT NULL, archived_at INTEGER, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS flow_cards (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    stage_id TEXT NOT NULL,
    asked_by TEXT NOT NULL,
    lead TEXT,
    project_id TEXT,
    position REAL NOT NULL,
    done_at INTEGER,
    archived_at INTEGER,
    data TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS flow_cards_open ON flow_cards (board_id, stage_id, position) WHERE archived_at IS NULL;
  CREATE INDEX IF NOT EXISTS flow_cards_by_project ON flow_cards (project_id) WHERE project_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS flow_steps (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, who TEXT, done_at INTEGER, position REAL NOT NULL, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS flow_steps_by_card ON flow_steps (card_id, position);
  CREATE INDEX IF NOT EXISTS flow_steps_open_by_who ON flow_steps (who) WHERE who IS NOT NULL AND done_at IS NULL;
  CREATE TABLE IF NOT EXISTS flow_works (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, agent_id TEXT NOT NULL, message_id TEXT NOT NULL, state TEXT NOT NULL, started_at INTEGER NOT NULL, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS flow_works_by_card ON flow_works (card_id, started_at);
  CREATE INDEX IF NOT EXISTS flow_works_by_message ON flow_works (message_id);
  CREATE INDEX IF NOT EXISTS flow_works_open ON flow_works (agent_id) WHERE state <> 'ended';
  CREATE TABLE IF NOT EXISTS flow_projects (id TEXT PRIMARY KEY, board_id TEXT NOT NULL, position REAL NOT NULL, done_at INTEGER, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS flow_projects_by_board ON flow_projects (board_id, position);
  CREATE TABLE IF NOT EXISTS flow_notes (id TEXT PRIMARY KEY, card_id TEXT, step_id TEXT, project_id TEXT, at INTEGER NOT NULL, by TEXT NOT NULL, text TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS flow_notes_by_card ON flow_notes (card_id, at) WHERE card_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS flow_notes_by_project ON flow_notes (project_id, at) WHERE project_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS flow_docs (id TEXT PRIMARY KEY, card_id TEXT, step_id TEXT, project_id TEXT, doc_id TEXT, url TEXT, name TEXT, by TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS flow_docs_by_step ON flow_docs (step_id) WHERE step_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS flow_docs_by_card ON flow_docs (card_id) WHERE card_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS flow_docs_by_project ON flow_docs (project_id) WHERE project_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS flow_docs_by_doc ON flow_docs (doc_id) WHERE doc_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS flow_events (id TEXT PRIMARY KEY, board_id TEXT NOT NULL, card_id TEXT, project_id TEXT, at INTEGER NOT NULL, by TEXT NOT NULL, what TEXT NOT NULL, data TEXT);
  CREATE INDEX IF NOT EXISTS flow_events_by_board ON flow_events (board_id, at);
  CREATE INDEX IF NOT EXISTS flow_events_by_card ON flow_events (card_id, at) WHERE card_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS flow_events_by_project ON flow_events (project_id, at) WHERE project_id IS NOT NULL;
  -- The board's plan, one row per version (src/shared/flow/plan.ts).
  CREATE TABLE IF NOT EXISTS flow_plans (id TEXT PRIMARY KEY, board_id TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS flow_plans_by_board ON flow_plans (board_id, state, created_at);
  -- The migration from the old board (src/core/flow/migrate.ts): when it ran, and each row as it wrote it, so the way back
  -- touches only what changed since.
  CREATE TABLE IF NOT EXISTS flow_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS flow_before (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (kind, id));
`

type Row = Record<string, unknown>
// rawTokens (shared/types.ts), in SQL: every token, cache reads too, also when they came apart from the input.
const RAW = '(CASE WHEN r.cache_read_tokens > r.input_tokens THEN r.input_tokens + r.cache_read_tokens ELSE r.input_tokens END) + r.output_tokens'
const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const whole = <T>(r: Row): T => JSON.parse(String(r['data'])) as T
// Boards saved before agents had a base like people's: 'all' of them edited, or only the ones listed took part.
function toBoard(r: Row): FlowBoard {
  const b = whole<FlowBoard>(r)
  const old = b.access.agents as unknown
  if (old === 'all' || b.access.agentBase === undefined) b.access = { ...b.access, agentBase: old === 'all' ? 'edit' : 'none', agents: old === 'all' ? {} : (old as FlowBoard['access']['agents']) }
  return b
}
const placeOf = (r: Row): FlowPlace =>
  ({ ...(r['project_id'] ? { projectId: String(r['project_id']) } : { cardId: String(r['card_id']) }), ...(text(r['step_id']) ? { stepId: text(r['step_id'])! } : {}) })
const placeCols = (p: FlowPlace): [string | null, string | null, string | null] => ('projectId' in p ? [null, p.stepId ?? null, p.projectId] : [p.cardId, p.stepId ?? null, null])
const toNote = (r: Row): FlowNote => ({ ...placeOf(r), id: String(r['id']), at: Number(r['at']), by: String(r['by']), text: String(r['text']) })
const toDoc = (r: Row): FlowDocRow => ({
  ...placeOf(r),
  id: String(r['id']),
  ...(text(r['doc_id']) ? { docId: text(r['doc_id'])! } : {}),
  ...(text(r['url']) ? { url: text(r['url'])! } : {}),
  ...(text(r['name']) ? { name: text(r['name'])! } : {}),
  by: String(r['by']),
  at: Number(r['at'])
})
const toEvent = (r: Row): FlowEvent => ({
  id: String(r['id']),
  boardId: String(r['board_id']),
  ...(text(r['card_id']) ? { cardId: text(r['card_id'])! } : {}),
  ...(text(r['project_id']) ? { projectId: text(r['project_id'])! } : {}),
  at: Number(r['at']),
  by: String(r['by']),
  what: String(r['what']),
  ...(text(r['data']) ? { data: JSON.parse(String(r['data'])) as Record<string, unknown> } : {})
})

export function flowStore(db: DatabaseSync) {
  const all = <T>(sql: string, to: (r: Row) => T, ...p: (string | number | null)[]): T[] => (db.prepare(sql).all(...p) as Row[]).map(to)
  const one = <T>(sql: string, to: (r: Row) => T, ...p: (string | number | null)[]): T | undefined => {
    const r = db.prepare(sql).get(...p) as Row | undefined
    return r && to(r)
  }
  const run = (sql: string, ...p: (string | number | null)[]): void => void db.prepare(sql).run(...p)
  return {
    // When the old board was brought over (src/core/flow/migrate.ts); unset: it never was.
    migratedAt: (): number | undefined => one("SELECT value FROM flow_meta WHERE key = 'migrated_at'", (r) => Number(r['value'])),

    // ---------- what cards have spent (src/core/flow/spent.ts) ----------
    // Of every card the board ever had: its raw tokens.
    spent: (boardId: string): Map<string, number> =>
      new Map(all(`SELECT r.card_id, sum(${RAW}) AS tokens FROM flow_cards c JOIN receipts r ON r.card_id = c.id WHERE c.board_id = ? GROUP BY r.card_id`, (r): [string, number] => [String(r['card_id']), Number(r['tokens'])], boardId)),
    unmarkedReceipts: (since: number, after: number, limit: number): { id: number; messageId: string; agentId: string }[] =>
      all('SELECT id, message_id, agent_id FROM receipts WHERE id > ? AND at >= ? AND card_id IS NULL ORDER BY id LIMIT ?', (r) => ({ id: Number(r['id']), messageId: String(r['message_id']), agentId: String(r['agent_id']) }), after, since, limit),
    markReceipt: (id: number, cardId: string): void => run('UPDATE receipts SET card_id = ? WHERE id = ?', cardId, id),
    // Which migration's receipts were gone over: one run again is filled again.
    spentFilledSince: (): number | undefined => one("SELECT value FROM flow_meta WHERE key = 'spent_filled'", (r) => Number(r['value'])),
    spentFilled: (since: number): void => run("INSERT OR REPLACE INTO flow_meta (key, value) VALUES ('spent_filled', ?)", String(since)),

    // Cards a session began on. A message sent and never heard didn't begin one.
    startedCards: (boardId: string): Set<string> =>
      new Set(all(
        `SELECT DISTINCT w.card_id FROM flow_works w JOIN flow_cards c ON c.id = w.card_id
          WHERE c.board_id = ? AND (w.state <> 'ended' OR json_extract(w.data, '$.sent') IS NULL OR json_extract(w.data, '$.sent.heard'))`,
        (r) => String(r['card_id']), boardId
      )),

    // ---------- boards ----------
    boards: (): FlowBoard[] => all('SELECT data FROM flow_boards WHERE archived_at IS NULL ORDER BY position', toBoard),
    archivedBoards: (): FlowBoard[] => all('SELECT data FROM flow_boards WHERE archived_at IS NOT NULL ORDER BY archived_at DESC', toBoard),
    board: (id: string): FlowBoard | undefined => one('SELECT data FROM flow_boards WHERE id = ?', toBoard, id),
    saveBoard: (b: FlowBoard): void => run('INSERT OR REPLACE INTO flow_boards (id, position, archived_at, data) VALUES (?, ?, ?, ?)', b.id, b.position, b.archivedAt ?? null, JSON.stringify(b)),

    // ---------- cards ----------
    // What the board shows: everything open, and what finished lately.
    cards: (boardId: string, now = Date.now()): FlowCard[] =>
      all('SELECT data FROM flow_cards WHERE board_id = ? AND archived_at IS NULL AND (done_at IS NULL OR done_at >= ?) ORDER BY position', whole<FlowCard>, boardId, now - FLOW_DONE_KEEP_MS),
    // What it doesn't show: put away by hand, or finished longer ago than that.
    archived: (boardId: string, limit: number, now = Date.now()): FlowCard[] =>
      all('SELECT data FROM flow_cards WHERE board_id = ? AND (archived_at IS NOT NULL OR done_at < ?) ORDER BY coalesce(archived_at, done_at) DESC LIMIT ?', whole<FlowCard>, boardId, now - FLOW_DONE_KEEP_MS, limit),
    // The same, without reading them: newest first, each with when it left. Many can have left at the same moment.
    awayIds: (boardId: string, now = Date.now()): { id: string; at: number }[] =>
      all('SELECT id, coalesce(archived_at, done_at) AS at FROM flow_cards WHERE board_id = ? AND (archived_at IS NOT NULL OR done_at < ?) ORDER BY at DESC, id', (r) => ({ id: String(r['id']), at: Number(r['at']) }), boardId, now - FLOW_DONE_KEEP_MS),
    awayCount: (boardId: string, now = Date.now()): number =>
      one('SELECT count(*) AS n FROM flow_cards WHERE board_id = ? AND (archived_at IS NOT NULL OR done_at < ?)', (r) => Number(r['n']), boardId, now - FLOW_DONE_KEEP_MS) ?? 0,
    // Every card the board ever had.
    everyCard: (boardId: string): FlowCard[] => all('SELECT data FROM flow_cards WHERE board_id = ? ORDER BY position', whole<FlowCard>, boardId),
    // By the start of its id, dashes left out, whether the board still shows it or not.
    cardsByCode: (boardId: string, code: string): FlowCard[] => all("SELECT data FROM flow_cards WHERE board_id = ? AND substr(replace(id, '-', ''), 1, ?) = ?", whole<FlowCard>, boardId, code.length, code),
    // The cards with a subtask whose id starts like this.
    cardsByStepCode: (boardId: string, code: string): FlowCard[] =>
      all("SELECT c.data FROM flow_cards c JOIN flow_steps s ON s.card_id = c.id WHERE c.board_id = ? AND substr(replace(s.id, '-', ''), 1, ?) = ?", whole<FlowCard>, boardId, code.length, code),
    cardsOfProject: (projectId: string): FlowCard[] => all('SELECT data FROM flow_cards WHERE project_id = ? ORDER BY position', whole<FlowCard>, projectId),
    // What a project's progress takes of each of its cards, the ones the board no longer shows too.
    // `today`: what was done of each card from `since` on, as the sum counts it.
    projectCards: (boardId: string, since = Infinity): { id: string; projectId: string; done: boolean; archived: boolean; steps: [number, number]; today: number }[] =>
      all(
        `SELECT c.id, c.project_id, c.done_at, c.archived_at, count(s.id) AS total, count(s.done_at) AS done, group_concat(s.done_at) AS moments
           FROM flow_cards c LEFT JOIN flow_steps s ON s.card_id = c.id WHERE c.board_id = ? AND c.project_id IS NOT NULL GROUP BY c.id`,
        (r) => ({ id: String(r['id']), projectId: String(r['project_id']), done: r['done_at'] !== null, archived: r['archived_at'] !== null, steps: [Number(r['done']), Number(r['total'])] as [number, number],
          today: doneSince(since, r['done_at'] === null ? undefined : Number(r['done_at']), Number(r['total']), r['moments'] ? String(r['moments']).split(',').map(Number) : []) }), boardId
      ),
    // Everything written on a board's cards, to search in: a card has several rows. `docId`: a document hung there,
    // whose name is the caller's to read, as far as whoever searches may. `vals`: the card's fields.
    texts: (boardId: string): { cardId: string; text?: string; docId?: string; vals?: FlowCard['vals'] }[] =>
      all(
        `SELECT c.id AS card_id, coalesce(json_extract(c.data, '$.title'), '') || char(10) || coalesce(json_extract(c.data, '$.description'), '') AS text, NULL AS doc_id, json_extract(c.data, '$.vals') AS vals FROM flow_cards c WHERE c.board_id = ?1
         UNION ALL SELECT c.id, json_extract(s.data, '$.title') || char(10) || coalesce(json_extract(s.data, '$.notes'), '') || char(10) || coalesce(json_extract(s.data, '$.result'), ''), NULL, NULL FROM flow_steps s JOIN flow_cards c ON c.id = s.card_id WHERE c.board_id = ?1
         UNION ALL SELECT c.id, n.text, NULL, NULL FROM flow_notes n JOIN flow_cards c ON c.id = n.card_id WHERE c.board_id = ?1
         UNION ALL SELECT c.id, coalesce(d.name, '') || char(10) || coalesce(d.url, ''), d.doc_id, NULL FROM flow_docs d JOIN flow_cards c ON c.id = d.card_id WHERE c.board_id = ?1`,
        (r) => ({ cardId: String(r['card_id']), ...(text(r['text']) ? { text: text(r['text'])! } : {}), ...(text(r['doc_id']) ? { docId: text(r['doc_id'])! } : {}), ...(r['vals'] ? { vals: JSON.parse(String(r['vals'])) as FlowCard['vals'] } : {}) }), boardId
      ),
    // Of every board, what reached the end between these two moments, oldest first.
    finishedBetween: (from: number, to: number): FlowCard[] =>
      all('SELECT data FROM flow_cards WHERE archived_at IS NULL AND done_at BETWEEN ? AND ? ORDER BY done_at', whole<FlowCard>, from, to),
    card: (id: string): FlowCard | undefined => one('SELECT data FROM flow_cards WHERE id = ?', whole<FlowCard>, id),
    saveCard: (c: FlowCard): void =>
      run(
        'INSERT OR REPLACE INTO flow_cards (id, board_id, stage_id, asked_by, lead, project_id, position, done_at, archived_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        c.id, c.boardId, c.stageId, c.askedBy, c.lead ?? null, c.projectId ?? null, c.position, c.doneAt ?? null, c.archivedAt ?? null, JSON.stringify(c)
      ),
    // For good, with all that hangs on it. The cards that waited for it are the caller's to free.
    dropCard(id: string): void {
      for (const t of ['flow_steps', 'flow_works', 'flow_notes', 'flow_docs', 'flow_events']) run(`DELETE FROM ${t} WHERE card_id = ?`, id)
      run('DELETE FROM flow_cards WHERE id = ?', id)
    },

    // ---------- steps ----------
    steps: (cardId: string): FlowStep[] => all('SELECT data FROM flow_steps WHERE card_id = ? ORDER BY position', whole<FlowStep>, cardId),
    // In no order (sorting them cost more than reading them): the rules index them by position.
    stepsOf: (boardId: string, now = Date.now()): FlowStep[] =>
      all(
        'SELECT s.data FROM flow_steps s JOIN flow_cards c ON c.id = s.card_id WHERE c.board_id = ? AND c.archived_at IS NULL AND (c.done_at IS NULL OR c.done_at >= ?)',
        whole<FlowStep>, boardId, now - FLOW_DONE_KEEP_MS
      ),
    step: (id: string): FlowStep | undefined => one('SELECT data FROM flow_steps WHERE id = ?', whole<FlowStep>, id),
    saveStep: (s: FlowStep): void => run('INSERT OR REPLACE INTO flow_steps (id, card_id, who, done_at, position, data) VALUES (?, ?, ?, ?, ?, ?)', s.id, s.cardId, s.who ?? null, s.doneAt ?? null, s.position, JSON.stringify(s)),
    // Its documents go with it; what was said about it stays, on the card.
    dropStep(id: string): void {
      run('UPDATE flow_notes SET step_id = NULL WHERE step_id = ?', id)
      run('DELETE FROM flow_docs WHERE step_id = ?', id)
      run('DELETE FROM flow_steps WHERE id = ?', id)
    },

    // ---------- an agent's sessions on a card ----------
    works: (cardId: string): FlowWork[] => all('SELECT data FROM flow_works WHERE card_id = ? ORDER BY started_at', whole<FlowWork>, cardId),
    openWorks: (): FlowWork[] => all("SELECT data FROM flow_works WHERE state <> 'ended' ORDER BY started_at", whole<FlowWork>),
    // Ended ones too: a message that was lost rests a card with no session left open.
    resting: (now: number): FlowWork[] => all("SELECT data FROM flow_works WHERE json_extract(data, '$.restUntil') > ?", whole<FlowWork>, now),
    // When each agent's last turn ended.
    turns: (): Map<string, number> =>
      new Map(all("SELECT agent_id, max(coalesce(json_extract(data, '$.turnAt'), json_extract(data, '$.endedAt'), 0)) AS at FROM flow_works GROUP BY agent_id", (r) => [String(r['agent_id']), Number(r['at'])] as const)),
    workByMessage: (messageId: string): FlowWork | undefined => one('SELECT data FROM flow_works WHERE message_id = ? ORDER BY started_at DESC LIMIT 1', whole<FlowWork>, messageId),
    saveWork: (w: FlowWork): void =>
      run('INSERT OR REPLACE INTO flow_works (id, card_id, agent_id, message_id, state, started_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)', w.id, w.cardId, w.agentId, w.messageId, w.state, w.startedAt, JSON.stringify(w)),

    // ---------- a person who leaves ----------
    // The board is the team's: what they asked for stays, now asked by the owner and marked shared (someone else wrote
    // it, so the owner's own accounts and documents are not for it). What they held for others is let go. "It is with you"
    // is worked out again by the caller (settleBoards, src/core/flow/with-you.ts): it takes the rules.
    dropPerson(id: string, ownerId: string, now = Date.now()): void {
      for (const c of all('SELECT data FROM flow_cards', whole<FlowCard>)) {
        const next: FlowCard = { ...c, people: c.people.filter((x) => x !== id) }
        if (c.askedBy === id) {
          next.askedBy = ownerId
          next.shared = true
          next.fell = { to: ownerId, at: now, from: id }
          // Their threads are in the DM that leaves with them: the engine opens others in the owner's.
          for (const w of this.works(c.id)) {
            if (w.state === 'ended') continue
            const { stuck: _s, asked: _a, ...rest } = w
            this.saveWork({ ...rest, state: 'ended', endedAt: now, cut: now, backs: 0, asks: 0 })
          }
        }
        if (next.lead === id) {
          delete next.lead
          delete next.pinned
          delete next.given
          delete next.took
          if (!next.doneAt && !next.archivedAt) next.noLead = 'new' // the board's admins hear of it
        }
        if (next.maker === id) delete next.maker
        // What was asked of them is asked of the owner; "it is with you" just goes.
        if (next.you?.who === id) {
          if (next.you.for === 'steps') delete next.you
          else next.you = { ...next.you, who: ownerId }
        }
        if (JSON.stringify(next) !== JSON.stringify(c)) this.saveCard(next)
      }
      for (const s of all('SELECT data FROM flow_steps', whole<FlowStep>)) {
        const next = { ...s }
        const asker = this.card(s.cardId)?.askedBy ?? ownerId // the owner by now, if it was them
        // With no name it would be the lead's, an agent's: what a person had to do stays with a person.
        if (next.who === id) {
          next.who = asker
          next.given = { by: 'app', at: now, from: id } // no one gave it: they hear of it, once
        }
        if (next.wait?.kind === 'person' && next.wait.about === id) next.wait = { ...next.wait, about: asker }
        if (JSON.stringify(next) !== JSON.stringify(s)) this.saveStep(next)
      }
      for (const b of all('SELECT data FROM flow_boards', toBoard)) {
        const listed = id in b.access.people || b.stages.some((s) => s.people.includes(id))
        if (!listed) continue
        delete b.access.people[id]
        // A stage with nobody listed is open to anyone: one that was theirs alone goes to the owner instead.
        for (const s of b.stages) if (s.people.includes(id)) s.people = s.people.length > 1 ? s.people.filter((x) => x !== id) : [ownerId]
        this.saveBoard({ ...b, version: b.version + 1 })
      }
      for (const p of all('SELECT data FROM flow_projects', whole<FlowProject>)) {
        if (p.lead !== id) continue
        const { lead: _l, ...rest } = p
        this.saveProject(rest)
      }
    },

    // ---------- an agent deleted for good ----------
    // What it was to do is free for others; what it did, and who led what is finished, keeps its name. "It is with you"
    // is the caller's to work out again, as above.
    dropAgent(id: string, ownerId: string, now = Date.now()): void {
      for (const w of all("SELECT data FROM flow_works WHERE agent_id = ? AND state <> 'ended'", whole<FlowWork>, id)) this.saveWork({ ...w, state: 'ended', endedAt: now, cut: now })
      for (const c of all('SELECT data FROM flow_cards WHERE done_at IS NULL', whole<FlowCard>)) {
        const next: FlowCard = { ...c, people: c.people.filter((x) => x !== id) }
        if (next.lead === id) {
          delete next.lead
          delete next.pinned
          delete next.reseat
          if (!next.archivedAt && !next.suggestedBy) next.noLead = 'new' // the board's admins hear of it
        }
        if (next.maker === id) delete next.maker
        if (JSON.stringify(next) !== JSON.stringify(c)) this.saveCard(next)
      }
      // With no name, a step is the lead's; a person who leads it hears that it is theirs now.
      for (const { who: _w, ...s } of all('SELECT data FROM flow_steps WHERE who = ? AND done_at IS NULL', whole<FlowStep>, id)) {
        const lead = this.card(s.cardId)?.lead
        this.saveStep({ ...s, ...(lead ? { fell: { to: lead, at: now, from: id } } : {}) })
      }
      for (const b of all('SELECT data FROM flow_boards', toBoard)) {
        if (!(id in b.access.agents) && !b.stages.some((s) => s.people.includes(id))) continue
        delete b.access.agents[id]
        // A stage with nobody listed is open to anyone: one that was its alone goes to the owner instead.
        for (const s of b.stages) if (s.people.includes(id)) s.people = s.people.length > 1 ? s.people.filter((x) => x !== id) : [ownerId]
        this.saveBoard({ ...b, version: b.version + 1 })
      }
      for (const { lead, ...p } of all('SELECT data FROM flow_projects WHERE done_at IS NULL', whole<FlowProject>)) if (lead === id) this.saveProject(p)
    },

    // ---------- projects ----------
    projects: (boardId: string): FlowProject[] => all('SELECT data FROM flow_projects WHERE board_id = ? ORDER BY position', whole<FlowProject>, boardId),
    project: (id: string): FlowProject | undefined => one('SELECT data FROM flow_projects WHERE id = ?', whole<FlowProject>, id),
    saveProject: (p: FlowProject): void => run('INSERT OR REPLACE INTO flow_projects (id, board_id, position, done_at, data) VALUES (?, ?, ?, ?, ?)', p.id, p.boardId, p.position, p.doneAt ?? null, JSON.stringify(p)),
    dropProject(id: string): void {
      for (const t of ['flow_notes', 'flow_docs', 'flow_events']) run(`DELETE FROM ${t} WHERE project_id = ?`, id)
      run('DELETE FROM flow_projects WHERE id = ?', id)
    },

    // ---------- the plan ----------
    plan: (id: string): FlowPlan | undefined => one('SELECT data FROM flow_plans WHERE id = ?', whole<FlowPlan>, id),
    // There is one of each at most.
    activePlan: (boardId: string): FlowPlan | undefined => one("SELECT data FROM flow_plans WHERE board_id = ? AND state = 'active'", whole<FlowPlan>, boardId),
    proposedPlan: (boardId: string): FlowPlan | undefined => one("SELECT data FROM flow_plans WHERE board_id = ? AND state = 'proposed'", whole<FlowPlan>, boardId),
    // Newest first.
    plans: (boardId: string, limit: number): FlowPlan[] => all('SELECT data FROM flow_plans WHERE board_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?', whole<FlowPlan>, boardId, limit),
    savePlan: (p: FlowPlan): void => run('INSERT OR REPLACE INTO flow_plans (id, board_id, state, created_at, data) VALUES (?, ?, ?, ?, ?)', p.id, p.boardId, p.state, p.createdAt, JSON.stringify(p)),

    // ---------- notes, documents and what happened ----------
    notes: (p: { cardId: string } | { projectId: string }): FlowNote[] =>
      'cardId' in p ? all('SELECT * FROM flow_notes WHERE card_id = ? ORDER BY at', toNote, p.cardId) : all('SELECT * FROM flow_notes WHERE project_id = ? ORDER BY at', toNote, p.projectId),
    note: (id: string): FlowNote | undefined => one('SELECT * FROM flow_notes WHERE id = ?', toNote, id),
    saveNote: (n: FlowNote): void => run('INSERT OR REPLACE INTO flow_notes (id, card_id, step_id, project_id, at, by, text) VALUES (?, ?, ?, ?, ?, ?, ?)', n.id, ...placeCols(n), n.at, n.by, n.text),
    dropNote: (id: string): void => run('DELETE FROM flow_notes WHERE id = ?', id),
    docs: (p: { cardId: string } | { projectId: string }): FlowDocRow[] =>
      'cardId' in p ? all('SELECT * FROM flow_docs WHERE card_id = ? ORDER BY at', toDoc, p.cardId) : all('SELECT * FROM flow_docs WHERE project_id = ? ORDER BY at', toDoc, p.projectId),
    doc: (id: string): FlowDocRow | undefined => one('SELECT * FROM flow_docs WHERE id = ?', toDoc, id),
    docPlaces: (docId: string): FlowDocRow[] => all('SELECT * FROM flow_docs WHERE doc_id = ?', toDoc, docId),
    saveDoc: (d: FlowDocRow): void =>
      run('INSERT OR REPLACE INTO flow_docs (id, card_id, step_id, project_id, doc_id, url, name, by, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', d.id, ...placeCols(d), d.docId ?? null, d.url ?? null, d.name ?? null, d.by, d.at),
    dropDoc: (id: string): void => run('DELETE FROM flow_docs WHERE id = ?', id),
    // Documents that are going away with their owner leave every card and project.
    unlinkDocs: (docIds: string[]): void => docIds.forEach((id) => run('DELETE FROM flow_docs WHERE doc_id = ?', id)),
    // How many notes and documents each card of a board has: what its front shows.
    counts: (boardId: string): { cardId: string; notes: number; docs: number }[] =>
      all(
        `SELECT c.id, (SELECT count(*) FROM flow_notes n WHERE n.card_id = c.id) AS notes, (SELECT count(*) FROM flow_docs d WHERE d.card_id = c.id) AS docs
           FROM flow_cards c WHERE c.board_id = ? AND c.archived_at IS NULL`,
        (r) => ({ cardId: String(r['id']), notes: Number(r['notes']), docs: Number(r['docs']) }), boardId
      ),
    // Of a card or a project, oldest first: in the order they were written, for several can share a moment.
    events: (p: { cardId: string } | { projectId: string } | { boardId: string; limit: number }): FlowEvent[] =>
      'boardId' in p
        ? all('SELECT * FROM flow_events WHERE board_id = ? ORDER BY at DESC LIMIT ?', toEvent, p.boardId, p.limit)
        : 'cardId' in p
          ? all('SELECT * FROM flow_events WHERE card_id = ? ORDER BY at, rowid', toEvent, p.cardId)
          : all('SELECT * FROM flow_events WHERE project_id = ? ORDER BY at, rowid', toEvent, p.projectId),
    // The cards something happened to from then on, on every board, each one once.
    cardsWith: (what: FlowEvent['what'], since: number): FlowCard[] =>
      all('SELECT data FROM flow_cards WHERE id IN (SELECT card_id FROM flow_events WHERE at >= ? AND what = ?)', whole<FlowCard>, since, what),
    saveEvent: (e: FlowEvent): void =>
      run('INSERT OR REPLACE INTO flow_events (id, board_id, card_id, project_id, at, by, what, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', e.id, e.boardId, e.cardId ?? null, e.projectId ?? null, e.at, e.by, e.what, e.data ? JSON.stringify(e.data) : null)
  }
}
