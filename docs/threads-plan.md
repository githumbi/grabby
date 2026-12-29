# Comment threads, reply emails, team view · build plan

Local only until Joseph says otherwise. Branch `comment-threads`, nothing committed.

## What it adds

1. A thread under every comment: the team and the reviewer who wrote it can reply.
2. The reviewer can give an email next to their name; a team reply emails them a link that opens the page at that comment.
3. Team view on the site: opened with a private team link, shows every comment where it was made, with reply and mark-as-done.
4. A reviewer who comes back (next day, or from the email link on another device) sees their earlier comments and the replies.
5. Mark as done on the site and through MCP (`grabby_resolve` exists; `grabby_reopen` and `grabby_reply` are new).
6. The owner gets an email for new comments and for reviewer replies.

Decisions (Joseph, 29 Dec): email goes out through Resend; a reviewer sees only their own comments; the owner is alerted by email.

## Shared types (done, in `packages/grabby/src/core/types.ts`)

```ts
interface GrabbyReply { id: string; createdAt: number; text: string; author: { name: string | null; role: 'team' | 'reviewer' } }
GrabbyComment.replies?: GrabbyReply[]      // oldest first, written by the collector
GrabbyComment.pin?: { x: number; y: number } // now sent to and kept by the collector
CommentAuthor.email?: string               // reviewer's contact email; never exported
```

`formatExport` already prints replies.

## Collector API (packages/server)

Who is asking, for the two new routes:

- **team**: `Authorization: Bearer <admin token | ik_ inbox token>` that checks out. Also a local (non-public) collector reached from this machine with no `X-Grabby-Session` header.
- **reviewer**: no valid bearer token; passes `authorizeWrite` (project key + allowed origin) and sends `X-Grabby-Session: <id>[,<id>…]` (1 to 5 ids, each matching the comment id pattern). A reviewer only ever reaches comments whose `author.sessionId` is one of those ids and whose project matches.
- anything else: 401.

### `POST /v1/comments` (changed)

- Accepts `comment.author.email` (optional; trimmed, at most 254 chars, must look like an email, otherwise stored as absent) and `comment.pin` (`{x, y}`, both 0 to 1).
- An update from the same session keeps `replies`, `status`, `pin` (unless a new pin is sent) and takes the new `author` (so a newly given email is saved).

### `GET /v1/threads`

- team: every comment, all statuses, of the project that `X-Grabby-Key` names (all projects when no key), newest 500. Reply `{ role: 'team', comments }`.
- reviewer: their own comments, all statuses. Reply `{ role: 'reviewer', comments }`.
- Comments in the usual public shape (no `screenshotFile`). The reviewer shape also drops `origin` and `projectId`.
- Rate-limited like reads.

### `POST /v1/comments/:id/replies`

Body `{ reply: { id, text, name? } }`: `id` matches the comment id pattern, `text` trimmed 1 to 5000 chars, `name` at most 80.

- team: `author = { name: name || null, role: 'team' }`.
- reviewer: `author = { name: comment.author.name, role: 'reviewer' }` (the body's name is ignored). A reviewer reply on a resolved comment reopens it.
- Same reply id again: 200, nothing added (the browser may retry). More than 100 replies: 409. Unknown comment, or a reviewer who doesn't own it: 404.
- Reply `201 { ok: true, comment }`.
- Then, in `waitUntil`: a team reply emails the reviewer when the comment has an email; a reviewer reply emails the owner and posts to Slack/webhook when set.

### `PATCH /v1/comments/:id` (unchanged)

Team only. The site's "Mark as done" uses it.

### Storage

- `Storage.addReply(id, reply, opts?: { reopen?: boolean }): Promise<StoredComment | null>`: appends unless the reply id is already there, bumps `updatedAt`, returns the comment; null when the comment is gone.
- `ListFilter.sessionIds?: string[]`.
- All three back ends (memory, file, D1), pinned in `storage-contract.ts`.

### Email (`core/email.ts`, web APIs only)

```ts
interface EmailMessage { to: string; subject: string; text: string; html: string }
type EmailSender = (msg: EmailMessage) => Promise<boolean>
resendSender(apiKey, from, log): EmailSender   // POST https://api.resend.com/emails
```

- `HandlerDeps.email?: { send: EmailSender; owner?: string | null }`. Owner address: `deps.email.owner`, else the `alerts.email` setting (`GET/PUT /v1/admin/alerts` gain `email`).
- Environment, Node and Worker: `GRABBY_RESEND_KEY`, `GRABBY_EMAIL_FROM` (e.g. `Feedback <feedback@example.com>`), `GRABBY_OWNER_EMAIL`.
- Node with no key: a preview sender that writes each message to `<data-dir>/emails/<timestamp>-<n>.html` and logs the path. Nothing leaves the machine.
- Reviewer link: `<comment.origin><route>?grabby=<project public key>#grabby-c=<comment id>&grabby-s=<comment session id>`. Only built when `comment.origin` is one of the project's allowed origins (or a loopback origin on a local collector); otherwise the email carries no link. The session id in the fragment lets the reviewer see their thread on another device.
- Owner link: the same page with `#grabby-c=<id>` only, plus the inbox link when the collector knows its own address.
- All user text is HTML-escaped; subjects are single-line and capped.
- New-comment alerts (`scheduleAlert`) also email the owner, batched like Slack.

### MCP and `source.ts`

- `CommentSource.reply(id, text, name?)`: remote posts to the route above with the admin token; local appends to the file store (no email from there; the tool result says so).
- Tools: `grabby_reply { id, text }`, `grabby_reopen { ids }`. Reply name: `GRABBY_TEAM_NAME`, else none.

### Inbox page

Show a comment's replies and a reply box, if the Worker stays inside its 64 KB budget.

## Toolbar (packages/grabby)

- `core/identity/session.ts`: identity gains `email`; extra session ids adopted from an email link are kept in `grabby:v1:sessions`.
- `core/live/activation.ts`: reads `#grabby-team=<ik_…>` (saved in this browser, then removed from the address bar), `#grabby-c`, `#grabby-s`.
- `core/sync/threads.ts`: `GET /v1/threads` on start, on tab focus and every 60 s while the toolbar is open; posts replies; team status changes.
- `core/toolbar/thread-popover.ts`: the thread under a marker: comment, replies, reply box; Edit/Delete for the author; Mark as done/Reopen for the team.
- `core/overlay/markers.ts`: done markers are grey with a tick; a dot marks a thread with an unread reply.
- `core/grab.ts`: merges server threads into the list (own comments restored into history; other people's kept in memory for the team only); Finish review's Done no longer clears sent comments; the deep link scrolls to and opens its comment.
- Comment box: optional email field on the "Who is this from?" step.

## Team link

`https://<site>/?grabby=<public key>#grabby-team=<inbox token>`. The token is the same one the inbox link carries, so no new secret. It lives in the owner's browser storage for that site.

## Before a release (not part of the local build)

- `share` / `deploy cloudflare`: pass `GRABBY_RESEND_KEY` as a Worker secret, `GRABBY_EMAIL_FROM` and `GRABBY_OWNER_EMAIL` as vars; a CLI command that prints the team link.
- README section, changesets (grabby minor, server minor), size budgets.

## Round 2 (29 Dec, after Joseph's first look)

### R1. Remove "Finish review"

A comment is sent the moment it is saved, so the button confirms nothing the reviewer can't already see.

- Remove the toolbar's Finish review button and the finish sheet (`core/toolbar/finish-sheet.ts`, its wiring in `grab.ts` and `toolbar-renderer.ts`, its tests).
- Keep the delivery status in the toolbar ("Sending…", "✓ 3 sent"). When any comment failed, the status becomes a button, "Not sent · Try again", which re-queues the failed ones (what the sheet's Try again did).
- Keep the "Leave site?" warning for unsent work and the toast when a comment is sent or fails.
- Nothing is cleared from the reviewer's list any more, with or without threads.

### R2. Comment box and thread in the style of Figma's comments

Reference: Figma's canvas comments (current UI). Mobbin has no screens of them, so the values below are written from the product itself; compare side by side in a browser before calling it done. Markers keep their numbers and shape in this round.

Shared look: white card, radius 14px, shadow `0 2px 5px rgba(0,0,0,.15), 0 10px 24px rgba(0,0,0,.18)`, no visible border beyond a 0.5px hairline `rgba(0,0,0,.1)`; text `#1e1e1e` 13px/20px, secondary text `rgba(0,0,0,.5)` 11px; accent `#0d99ff` (use the existing `--grabby-accent` variable with this as the live-mode fallback only inside these two boxes); system font stack already in use.

Avatar: 24px circle with the author's first initial in white 11px semibold on a colour picked from a fixed list of 8 by hashing the name (anonymous: grey `#b3b3b3` with "?"). The team's replies use the same avatar style; no tinted left border any more.

**New comment box** (`comment-popover.ts`, mode `new`):
- One row: the writer's avatar (once a name is known), a text field with placeholder "Add a comment", and a round 28px send button (arrow up) on the right: grey `#e6e6e6` with a white arrow while empty, accent when there is text.
- The field starts one line high and grows with the text up to 6 lines, then scrolls. No keyboard hint line. Enter sends, Shift+Enter is a new line, Esc cancels (unchanged behaviour).
- The multi-element or area heading stays as a small secondary line above the row.
- The name and email step keeps its two fields and buttons, restyled to match (same card, fields with 8px radius and `#f5f5f5` fill, primary button in the accent).
- Mode `edit`: same row with the text filled in; below it Delete on the left (red text) and Cancel, Save on the right.

**Thread** (`thread-popover.ts`):
- Header, 40px: on the left what the comment is about (the plain description, 11px semibold, one line, ellipsis); on the right icon buttons, 28px hit area, 16px icons: a tick in a circle (team only: outline = "Mark as done", filled green = done, click to reopen; a reviewer sees the filled green tick with no click when done), a "…" menu (the author: Edit, Delete; a reviewer with no email: Email me replies), and close. Every icon button has `title` and `aria-label`. Hairline under the header.
- Messages: avatar on the left; to its right the name (13px semibold) and time (11px secondary) on one line, the text under them. 12px between messages, 12px side padding. The list scrolls inside the card past 320px.
- Reply row at the bottom, after a hairline: the writer's avatar, a field with placeholder "Reply", the same round send button. Enter sends. While sending, the button shows a disabled state; a failed send keeps the text.
- A team member with no saved name: a "Your name" field above the reply row, as now, in the new field style.
- The email field (from the "…" menu) replaces the reply row until saved or cancelled.

**Marker hover tip** (`markers.ts`): a white card in the same style instead of the dark tooltip: avatar, name and time on one line, the comment clipped to two lines, and "3 replies" in secondary text when there are any. No "Click to open" hint.

Rules: `h()` and `svgIcon()` only, no `innerHTML`; minimal copy (no explanatory text); keep every `data-grabby-*` hook the tests use or update the tests with it; dev (local) mode uses the same boxes.

## Round 3 (29 Dec, Joseph's second look)

The reader of these boxes is a client who is not technical: every action they can take is visible, and has a word next to its icon. No action hides in a menu.

### R3. Toolbar: no "sent" count

- Remove the "✓ 2 sent" and "Sending…" status from the toolbar. The toast after each comment already says it was sent.
- Keep one thing: when a comment failed, the toolbar shows the "Not sent · Try again" button (it is the only way to retry). It disappears once nothing is failed.

### R4. Thread: actions in the open, with words

- Remove the "…" menu from the thread header.
- Under the text of the author's own comment (the first message, only when the viewer wrote it): a row of two small buttons, each a 14px icon plus a word: pencil "Edit", bin "Delete". Secondary text colour, 12px, 8px gap between icon and word, 16px between the two; Delete turns red on hover and its icon and word are red-tinted at rest (`#b42318`). They are plain buttons with a 28px tall hit area, aligned with the message text (not under the avatar).
- "Email me replies" (a reviewer with no email saved) joins that same row as a third button with an envelope icon.
- Header, mark as done (team only): a button with the tick icon and the words "Mark as done"; once done it reads "Done" in green with a filled tick, and clicking it reopens (title and aria-label "Reopen"). A reviewer sees the same green "Done" as a label, not a button, when the comment is done; nothing when it is open.
- Header close stays an icon ("×"), with its `title` and `aria-label`.
- The send button stays a round arrow, with `title` and `aria-label` "Send".
- The comment box in edit mode keeps its worded Delete / Cancel / Save.

Keep or rename the `data-grabby-*` hooks and update the tests with them; the menu tests go.

## Round 4 (29 Dec): edit in place

Problem: Edit closes the thread card and opens the separate comment box, which is placed beside the whole element instead of beside the marker, so the box jumps.

- Edit happens inside the thread card; the card does not close, move or change width.
- Clicking Edit turns the pinned comment's text into the shared growing text field, filled with the comment and focused with the caret at the end. The Edit / Delete row is replaced by Cancel and Save (worded buttons, Save in the accent, on the right). Replies and the reply row stay where they are; the reply row is disabled while editing.
- Enter saves, Shift+Enter is a new line, Esc cancels the edit only (a second Esc closes the thread). Save with unchanged or empty text just leaves edit mode.
- Saving does what the comment box's edit does today (`commentPopover` `onSubmit` in edit mode in `grab.ts`): updates the text, re-sends to the collector, toast "Comment updated". The thread stays open showing the new text.
- A thread refresh from the collector while editing must not wipe what is being typed.
- The comment box's own edit mode stays for the cases without a thread (dev mode, older collectors).

## Round 5 (29 Dec): what goes to production first

Joseph's goal: when he needs clarity, he replies on a comment and the client can see it. Email is out for now. Decisions: the client sees every comment on a site that is set up for it; the client can mark a comment as done, which shows to the team as "Client approved" and does not close it; the comments list gets two tabs.

### Shared types (done before the agents start, in `packages/grabby/src/core/types.ts`)

```ts
GrabbyComment.approved?: { at: number; by: string | null }  // the reviewer marked it done; set by the collector
GrabbyReply.author.ref?: string                              // public ref of the reviewer who wrote the reply
```

A **public ref** is `'pub_' + first 16 hex chars of sha256(sessionId)`. It names a browser without being its key.

### R5. Collector (packages/server, plus the CLI in `packages/grabby/src/cli`)

- **Shared comments, per collector.** Env `GRABBY_SHARED_THREADS=1` (Node and Worker). When on, a reviewer's `GET /v1/threads` returns every comment of their project (newest 500), and `{ role: 'reviewer', shared: true, me: [<public ref of each session they sent>], comments }`. Off: as today, plus `shared: false` and `me`.
- **Never hand out another browser's key.** In any reviewer response, a comment that is not from one of the requester's sessions has `author.sessionId` replaced by its public ref, and `author.email` removed. Own comments keep the real session id. Team responses are unchanged.
- **Replies.** Reviewer replies store `author.ref` (public ref of the session that owns the comment when it is theirs, otherwise the first session they sent). With shared on, a reviewer may reply to any comment of their project; on someone else's comment the reply's name is the body's `name` (capped at 80), on their own it stays the comment author's name. A reviewer reply still reopens a resolved comment.
- **Client done.** `POST /v1/comments/:id/approval`, body `{ approved: boolean, name?: string }`. Reviewer only (own comment, or any in the project when shared is on; otherwise 404). Sets `approved = { at: now, by: name, ref }` (without a name, `by` is the comment author's name when they approve their own comment, else null) or removes it; status is not touched. Idempotent. Returns `{ ok, comment }` in the reviewer shape. Storage gets `setApproved(id, approved | null)` in all three back ends and the contract test. A team "reopen" (status open from resolved) leaves `approved` alone; a reviewer reply does not clear it either.
- **Export and MCP.** `formatExport` (in packages/grabby, owned by the toolbar agent) prints "client approved" on such comments; `grabby_list_comments` needs nothing else.
- **Email stays dormant.** No code removal: with no key nothing is sent. Do not add email to the deploy step.
- **Deploy and CLI.** `deploy cloudflare` passes `GRABBY_SHARED_THREADS` as a Worker var and keeps it on re-deploy; `grabby share` gains `--shared-comments` / `--no-shared-comments` (saved in `.grabby/config.json`, default off) and passes it through; new command `npx @githumbi/grabby team-link` prints `https://<first origin>/?grabby=<key>#grabby-team=<inbox token>` from `.grabby/config.json` (the token is in its saved `inbox` URL), with a line saying it is private.
- Tests for all of the above, including: a reviewer on a shared collector cannot delete, edit or attach to another browser's comment using the public ref.

### R6. Toolbar (packages/grabby/src/core, plus `capture/export.ts`)

- **No email UI.** Remove the email field from the name step and "Email me replies" from the thread; stop sending `author.email`. Keep reading the type.
- **Shared view.** Use `shared` and `me` from `/v1/threads`. With shared on, a reviewer's markers and list show everyone's comments (others kept in memory only, like the team's). Edit and Delete only on their own. They can reply on any; send their saved name with the reply; with no saved name, the "Your name" field appears with the first reply, as for the team. A reply shows "You" when its `author.ref` is in `me`.
- **Client done.** A reviewer sees a worded "Mark as done" button in the thread header (own comments, or any when shared); after it, green "Done", click again to undo. It calls the approval route. The team sees a green "Client approved" label beside their own "Mark as done" button, in the thread header and in the list row. When the team has marked it done, everyone sees "Done" as now.
- **List with two tabs** (live mode with threads): "All feedback" (or "Your feedback" for a reviewer who only sees their own) and "With replies". The second lists only threads that have replies, newest reply first, with the unread dot on rows that have a reply the viewer has not opened; its tab label carries the unread count, e.g. "With replies 2". The chosen tab is remembered for the tab session. Each row: who, the comment (2 lines), the last reply's author and first line when there are replies, time, "Done" / "Client approved".
- **Toolbar badge.** The comments button's badge shows the number of unread threads when there are any (red), otherwise the count as now.
- **Export.** "client approved" line in standard and detailed, " (client approved)" in compact.
- **Budget.** Removing the email UI frees room. If it still cannot fit, the script budget in `scripts/check-size.mjs` may go up to 58 KB (59392 B), no further; say so in the report.

## Round 6 (29 Dec): three tabs, the right count, image attachments

Asked for by Joseph after the 0.7.0 release. Target: 0.8.0.

### Shared types (done before the agents start, `packages/grabby/src/core/types.ts`)

```ts
interface GrabbyAttachment { id: string; type: string; width: number; height: number; localId?: string }
GrabbyComment.attachments?: GrabbyAttachment[]   // images the author attached; recorded by the collector on upload
GrabbyReply.attachments?: GrabbyAttachment[]
```

`localId` is browser-only (the image's key in this browser's IndexedDB until it is uploaded) and never sent.

### R7. Collector (packages/server)

- **Upload.** `PUT /v1/comments/:id/attachments/:aid?w=&h=[&reply=<replyId>]`, body = the image bytes. `:aid` matches the comment id pattern.
  - Reviewer (project key, allowed origin, `X-Grabby-Session`): to a comment only when one of their sessions wrote it; to a reply only when the reply's `author.ref` is the public ref of one of their sessions. Anything else: 404, the same as a missing comment.
  - Team (bearer token): only to a team reply (`reply` required).
  - The image is identified by its bytes (`sniffImage`: WebP, PNG, JPEG only), at most `maxImageBytes`, at most 3 per comment and 3 per reply (409 beyond). The same `:aid` again from its owner replaces the bytes. Rate-limited like screenshots.
  - On success the collector records `{ id, type, width, height }` in the comment's (or reply's) `attachments` and answers `{ ok: true }`.
- **Read.** `GET /v1/attachments/:aid`: the team, or a reviewer who may see the comment it belongs to (their own, or any in their project when shared comments are on). Bytes with the sniffed type, `Cache-Control: private, max-age=3600`, `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`.
- **Never from the browser's JSON.** `attachments` in a posted comment or reply body is ignored; only uploads create them (as with `screenshot`).
- **Storage.** `putAttachment(commentId, aid, data, meta, replyId?)`, `getAttachment(aid) → { commentId, data } | null`, removed with their comment. File store: `attachments/<aid>.<ext>` beside `screenshots/`. D1: a new table `attachments (id TEXT PRIMARY KEY, comment_id TEXT NOT NULL, data BLOB NOT NULL)` created with `CREATE TABLE IF NOT EXISTS` like the others, so existing databases gain it on first use and nothing else changes. Contract tests for all three back ends.
- **Advertise it.** `GET /v1/threads` adds `attachments: true`, so a toolbar only offers the button on a collector that has the routes.
- **Export, MCP, inbox.** `formatExport` (toolbar agent's file) prints attachment URLs; `grabby_get_comment` returns attachment images after the screenshot (at most 6 images in all); the inbox shows thumbnails under a comment and under replies, fetched with the token and shown from blob URLs (its CSP allows `blob:`), opening full size in a new tab.

### R8. Toolbar (packages/grabby/src/core)

- **Tabs.** The list has three: "Open" (not marked done by the team; a comment the client approved stays here with its "Client approved" tag), "With replies" (as now, with the red unread count), "Done" (marked done by the team). Counts beside "Open" and "Done". "Open" is the default; the chosen tab is remembered for the tab session. Empty tab: one short line.
- **Count on the toolbar button.** It shows the number of open comments the viewer can see (their own plus everyone's in team or shared view), not only the ones written in this browser. With unread replies it turns red and shows the unread count, as now.
- **Attach an image** to a new comment and to a reply, only when the collector's `/v1/threads` answer has `attachments: true`:
  - A visible button with icon and word, "Attach image", under the text field; it opens the file picker (`accept="image/*"`). Pasting an image into the field attaches it too. Up to 3; the button hides at 3.
  - Each chosen image is shown as a small preview (48px) with a "Remove" control before sending.
  - Before upload the image is decoded with `createImageBitmap`, scaled so its longest side is at most 1600px, and encoded as WebP (JPEG where WebP encoding is unavailable), reduced further until it is under 1.5 MB. A file that is not an image, or cannot be decoded, gets a toast: "That file isn't an image we can use."
  - **Previews and received images are drawn on `<canvas>`**, never set as an `<img src>`: a site's `img-src` policy would block `blob:` or the collector's address, and a canvas needs neither. Received images are fetched with the same headers as other thread calls, decoded and drawn. Clicking one in a thread shows it larger (up to the window, inside Grabby's own root, closed by click or Esc).
  - A comment's images go through the outbox after the comment itself, like its screenshot (kept in the existing IndexedDB store under the attachment id, retried, sent on the next visit if needed). A reply's images are uploaded right after the reply is accepted, with two retries; if they still fail, a toast says "The image couldn't be sent" and the reply stays.
  - While an upload is pending the image shows from the local copy; once the collector lists it, from the collector. Merging threads must not drop a local attachment that has not arrived yet.
  - A list row with images says "1 image" / "2 images" in its meta line.
- **Export.** In standard and detailed, a comment's and each reply's attachments are listed as `/v1/attachments/<id>` (role-first format for replies as now); compact adds " (+1 image)".
- **Budget.** The script budget may go up to 62 KB (63488 B) if needed; say so in the report.
