# @githumbi/grabby

## 0.8.0

### Minor Changes

- 2ff43a7: Image attachments, three tabs in the comments list, and the right count on the toolbar.
  
  - **Attach images.** A reviewer can attach up to 3 images to a comment or a reply with the "Attach image" button, or by pasting. Images are shrunk in the browser before upload and drawn on canvas, so a site's `img-src` policy needs no change. The inbox, `grabby_get_comment` and the export include them.
  - **Three tabs:** "Open", "With replies" and "Done", in place of "All feedback" and "With replies".
  - **Toolbar count:** the comments button shows how many open comments you can see, not only the ones written in this browser.
  - **Collector:** `PUT /v1/comments/:id/attachments/:aid` and `GET /v1/attachments/:aid`. A D1 collector gains an `attachments` table on first use; existing data is untouched.
  - **Fixes:** a thread opened low on the page keeps room for its replies; a file-based collector refuses a comment id that differs only in letter case from an existing one; two comments saved in the same millisecond each get their alert.
  
  An older collector keeps working with the new toolbar; "Attach image" appears once the collector is updated (re-run `npx @githumbi/grabby share`).

## 0.7.0

### Minor Changes

- 7eef221: Comment threads. Every comment now has a thread: the team and the reviewer can reply under it, and a reviewer who comes back finds their earlier comments and the replies.
  
  - **Team view on the site.** Open the site with your private team link (`npx @githumbi/grabby team-link` prints it) to see every comment where it was made, reply, and mark it done.
  - **Shared comments, per site.** `npx @githumbi/grabby share --shared-comments` lets every reviewer of that site see and reply to all of its comments (`GRABBY_SHARED_THREADS=1` on your own server). Off by default.
  - **Reviewers can mark a comment as done.** The team sees "Client approved"; the comment stays open until the team closes it.
  - **Comments list:** two tabs, "All feedback" and "With replies", with a count of unread replies that also shows on the toolbar.
  - **New look** for the comment box, the thread and the marker's hover card; every action is visible with a word beside its icon. A comment is edited in place.
  - **"Finish review" and the sent count are gone.** A comment is sent when it is saved; if one fails, the toolbar offers "Not sent · Try again".
  - **MCP:** `grabby_reply` and `grabby_reopen`; replies appear in `grabby_list_comments` and `pull`.
  - **Collector:** `GET /v1/threads`, `POST /v1/comments/:id/replies`, `POST /v1/comments/:id/approval`; a comment's marker position is kept, so it comes back in the same spot. Slack and webhook alerts now work on Cloudflare Workers (they used a fetch option the Workers runtime rejects).
  
  Existing collectors keep working with the new toolbar; threads appear once the collector is updated (re-run `npx @githumbi/grabby share`). No data is changed or lost by the update.

## 0.6.1

### Patch Changes

- 874389c: Dragging to select several elements, or an area, now works on pages that cancel `pointerdown` while Grabby is picking (to keep their own menus and dropdowns shut). Cancelling `pointerdown` stops the browser sending `mousemove` until the button is released, so Grabby never saw the drag and treated it as a click. Grabby now follows the drag with `pointermove` as well.

## 0.6.0

### Minor Changes

- dea0d95: Comment on several elements, or on an area, at once.
  
  - **Drag to select.** In comment mode, press and drag: a box follows the mouse and the elements it takes in are outlined in green as you go. Let go and one comment covers all of them ("3 elements: Button “Approve”, Button “Reject”, Text “Total”"). A drag that takes in a single element is an ordinary comment, and a plain click works as before.
  - **⌘-click (Ctrl-click on Windows and Linux)** adds elements one at a time; release the key to comment on them together.
  - **Areas.** A drag over empty space comments on that region ("Area in Card “Your plan”"), saved relative to the element around it.
  - Group and area comments get a green square marker; hovering it outlines every element (or the area) again, and clicking it edits the comment. Their screenshot shows just the selected region.
  - While picking, Grabby keeps presses from reaching the page, so dragging doesn't select text and pickers that open on pointer-down stay closed.
  - Comments carry `members` (one short entry per element: kind, tag, component, source, selector, preview and a plain label) or `area` (fractions of the element's box); `target` is the element around them. The export, `pull`, MCP and the inbox list every element with its file and line. The collector stores both; an older collector accepts these comments as single-element ones.

## 0.5.1

### Patch Changes

- 5905ff3: Comment markers no longer trail behind the page while it scrolls. Markers for page content now sit in page coordinates, so the browser moves them with the page itself instead of Grabby repositioning them a frame later. Markers in fixed or sticky panels stay on screen coordinates (those don't move with the page), and markers inside their own scrolling box are moved on every scroll event. A marker at the right edge is kept inside the window so it can't add a horizontal scrollbar.

## 0.5.0

### Minor Changes

- b1f43c8: Numbered markers. Each comment now leaves a numbered pin exactly where the reviewer clicked, so it's clear at a glance what was commented on. Hover a pin to see the comment and highlight its element; click it to edit the comment, with Save, Cancel and Delete buttons. Pins belong to the page they were made on: they hide when you move to another page (including client-side and `#/` routes) and come back when you return. They follow their element through scrolling and layout changes, hide while the element isn't rendered, and hide while the toolbar is collapsed. The click position is kept in the browser only; it is never sent to the collector, a webhook or an export.

### Patch Changes

- b1f43c8: Collapsing and expanding the toolbar is now animated: it glides between the centre and the bottom-right corner while its width eases, and its buttons fade, blur and scale out (or back in) as it closes and opens. People who ask their system for reduced motion get the change without the animation.

## 0.4.0

### Minor Changes

- 1beb9ae: The toolbar's close button now collapses it into a round button in the bottom-right corner, with the comment count on it, instead of removing it. One click (or Alt+G) opens the toolbar again. It stays collapsed when the reviewer moves to another page in the same tab, and comments keep sending while it is collapsed. Finish review is unchanged, and `hideToolbar()` / `hide()` still remove the toolbar completely.

### Patch Changes

- 1beb9ae: The element you clicked stays selected while you write its comment. Moving the mouse used to move the highlight onto whatever was underneath, so it was unclear which element the comment would go to (and a click elsewhere quietly switched it). Now the highlight stays on the chosen element, the crosshair lines hide and the normal cursor returns until you save or cancel, and clicks on the page are ignored. Pages that guard their own pointer handlers with `body.grabby-crosshair-active` stay guarded: the class remains, and `body.grabby-crosshair-held` is added while a comment is open.

## 0.3.0

### Minor Changes

- 5eec68c: Reviewers on a live site now see plain names while choosing what to comment on: `Button "Start free trial" · Click to select`, `Card "Your plan"`, `Text box "Email"`, `Whole page`, instead of the element's tag, classes and source file. Their "Your feedback" list uses the same names. Developer mode is unchanged. Only visible labels, headings, alt text and placeholders are used, never what someone typed, and masked areas show no text.

### Patch Changes

- 45343a4: Typing a "g" in the comment box no longer closes it. The Alt+G shortcut toggled selection mode on the release of any "g" key, so adding or editing a comment vanished mid-word. It now toggles only when the full shortcut was pressed.
- 45343a4: Deleting a comment that was already sent now deletes it on the feedback server too, so `pull`, the inbox and MCP no longer return it. The delete waits out the 8-second Undo window (Undo cancels it), is retried like any send, and goes out at once if the reviewer leaves the page. The collector accepts it only from the browser session that wrote the comment, with the project key and an allowed site, as for screenshots. Finish review's Done and `clearComments()` still only tidy the reviewer's browser.

## 0.2.1

### Patch Changes

- 0fa0419: `share` no longer fails with "could not create the inbox link (404)" right after setting up a new collector: it waits while the new Worker reaches all of Cloudflare's servers. It also saves its settings as soon as the collector exists, so if a later step fails, running `share` again just works instead of asking for `--rotate-admin`.
  
  `share` now also adds the script to Astro sites: the one layout in `src/layouts/` that renders `</body>`, as an `is:inline` tag so Astro leaves it as written.

## 0.2.0

### Minor Changes

- 27eec19: New `npx @githumbi/grabby share`: one command from nothing to a feedback link. It sets up a collector in your own free Cloudflare account (or connects one you run, with `--server`), adds the script to your site (including Next.js App Router layouts, automatically), and prints a link for reviewers and a private inbox link for you. Settings are saved in a gitignored `.grabby/config.json`, so re-running is safe and `npx @githumbi/grabby pull` needs no flags.
  
  Also new: `npx @githumbi/grabby inbox` opens the inbox, and `npx @githumbi/grabby alerts --slack <webhook>` posts new feedback to Slack.

### Patch Changes

- 27eec19: Unsent comments now keep retrying for 14 days instead of giving up after 20 attempts, so a collector that is down for a while doesn't cost reviewers their feedback.

## 0.1.2

### Patch Changes

- 561ab50: The CLI's help text and hints now say `npx @githumbi/grabby …` instead of `npx grabby …`. On npm, `grabby` is an unrelated package, so the short form only worked once Grabby was installed in the project.

## 0.1.1

### Patch Changes

- 4742695: Everything the CLI generates is now pinned to an exact version: the `.mcp.json` entry from `grabby add mcp` and `grabby pull` run one specific `@githumbi/grabby-server` release instead of any `0.x`, and the script tag printed by `grabby init` uses this exact version with Subresource Integrity hashes for the loader and the full build. Re-run `npx grabby add mcp` after upgrading to move the pin.

## 0.1.0

First release as Grabby (formerly angular-grab).

- Compact, kind-aware capture (action, field, text, media, container, section) with screenshots, instead of full outerHTML. Form values are never captured and text is redacted.
- Comments collect in a panel; **Copy all** offers compact, standard or detailed exports with a token estimate, then **Copy & clear** (with Undo) or **Copy, keep comments**.
- Adapters for React, Angular, Vue 2 and 3, Svelte 4 and 5 and plain HTML, detected per element; one build plugin for Vite, webpack, Rspack, Rollup, Rolldown and esbuild.
- Live-site mode: feedback links, commenter name or anonymous, a 500-byte loader, and delivery to `@githumbi/grabby-server` with retries.
- UI isolated in a shadow root, safe under CSP and Trusted Types. Default shortcut is Option/Alt+G.
