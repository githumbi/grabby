---
"@githumbi/grabby": minor
"@githumbi/grabby-server": minor
---

Comment threads. Every comment now has a thread: the team and the reviewer can reply under it, and a reviewer who comes back finds their earlier comments and the replies.

- **Team view on the site.** Open the site with your private team link (`npx @githumbi/grabby team-link` prints it) to see every comment where it was made, reply, and mark it done.
- **Shared comments, per site.** `npx @githumbi/grabby share --shared-comments` lets every reviewer of that site see and reply to all of its comments (`GRABBY_SHARED_THREADS=1` on your own server). Off by default.
- **Reviewers can mark a comment as done.** The team sees "Client approved"; the comment stays open until the team closes it.
- **Comments list:** two tabs, "All feedback" and "With replies", with a count of unread replies that also shows on the toolbar.
- **New look** for the comment box, the thread and the marker's hover card; every action is visible with a word beside its icon. A comment is edited in place.
- **"Finish review" and the sent count are gone.** A comment is sent when it is saved; if one fails, the toolbar offers "Not sent · Try again".
- **MCP:** `grabby_reply` and `grabby_reopen`; replies appear in `grabby_list_comments` and `pull`.
- **Collector:** `GET /v1/threads`, `POST /v1/comments/:id/replies`, `POST /v1/comments/:id/approval`; a comment's marker position is kept, so it comes back in the same spot. Slack and webhook alerts now work on Cloudflare Workers (they used a fetch option the Workers runtime rejects).

Existing collectors keep working with the new toolbar; threads appear once the collector is updated (re-run `npx @githumbi/grabby share`). No data is changed or lost by the update.
