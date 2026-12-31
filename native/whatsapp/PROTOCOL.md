# tucano-whatsapp protocol

`tucano-whatsapp` links one WhatsApp number as a linked device and talks to the Tucano core over
its stdin and stdout. The TypeScript client is `src/core/whatsapp/link.ts`.

```
tucano-whatsapp -db <path> [-log-level debug|info|warn|error|none] [-device-name Tucano] [-calls]
tucano-whatsapp -version
```

- `-db`: this number's session database (SQLite). If it is missing, it is created with mode 0600
  and its folder with 0700. The path can't contain `?` or `#`. Each number has its own process and
  its own database.
- `-log-level`: defaults to `warn`. Logs go to **stderr** only. At `debug`, whatsmeow can log
  message contents.
- `-device-name`: the name the phone shows under "Linked devices".

## Framing

- Every line is one JSON object (UTF-8, `\n`-terminated), in both directions. stdout carries
  nothing else.
- **Request** (core → program): `{"id": <string|number>, "cmd": "<name>", ...fields}`. The
  command's fields sit next to `id` and `cmd`.
- **Response** (program → core): exactly one per request, with the same `id`:
  - `{"id": …, "ok": true, "result": {…}}`. `result` is `{}` when there is nothing to return.
  - `{"id": …, "ok": false, "error": {"code": "…", "message": "…", "messageId"?: "…"}}`
- A line that isn't JSON, or has no valid `id` (a string or a number, not null), gets an error
  with `"id": null`.
- **Event** (program → core, unsolicited): `{"event": "<name>", ...fields}`.
- Requests run concurrently, so responses can come back in a different order. If two requests
  must happen in order (for example, presence and then a send), wait for the first response.
- A panic inside a command becomes an `internal` error response, and the process keeps running.
- The process exits with code 0 when stdin ends, on SIGINT or SIGTERM, or after it answers
  `shutdown`. Requests still running get up to 5 s to answer. Then the connection and the
  database close.
- Times are Unix **milliseconds**. Chat ids are `<digits>@s.whatsapp.net`, or `<digits>@lid`
  while the phone number behind a hidden id is unknown. When a command takes a chat, plain
  digits (with or without `+`) also work. Group chats are `<digits>@g.us`, and every command that
  takes a `chat` accepts them. **Broadcast lists, status, channels and bots are not supported.**
  No event is ever emitted for them, and commands refuse them with `unsupported_chat`.

### Error codes

| code | meaning |
| --- | --- |
| `bad_request` | Missing or invalid fields. |
| `unknown_command` | No command has that name. |
| `not_connected` | The command needs a live, linked connection. |
| `not_linked` | No number is linked in this database (`contacts`, `contact`). |
| `unsupported_chat` | A broadcast list, status, channel or bot. |
| `too_large` | The file is over the limit. |
| `not_found` | The file to send isn't there or can't be read. |
| `timeout` | WhatsApp took too long (an upload or a download). |
| `unconfirmed` | The message was sent, but WhatsApp didn't confirm it in time, so it may have arrived. `messageId` holds its id. |
| `media_expired` | WhatsApp no longer has that file (HTTP 404/410). |
| `failed` | WhatsApp refused, or the network failed. |
| `internal` | A bug in the program. |

The TS client adds codes of its own: `no_answer` (no response before its time limit),
`exited` (the program died while the request was open), `stopped`, `not_running` and
`spawn_failed`.

## Events

### Lifecycle

| event | fields | when |
| --- | --- | --- |
| `ready` | `version`, `whatsmeow`, `linked`, `phone?` | Once, at start, after the database opens. |
| `connecting` | — | `connect` started a connection. |
| `qr` | `code`, `timeoutMs` | Linking by QR. Draw `code` as a QR. It rotates: the first lasts about 60 s, then about 20 s each (whatsmeow gives 6). |
| `pairing_code` | `code` | Linking by phone number. 8 characters, no dash, to type on the phone. |
| `paired` | `phone`, `lid?`, `platform?`, `businessName?` | The phone accepted the link. `connected` follows after WhatsApp's one restart. |
| `connected` | `phone`, `lid?`, `pushName?` | Logged in and live (after linking, and after every reconnect). |
| `disconnected` | `reason`, `loggedOut`, `reconnecting`, `detail?`, `expiresInSec?` | See below. |
| `history` | `type`, `chats`, `messages`, `progress?` | A history batch was delivered (its `contact` and `message` events came first). `type` is WhatsApp's: `INITIAL_BOOTSTRAP`, `RECENT`, `PUSH_NAME`, `ON_DEMAND`, … |

`disconnected.reason`:

| reason | loggedOut | reconnecting | meaning |
| --- | --- | --- | --- |
| `network` | false | true | A temporary drop. The program tries again on its own, waiting 2 s × the number of failures, up to 60 s. `connected` comes when it's back. |
| `logged_out` | true | false | WhatsApp ended the link: removed from the phone, or 401/403/406. The keys are already erased. Only a new QR link brings it back. Also sent after a `logout` request (`detail: "requested"`). |
| `replaced` | false | false | Another program opened the same link (WhatsApp's stream error 440). The keys stay. |
| `temp_banned` | false | false | WhatsApp blocked the number for a while (`expiresInSec`). |
| `client_outdated` | false | false | WhatsApp says this build is too old. Update whatsmeow. |
| `connect_failed` | false | false | The connection couldn't be made, or WhatsApp refused it. `detail` says why. |
| `qr_timeout` | false | false | No one scanned (or typed the code) before the codes ran out. |
| `pair_failed` | false | false | Linking failed: WhatsApp refused the phone number, or the phone sent an error. |
| `requested` | false | false | After a `disconnect` request. |

After any reason except `network`, the program stays disconnected until the next `connect`.

### `message`

Something a person reads, in a one-to-one chat or a group, live or from history.

```json
{"event":"message","id":"3EB0…","chat":"5511911112222@s.whatsapp.net","phone":"5511911112222",
 "fromMe":false,"ours":false,"pushName":"Alice","at":1765000000000,"live":true,"offline":true,
 "content":{"type":"image","text":"caption","media":{"kind":"image","mime":"image/jpeg","size":48211,"ref":"…"}},
 "quoted":{"id":"3EB0…","fromMe":true,"sender":"5511900000000","content":{"type":"text","text":"…"}}}
```

- `fromMe`: sent from this number. That includes a person answering on the phone. Messages a
  person sends from the phone (or another linked device) **are reported**, so the core can pause
  agents.
- `ours`: this program sent it (within the last 1000 sends of this process). WhatsApp doesn't echo
  a device's own sends, so this mostly marks history copies.
- `pushName`: the name the sender chose for themselves (absent when `fromMe`).
- `live`: false for history (after linking, or after `request_history`). History never wakes
  anyone.
- `offline`: live, but part of the backlog delivered right after connecting. The flag stays on until
  WhatsApp says the backlog is over, and for no more than 90 s.
- `content.type`: `text | image | video | audio | sticker | document | location | contact | poll`.
  - `text`: the words, or the caption of an image, video or document.
  - `media`: `kind` (`image | video | audio | sticker | document`), `mime`, `fileName?` (only a
    name, never a path, at most 120 characters), `size?` (the size the sender declared, in bytes),
    `seconds?`, `voice?` (a voice note), and `ref`, an opaque string to pass to `download`. Keep
    `ref` with the message: a file can still be downloaded later, even after a restart.
  - `poll`: `name`, `options[]`, `selectableCount`.
  - `location` and `contact` carry no details.
- Groups only (`chat` ends in `@g.us`; `phone` is empty):
  - `group`: `true`.
  - `sender`: the author's id (the phone id when known, else `…@lid`).
  - `senderPhone`: the author's phone digits, when known.
  - `mentions[]`: the people the message @-mentions, as ids like `sender`.
  - `mentionsMe`: `true` when this number (its phone id or hidden id) is one of them.
  - `pushName` is the author's own name, and `quoted.fromMe` is true when the quoted message is this
    number's.
- `quoted`: the message this one answers. Its `content` has no `ref`.
- Messages that aren't for reading (protocol messages, poll votes, unknown kinds) are dropped.
  Wrapped content (disappearing chats, view once, captioned documents) is unwrapped.

### `change`

Something happened to a message that already exists. Only live changes are reported. The
program's own reactions, edits and deletes are not reported, because the core already knows them.

```json
{"event":"change","kind":"reaction","chat":"…","phone":"…","target":"<message id>","fromMe":false,"emoji":"👍","at":…}
```

- `kind: "edit"`: `content` holds the new content.
- `kind: "delete"`: deleted for everyone.
- `kind: "reaction"`: `emoji` (an empty string means the reaction was taken back).
- `fromMe`: done from this number's phone or another device.

### `contact`

```json
{"event":"contact","chat":"…","phone":"…","name":"Saved name","pushName":"Their own name","businessName":"…","lastAt":…}
```

Every field except `chat` is optional, and each event carries only what changed. Sources: the
phone's address book (`name`), profile names (`pushName`), business names, and history
conversations (`name`, `lastAt`). Merge them by `chat`. A group's name (its subject) comes as
`{"event":"contact","chat":"…@g.us","name":"…"}`: from the history conversation, and, for a live
group message, once per process for each group (the program asks WhatsApp without holding the
message back). A saved `name` wins over `pushName`.

## Commands

| cmd | fields | result |
| --- | --- | --- |
| `ping` | — | `{pong: true, version}` |
| `status` | — | `{state, linked, phone?, lid?, pushName?}`. `state` is `disconnected | connecting | pairing | connected`. |
| `connect` | `phone?`, `onlyLinked?` | `{linked, started, state}`. With no link yet: `qr` events follow, or one `pairing_code` when `phone` (the full international number) is given. `onlyLinked: true` (the app starting) does nothing when there is no link (`started: false`). Calling it while already connecting or connected also returns `started: false`. |
| `disconnect` | — | `{}`. Closes the connection and keeps the link. |
| `logout` | — | `{told}`. Unlinks: tells WhatsApp when connected (`told: true`) and erases the keys either way. |
| `shutdown` | — | `{}`. Then the process exits with code 0. |
| `send_text` | `chat`, `text`, `reply?`, `mentions?` | `{messageId, at}` |
| `send_file` | `chat`, `path`, `kind`, `mime`, `fileName?`, `caption?`, `voice?`, `reply?` | `{messageId, at}` |
| `send_poll` | `chat`, `name`, `options[]`, `selectableCount` | `{messageId, at}` |
| `react` | `chat`, `target: {id, fromMe}`, `emoji` | `{messageId, at}`. `emoji: ""` takes the reaction back. |
| `edit` | `chat`, `target`, `text` | `{messageId, at}`. Only for this number's own messages (WhatsApp allows about 20 min). |
| `revoke` | `chat`, `target` | `{messageId, at}`. Deletes for everyone. Only for this number's own messages. |
| `mark_read` | `chat`, `ids[]` | `{}`. Up to 200 ids. Only mark what the other person wrote. |
| `presence` | `chat`, `state` | `{}`. `state` is `composing`, `recording` or `paused`. |
| `download` | `ref`, `path`, `maxBytes?` | `{path, size, mime}` |
| `request_history` | `chat`, `before: {id, fromMe, at}`, `count?` | `{}`. Asks the phone for up to 50 messages older than `before`. They arrive later as `message` events with `live: false`, followed by a `history` event of type `ON_DEMAND`. |
| `check_phone` | `phone` | `{exists, chat?, phone?}`. Whether the number is on WhatsApp, and its chat id. |
| `groups` | — | `{groups: [{chat, name, participants[], admins[]}]}`. The groups this number is in, from WhatsApp (needs a connection). Participants and admins are ids, the phone id when known. |
| `contacts` | — | `{contacts: [{chat, phone?, name?, pushName?, businessName?}]}`. Read from the database, so it works without a connection once linked. |
| `contact` | `chat` | `{contact: {…} | null}` |

Details:

- `reply` is `{id, fromMe, text, sender?}`. In a group, `sender` is the quoted message's author (a
  message's `sender` id) when it isn't this number. `text` is the line shown inside the quote. If it's empty, the
  quote shows `…`.
- `send_text` `mentions` is a list of phone numbers (digits) or ids of the people to @-mention. The
  program doesn't touch `text`: the caller writes `@5511999998888` in it.
- `react` `target` also takes `sender?` and `mark_read` takes `sender?` (the author), which WhatsApp
  needs in a group for messages that aren't this number's.
- `send_file`: `path` must be absolute. The file must be non-empty and at most 100 MB (the core
  enforces its own, lower, limit). `kind` is `image | video | audio | document`. An audio whose
  mime contains `ogg` or `opus` goes as a voice note (`audio/ogg; codecs=opus`) unless
  `voice: false`. Documents use `fileName`, or else the path's base name. `caption` is ignored for
  audio.
- `send_poll`: the question is required, with 2 to 12 different options. `selectableCount` is
  clamped to between 1 and the number of options.
- Sends time out after 60 s (the upload of a file gets 120 s of its own). A send that left
  without a confirmation answers `unconfirmed` with its `messageId`.
- `download`: `path` must be absolute. The file is written to `path + ".part"` with mode 0600 and
  renamed only when it is whole. If the declared size is over `maxBytes`, nothing is downloaded.
  The declared size is the sender's word, so `maxBytes` also holds while the bytes are written:
  past it the download stops and the part file is deleted (`too_large`). Errors never include the library's
  text, which can hold the file's signed address. Old media that WhatsApp has deleted answers
  `media_expired`. The program doesn't ask the phone to upload it again.
- `presence`: on every connect the program announces itself as "unavailable". It never announces
  "available", because that would stop the phone's own notifications. `presence` only sets typing
  or recording in one chat.

## Calls

Only when the program is started with `-calls`. Without the flag no call code is built around the
connection; messaging behaves as before and the commands below answer `calls_off`. With it, `ready`
carries `"calls": true`; if the call library can't attach, `ready` carries `"calls": false` and
`callsProblem`, and messages work as usual. `ready` comes before any client exists, so this is
checked on a client that never connects. Should it still fail on a real connection, a
`calls_status` event (`calls: false`, `callsProblem`) says so. The policy lives in the process: send
`calls_policy` again after each `ready`. `tucano-whatsapp -version` prints `calls` at the end of
its line when the program was built with call support.

An incoming call this program doesn't answer is **left alone**: it is never rejected, and it keeps ringing on the
phone. Outside the policy nothing at all is sent. Inside it, the call library says it is ringing here
too (`preaccept`) and may open the media path with silence, even if the core never answers; a call let
go of unanswered keeps that until the phone's end of call arrives or the connection closes. If the
network drops, the hang-up can't be sent and the caller's phone notices by itself.

Left alone without a word: every group call, every video call, a caller outside the policy, and a caller whose number
can't be told. Those are not reported either, except as
`call_skipped`. A caller known only by a hidden id (`@lid`) counts as told only when `all` is false
and `chats` names that `@lid`; its `call_ringing` has no `phone`.

Up to `maxCalls` calls are on at once on the number (1 unless the policy says otherwise, 3 at most),
each with its own voice connection, limits and end; every command and event names its call by `call`.
A call the policy allows while all of them are taken is left ringing like the others, and reported
once as `call_busy`. A new policy (fewer calls, off, a chat taken out) holds for the calls that ring
from then on: the ones already on stay until something ends them.

**Calls placed by this program** (`call_place`) are never left alone: however one ends, ringing
included (`call_hangup`, 45 s without an accept, shutdown, the connection being let go), it is hung up
on the person's phone. If the network is gone, the phone notices by itself. A placed call takes a slot
from the moment it is being placed, and works whatever `calls_policy` says about who may be answered;
only `maxCalls` applies. The core binds its `ref` to the call's id from `call_placed`, which comes
before every other event of that call (the command's reply travels apart from the events). When the
person picks up, `call_accepted` follows and the core sends `call_answer`, which connects the voice
and starts the talk.

The program connects to the voice service (ElevenLabs Agents) by itself, so a slow core never
stutters the sound. Audio is never written to disk and never crosses this protocol. The person's sound
reaches the voice service only once the greeting is playing: before that the voice hears silence.

### Commands

| cmd | fields | result |
| --- | --- | --- |
| `calls_policy` | `on`, `all`, `chats[]`, `except[]`, `maxCalls?` | `{}`. Who may be answered from now on, and how many calls at once (`maxCalls`: missing or under 1 is 1, over 3 is 3). `all`: every one-to-one chat but `except`; else only `chats`. Ids as in `message`. Until the first one, nobody. |
| `call_place` | `chat`, `ref` | `{}` once the offer has left. `chat` is a one-to-one chat id (a group is `bad_request`), `ref` the core's own name for the call, 1 to 100 characters. Placing has 15 s. Errors: `calls_off`, `not_connected`, `busy` (every slot taken), `bad_request`, `failed` (it couldn't be placed), `no_call` (cancelled before there was a call). |
| `call_answer` | `call`, `url`, `init`, `maxSeconds` | On a placed call, only after `call_accepted` (before: `bad_request`); nothing is answered, the talk starts. Otherwise `{}` once the call is answered. `url` is the voice service's signed `wss://` address and `init` the JSON object sent first on it (`conversation_initiation_client_data`). The call is answered only after the service is ready (5 s at most, else `voice_unavailable`, and it keeps ringing). |
| `call_hangup` | `call` or `ref` | `{}`. An incoming call not answered yet keeps ringing on the phone; this side just lets go of it. A placed call really ends, ringing included. `ref` cancels one still being placed (if it came into being, it has `call_placed` and `call_ended`; if not, `call_place` answers `no_call`), or finds the placed one; a `ref` not seen yet answers `no_call` and its `call_place` will too. |
| `call_tool_result` | `call`, `tool`, `result`, `isError?` | `{}`. Answers a `call_tool`. After 15 s (120 s for the tool named `pedir_ajuda`) the voice is told there was no answer, and a late result is `bad_request`; for a call that is over it is `no_call`. |

Errors of its own: `no_call` (it is over, or never was), `voice_unavailable`, `calls_off`, `busy`
(every call slot is taken).

### Events

| event | fields | when |
| --- | --- | --- |
| `call_ringing` | `call`, `chat`, `phone?`, `at` | A call inside the policy. The core answers it with `call_answer`, or does nothing. |
| `call_placed` | `ref`, `call` | The library took a `call_place`: it is ringing. Before any other event of the call. |
| `call_accepted` | `call` | The person picked up a placed call. Send `call_answer`. |
| `call_busy` | `call`, `chat`, `phone?`, `at` | A call inside the policy with every slot taken: it keeps ringing, neither answered nor rejected. Once per call; `chat` and `phone` as in `call_ringing`. |
| `call_skipped` | `reason` | `video`, `group`, `unknown_caller` or `policy`. No ids. |
| `call_started` | `call`, `conversation?` | Answered. `conversation` is the voice service's id. |
| `call_turn` | `call`, `who`, `text`, `fix?` | Something was said. `who`: `agent` or `person`. `fix: true` replaces the agent's last turn (it was cut off). |
| `call_tool` | `call`, `tool`, `name`, `args` | The voice asks for something. `tool` is the request's id. |
| `call_ended` | `call`, `reason`, `seconds`, `detail?`, `metrics` | Once per call that rang or was placed. `seconds` is 0 when the talk never started. |

A placed call ends as `not_answered` after 45 s without an accept, or when the person declines
(`detail`: `declined`); as `failed` when WhatsApp refuses it (`detail` starts `server:`), when it ends
before anything says why, or when the voice isn't ready within 10 s of the accept; as `hung_up` when
the person hangs up after picking up, even before the talk. `seconds` and `metrics` count from the
start of the talk, never the ringing.

An incoming call that rings for 100 s without an answer ends as `not_answered`, and so does one the person picks up
on their phone itself. When the connection goes, an answered or placed call is hung up and a ringing incoming one is left
alone (`disconnected`); messages still arrive for up to 2.5 s while that hang-up runs. When the voice
service closes normally, what it already said still plays, for up to 5 s. No sound from the person within
12 s of answering: a recorded apology plays before hanging up. If the caller's phone never confirms the
answer within 10 s, the call ends as `failed` (`the call never connected`), with no apology.

`call_ended.reason`: `hung_up` (the person), `agent` (the voice ended it), `requested`
(`call_hangup`), `limit`, `no_audio` (their sound never arrived, or stopped), `voice_lost` (the voice
service dropped), `not_answered` (it stopped ringing, or the person picked it up on their phone),
`disconnected`, `failed`.

`metrics`: `frames`, `firstFrameMs`, `lastFrameMs` (since answering, -1: none), `longestGapMs`,
`gaps` (over 200 ms), `lateMaxMs`, `voiceReadyMs`, `pauses` (times the voice went quiet because the
person started talking over it), `pausesKept` (of those, the ones that were speech), `overDb` (the
loudest the person was while the voice spoke, in dBFS; -99: never heard).
