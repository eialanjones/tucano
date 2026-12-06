# A goal fed by a source

A goal whose measure is `{ how: 'number', source: 'feed' }` does not get its readings from a person or an agent. A
system that knows the facts (an error tracker, a store, a CRM) posts them, computed the same way every time, and the
app keeps the latest post and shows it. The types are in `src/shared/goals.ts` (`GoalFeed`, `FeedDay`, `FeedItem`,
`FeedSignal`, `GoalFeedState`); the rules are in `src/core/goal-feed.ts`.

## Endpoint

`POST /feeds/v1/<goalId>` on a server, with `Authorization: Bearer <token>` and a JSON body (at most 256 KiB) shaped
like `GoalFeed` (`v: 1`). Answers: `204` taken, `400` the JSON is not a valid feed, `401` no token, `404` unknown goal
or wrong token (the same answer on purpose), `405` not a POST, `413` too big, `503` the core did not answer. There is no
cookie and no session: the token is the only thing that counts.

What is sent is cleaned field by field (limits on lengths and counts, numbers finite and not negative, only `https://`
links) and the cleaned copy is what is stored; unknown item or signal states are dropped.

## The key

The goal's key is the SHA-256 of the token, as lowercase hex, stored in the core's meta under `feedkey:<goalId>`.
The core only ever keeps the hash; whoever sets it up keeps the token (`feedKeyHash` in `goal-feed.ts` makes the hash).
No key stored means the door answers 404 for that goal.

## What the app does with a feed

- Keeps the latest feed in meta `feed:<goalId>`; the goals list sends it to the screen (`GoalsState.feeds`).
- Writes one reading per finished day (every entry of `days` but the last, which is the day in progress), with the id
  `feed:<goalId>:<day>`. A day that is sent again replaces its reading. Nothing is written when nothing changed.
- Never marks the goal reached: the number can be 0 one day and 30 the next. Manual readings are refused.

## Tasks for new occurrences

- The first feed ever for a goal opens no task: what was already happening is already in people's hands. Each item's
  `since` is only recorded. If the stored state is missing or unreadable, the next feed counts as the first one and opens no tasks.
- Later, an item that is `new` or `returned`, with a `since` not handled yet, opens ONE board task, if it reached 2 or
  more in 7 days (`value7`) or 5 or more events (`events7`). Below that it waits, unmarked, and is caught later if it
  grows. At most 3 tasks per feed; the rest wait for the next one.
- The task goes in the goal's first open epic, to the agent that had the previous task of that item (when it came back),
  else the epic's agent, else the goal's agent. The dispatcher hands it out like any other "to do" task.
