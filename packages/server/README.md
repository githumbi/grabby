# @githumbi/grabby-server

The collector for [Grabby](../../README.md): it receives UI comments from your site, stores them with their screenshots, attached images and replies, and hands them to you through a web inbox, `pull`, MCP and Slack alerts.

- Runs as a **Cloudflare Worker** (with D1) or as **one small Node process** (comments in a JSON file, screenshots and attached images next to it). Same API and inbox either way.
- Local by default. Public only with keys and an origin allowlist.

Most people never run this package directly: `npx @githumbi/grabby share` deploys it and connects your site.

## Commands

```bash
npx @githumbi/grabby-server init      # create config with a project key + admin token
npx @githumbi/grabby-server start     # run the collector (localhost:3456)
npx @githumbi/grabby-server mcp       # MCP server for Claude Code, Cursor, …
npx @githumbi/grabby-server pull      # print open comments, save screenshots, resolve them
npx @githumbi/grabby-server deploy cloudflare --origin https://your-site.com
                                      # put it in your own Cloudflare account
```

Run `--help` for all options.

## Local development

`npx @githumbi/grabby add mcp` in your project writes an `.mcp.json` entry that runs `grabby-server mcp`. That one process is both the MCP server and a collector on `http://localhost:3456`. Point Grabby at it:

```ts
initGrabby({ server: 'http://localhost:3456' });
```

Locally there are no keys: it only listens on 127.0.0.1, only accepts pages served from localhost, `*.localhost` or `*.test`, and rejects requests whose Host header isn't local (DNS rebinding).

## Deploying for a live site

### Cloudflare (recommended)

```bash
npx @githumbi/grabby share     # in your site's project folder
```

This runs `grabby-server deploy cloudflare` for you: a Worker and a D1 database in your own Cloudflare account (free plan, no card), on a permanent `https://grabby-<project>.<you>.workers.dev` address. It signs you in with Wrangler's browser login the first time (or uses `CLOUDFLARE_API_TOKEN`; set `CLOUDFLARE_ACCOUNT_ID` if you have several accounts), keeps the admin token as a Worker secret, and deploys the exact `dist/worker/worker.js` from this package. Re-running reuses the database and keeps the token; it's also how you upgrade. Image attachments add an `attachments` table to D1 on first use; existing data is untouched.

On Cloudflare, screenshots and attached images are capped at 1.9 MB each (D1's row limit). Grabby's WebP captures are usually well under 500 KB.

### Your own server

1. Create keys, listing the sites allowed to send comments:

   ```bash
   npx @githumbi/grabby-server init --origin https://your-site.com --origin https://staging.your-site.com
   ```

   This prints a **project key** (`pk_…`, public, goes in your site) and an **admin token** (`sk_…`, secret). The config is saved to `~/.grabby/config.json` with owner-only permissions.

2. Run it somewhere with a persistent disk, behind HTTPS.

   **Any Node 20+ host**:

   ```bash
   GRABBY_PUBLIC_KEY=pk_… GRABBY_ADMIN_TOKEN=sk_… GRABBY_ALLOWED_ORIGINS=https://your-site.com \
     GRABBY_PUBLIC_URL=https://feedback.your-site.com npx @githumbi/grabby-server start --public
   ```

   **Docker** (build from this folder after `pnpm build`):

   ```bash
   docker run -d -p 3456:3456 -v grabby-data:/data \
     -e GRABBY_PUBLIC_KEY=pk_… -e GRABBY_ADMIN_TOKEN=sk_… \
     -e GRABBY_ALLOWED_ORIGINS=https://your-site.com -e GRABBY_PUBLIC_URL=https://feedback.your-site.com \
     grabby-server
   ```

   Hosting platforms usually tell the app which port to use: set `GRABBY_PORT` to it.

3. Connect your site, which adds the script and gives you the inbox link:

   ```bash
   npx @githumbi/grabby share --server https://feedback.your-site.com --token sk_…
   ```

### Reading feedback

- **Inbox:** `https://<collector>/inbox#k=ik_…`, created by `share` (or `POST /v1/admin/inbox-token`). `npx @githumbi/grabby inbox` opens it.
- **Terminal and agents:** in a project where `share` ran, `pull` and `mcp` read `.grabby/config.json` and need no flags. Elsewhere, pass `--server <url> --token <sk_…>`:

  ```json
  { "mcpServers": { "grabby": { "command": "npx", "args": ["-y", "@githumbi/grabby-server@<version>", "mcp", "--server", "https://feedback.your-site.com"], "env": { "GRABBY_ADMIN_TOKEN": "sk_…" } } }
  ```

- **Alerts:** `npx @githumbi/grabby alerts --slack <incoming webhook>` or `--webhook <https url>`, or set `GRABBY_SLACK_WEBHOOK` / `GRABBY_WEBHOOK_URL` on the server. One message per burst of comments, sent about 20 seconds after the first.

### Replies

Every comment has a thread. The team replies from the inbox, over MCP, or on the site with the link from `npx @githumbi/grabby team-link`. Reviewers see replies when they return in the same browser.

Reviewers can attach up to 3 images to a comment or a reply, and the team can attach them to replies on the site. The inbox shows them. The toolbar offers **Attach image** only when the collector supports it, so an older collector keeps working without it.

By default a reviewer sees only their own comments. Set `GRABBY_SHARED_THREADS=1` to let every reviewer see and reply to all of a site's comments; anyone with the feedback link can then read them. On Cloudflare, use `npx @githumbi/grabby share --shared-comments`.

### MCP tools

| Tool | |
|---|---|
| `grabby_list_comments` | comments with their replies, filtered by status, author or page |
| `grabby_get_comment` | one comment in full, with its screenshot, then any attached images (6 images at most in all) |
| `grabby_reply` | reply in a comment's thread as the team |
| `grabby_resolve`, `grabby_reopen` | mark comments as done, or open them again |
| `grabby_stats` | counts by status, author and page |

## Configuration

Settings come from the config file, overridden by environment variables:

| Variable | |
|---|---|
| `GRABBY_PUBLIC` | `1` to accept comments from other machines |
| `GRABBY_PUBLIC_KEY` | project key sites use to send comments |
| `GRABBY_ADMIN_TOKEN` | secret for reading, resolving, deleting |
| `GRABBY_ALLOWED_ORIGINS` | comma-separated sites allowed to send comments |
| `GRABBY_SHARED_THREADS` | `1` to let reviewers see and reply to each other's comments (default off) |
| `GRABBY_HOST`, `GRABBY_PORT` | default `127.0.0.1` (`0.0.0.0` when public), `3456` |
| `GRABBY_DATA_DIR` | default `~/.grabby` (`/data` in Docker) |
| `GRABBY_SERVER` | default collector for `pull` and `mcp` |
| `GRABBY_TEAM_NAME` | name shown on replies sent with `grabby_reply` (set it for `mcp`) |
| `GRABBY_PUBLIC_URL` | this collector's own https address, for inbox links in alerts (Node) |
| `GRABBY_SLACK_WEBHOOK`, `GRABBY_WEBHOOK_URL` | alert targets; they override ones set with `grabby alerts` |

## HTTP API

Versioned, so a dashboard can be built on it.

| | Auth | |
|---|---|---|
| `POST /v1/comments` | project key + allowed origin | add or update (same browser session) a comment |
| `PUT /v1/comments/:id/screenshot` | project key + the comment's session | WebP, PNG or JPEG, 2 MB max (1.9 MB on a Worker) |
| `PUT /v1/comments/:id/attachments/:aid?w=&h=&reply=<replyId>` | reviewer who wrote the comment or reply, or team token (team replies only) | attach an image: WebP, PNG or JPEG, 2 MB max (1.9 MB on a Worker), 3 per comment and per reply. Leave out `reply` to attach to the comment. The same `:aid` again replaces the image |
| `GET /v1/attachments/:aid` | team token, or a reviewer who can see the comment | the attached image |
| `GET /v1/threads` | team token, or reviewer | comments with their replies, all statuses, newest 500; a reviewer gets their own, or all of the project's when comments are shared |
| `POST /v1/comments/:id/replies` `{ "reply": { "id", "text", "name"? } }` | team token, or reviewer | add a reply; a reviewer's reply reopens a resolved comment |
| `POST /v1/comments/:id/approval` `{ "approved": true\|false, "name"? }` | reviewer | mark as done for the reviewer ("Client approved"), or undo; the status doesn't change |
| `GET /v1/comments?status=open\|resolved\|all&author=&route=&since=` | admin token | list |
| `GET /v1/comments/:id` | admin token | one comment |
| `PATCH /v1/comments/:id` `{ "status": "resolved" }` | admin token | resolve or reopen |
| `DELETE /v1/comments/:id` | admin token, or project key + the comment's session | delete |
| `POST /v1/comments/bulk` `{ "ids": [], "action": "resolve"\|"reopen"\|"delete" }` | admin token | bulk |
| `GET /v1/screenshots/:id` | admin token | the image |
| `GET /v1/export?level=standard&status=open` | admin token | the Copy all markdown; attached images are listed as `/v1/attachments/<id>` |
| `GET /v1/meta` | admin or inbox token | version, project key and allowed origins, alert status |
| `POST /v1/admin/inbox-token` | admin token | a new inbox link (`{ token, url }`); the old one stops working |
| `GET`, `PUT /v1/admin/alerts` `{ "slack": url\|null, "webhook": url\|null }` | admin token | alert targets |
| `POST /v1/admin/alerts/test` | admin token | send a test alert |
| `GET /inbox` | none (the page asks for its link) | the inbox |
| `GET /health` | none | liveness |

The project key goes in `X-Grabby-Key`, the admin or inbox token in `Authorization: Bearer`. "Team token" means either of those. "Reviewer" means the project key, an allowed origin and the browser's session id in `X-Grabby-Session` (up to 5, comma-separated). The inbox token (`ik_…`) can do everything the admin token can except the `/v1/admin` routes. Limits: 60 comment writes per minute per IP (30 per browser session), 20 screenshots and 20 attached images per minute per IP, 64 KB per comment, 5,000 characters per reply, 100 replies per comment. Replies and approvals count as comment writes. On a file-based collector, a comment id that differs only in letter case from an existing one is refused.

## Security

- Every field is validated and capped; unknown fields are dropped and records are rebuilt, never stored as received.
- Screenshots and attached images are identified by their bytes, served with `nosniff` and a `default-src 'none'` CSP.
- Only the browser session that created a comment can update or delete it, or attach its screenshot or images. Only the author of a reply can attach images to it; for team replies, that is anyone with a team token. This stays true when comments are shared: reviewers never receive another browser's session id.
- Admin tokens are compared in constant time; only a hash of the inbox token is stored. Keep the admin token out of your site and your repository (`share` keeps it in the gitignored `.grabby/config.json`).
- The inbox page runs under `script-src 'self'` with no inline code, builds its DOM without `innerHTML`, and fetches screenshots and attached images with the token rather than putting it in image URLs.
- Alerts go only to `https://hooks.slack.com` (Slack format, with reviewer text escaped so it can't trigger @-mentions) or to an `https://` webhook.
- Comment text reaches your AI agent. MCP results label it as untrusted user input; treat it that way.
