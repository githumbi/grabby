---
"@githumbi/grabby": minor
"@githumbi/grabby-server": minor
---

Image attachments, three tabs in the comments list, and the right count on the toolbar.

- **Attach images.** A reviewer can attach up to 3 images to a comment or a reply with the "Attach image" button, or by pasting. Images are shrunk in the browser before upload and drawn on canvas, so a site's `img-src` policy needs no change. The inbox, `grabby_get_comment` and the export include them.
- **Three tabs:** "Open", "With replies" and "Done", in place of "All feedback" and "With replies".
- **Toolbar count:** the comments button shows how many open comments you can see, not only the ones written in this browser.
- **Collector:** `PUT /v1/comments/:id/attachments/:aid` and `GET /v1/attachments/:aid`. A D1 collector gains an `attachments` table on first use; existing data is untouched.
- **Fixes:** a thread opened low on the page keeps room for its replies; a file-based collector refuses a comment id that differs only in letter case from an existing one; two comments saved in the same millisecond each get their alert.

An older collector keeps working with the new toolbar; "Attach image" appears once the collector is updated (re-run `npx @githumbi/grabby share`).
