# Grabby · agent rules

> **Start here (any harness).** Read `~/Documents/Brain/me.md`, then `~/Documents/Brain/projects/grabby.md`, then the last 3 entries of `./LOG.md` (each entry starts with `## `; read the last 80 lines, `tail -n 80 LOG.md`, not 3 lines). Before you stop: append an entry to `./LOG.md` (template in `~/Documents/Brain/_templates/log-entry.md`); update the Brain hub only if the 3-line status changed.

This file holds the stable rules and maps. Dated state lives in `LOG.md`.

**Grabby**: point at any UI element, leave a comment, hand the feedback to an AI coding agent. Formerly `angular-grab`; renamed and reworked on 2026-09-26. Two npm packages: `@githumbi/grabby` (toolbar, adapters, build plugin, CLI) and `@githumbi/grabby-server` (the collector). Current versions: `packages/*/CHANGELOG.md` and `gh pr list`; `LOG.md` has the timeline.

**This repository is public.** Never put client or project names, real keys, collector URLs or inbox links in code, tests, commits, changesets, PR text, this file or `LOG.md`. Describe bugs generically ("a site that cancels pointerdown", `Acme`). Before pushing, grep the diff for client names.

## Layout

pnpm workspace + Turbo, Node 20+.

| Path | What |
|---|---|
| `packages/grabby` | `@githumbi/grabby`: browser toolbar, capture, framework adapters, build plugin, CLI (`init`, `share`, `inbox`, `alerts`, `add mcp`, `pull`) |
| `packages/server` | `@githumbi/grabby-server`: the collector (`init`/`start`/`mcp`/`pull`/`deploy cloudflare`), REST API, inbox, alerts, MCP tools. Runs on Node (JSON file store) and as a Cloudflare Worker (D1) |
| `examples/*` | `angular-19-app`, `react-vite`, `vue-vite`, `svelte-vite`, `plain-html` (`index.html` local mode, `live.html` live mode) |
| `scripts/check-size.mjs` | bundle budgets: loader and `/live` ≤ 1 KB gzip, script build ≤ 62 KB (56 KB until 2026-12-29; raised for comment threads, then image attachments), Worker (inbox included) ≤ 64 KB |
| `.mcp.json` | MCP server entry (`node packages/server/dist/cli.js mcp`); any harness that reads MCP config can use it |

```bash
pnpm install && pnpm build && pnpm test   # all packages + examples
pnpm size                                 # bundle budgets
pnpm --dir examples/react-vite dev        # try it in an app
```

**Local testing** (ports from `~/Documents/Brain/tools/dev-servers.md`): examples run on 4210 (Angular), 5181 (React), 5182 (Vue), 5183 (Svelte), 5184 (plain HTML). Local collector: build the server (`pnpm -C grabby build` from `~/Documents`), then run `packages/server/dist/cli.js start --public --host 127.0.0.1 --data-dir .grabby-demo` on :3456 with the demo keys `GRABBY_PUBLIC_KEY=pk_demo_local_only` / `GRABBY_ADMIN_TOKEN=sk_demo_local_only_not_secret` (demo-only values, not secrets) and `GRABBY_ALLOWED_ORIGINS=http://localhost:5184,http://localhost:5181`. Live page: `http://localhost:5184/live.html?grabby=pk_demo_local_only`. (`~/Documents/.claude/launch.json` holds the same recipe for Claude Code only.)

## How it fits together (packages/grabby/src)

- `core/grab.ts`: the engine (selection, comments, copy sheet, live mode, outbox, identity).
- `core/capture/`: `kind.ts` (action/field/text/media/container/section + promote icon→button), `facts.ts` (per-kind facts), `preview.ts` (≤300-char HTML preview), `styles.ts` (diff vs browser defaults), `redact.ts`, `export.ts` (Copy all / pull / MCP text), `screenshot.ts` (lazy modern-screenshot, Trusted-Types-safe sandbox).
- `core/adapters/`: React, Angular, Vue 2/3, Svelte 4/5, DOM, composed per element; `stamp.ts` reads `data-grabby-loc="file:line:col[:ComponentName]"`.
- `core/ui/`: everything renders in one `<grabby-root>` shadow root; `dom.ts` `h()` builder (no `innerHTML`, ever).
- `core/sync/outbox.ts`: delivery to a collector with retries (keepalive, plus a last try on pagehide); `core/live/activation.ts`: `?grabby=<projectKey>` feedback links; `core/sync/threads.ts` + `core/toolbar/thread-popover.ts`: the thread under a comment (replies, mark as done, team view); `core/ui/comment-card.ts`: the look shared by the comment box, thread and marker hover card. The toolbar has no Finish review step and no sent count; it only shows "Not sent · Try again" while a comment has failed. Reviewer-facing actions are always visible with a word beside the icon (clients are often not technical).
- `plugin/`: unplugin build plugin (JSX/TSX + Vue SFC stamping, dev-only unless `includeSourceInBuild`).
- `live.ts` / `core/loader.global.ts`: lazy entry and ~500 B script loader for live sites.

## The collector (packages/server/src)

- `core/`: runtime-neutral. `handler.ts` is `createHandler(config, deps) → (Request, Peer) → Response` with every route and check (keys, origins, CORS, Host, rate limits, session-bound screenshots, inbox and admin routes). `storage.ts` is the async `Storage` interface; `memory-storage.ts` the reference. `alerts.ts` batches Slack/webhook alerts (claim in storage, send in `waitUntil`). Web APIs only: no `Buffer`, `fs` or `node:*` in `core/`.
- `node/`: `bridge.ts` (node:http ↔ Request/Response) and `file-storage.ts` (wraps the JSON `CommentStore`, plus `settings.json`). `http.ts` wires them.
- `worker/`: `index.ts` (Worker entry, fails closed with 503 until configured) and `d1-storage.ts` (schema created on first use). tsup builds it into one self-contained `dist/worker/worker.js`.
- `deploy/cloudflare.ts`: `deployCloudflare()` drives Wrangler (`WRANGLER_VERSION`, exact, ≥ 7 days old; bump it on purpose) through a `WranglerRunner` that tests fake. The admin token goes in `--secrets-file`, never argv.
- `inbox/`: the inbox page (`inbox.ts`, `dom.ts` with `h()`, no `innerHTML`). `scripts/build-inbox.mjs` bundles it into the gitignored `inbox/generated.ts` before build, test and typecheck; run `pnpm typecheck` there, since `tsc` alone needs the generated file.
- `project-config.ts`: reads `<project>/.grabby/config.json` (written by `grabby share`), so `pull`/`mcp` need no flags.
- Storage behaviour is pinned by `core/__tests__/storage-contract.ts`, run against memory, file and D1 (on `node:sqlite`, Node ≥ 22.5).

The `grabby share` CLI (`packages/grabby/src/cli/commands/share.ts`) runs the server package for the deploy step; set `GRABBY_SERVER_BIN=<path to packages/server/dist/cli.js>` to use a local build instead of the pinned npm release.

## Rules

- **Context budget**: every captured field costs tokens in every export; keep `capture.test.ts` budget tests passing.
- **Privacy**: never capture form values or typed text; run captured text through `redact()`.
- **No `innerHTML`**: build UI with `h()`; user text must never become markup.
- **Adapters read, never import, frameworks.**
- Changes to published packages need a changeset (`pnpm changeset`).
- **Always write `npx @githumbi/grabby …`, never `npx grabby`.** `grabby` on npm is an unrelated package from another maintainer.
- Grabby stays free for developers and users: live-site client feedback carrying `file:line`, across frameworks including Angular, no-account feedback links with author identity, MIT, self-hostable. Competitors under PolyForm Shield (Agentation, Vibe Annotations): borrow ideas, never code.
- The history from the original angular-grab by Nate Richardson is kept on purpose (and his copyright line in `LICENSE`).

## Working rules (how Joseph reviews)

- Every change to `main` goes through a PR. Merge, force-push and release only on his explicit "merge" (which also covers the release and updating the sites that use Grabby).
- Routine: build → tests → try in a browser on `examples/plain-html` → PR → CI green → ask → merge → open the "Version packages" PR by hand from `changeset-release/main` → merge publishes → confirm on npm + `npm audit signatures` → wait for the tarball URL to return 200 (~5 min; jsDelivr 502s before) → `npx @githumbi/grabby@<v> share --yes` in each site and push.
- Dependabot majors one at a time; CI doesn't run `tsc --noEmit`, so run it locally in `packages/grabby` and `packages/server` for each. `@babel/core` 8 is a runtime dependency: breaking for users, plan it as a release with a changeset.

## Collector names (`share`)

`share` names the Worker/D1 `grabby-<folder>`. Before `share` in any generically named folder (`prototype`, `app`, `web`): run `--dry-run`, `npx wrangler d1 list | grep grabby`, and pin `.grabby/cloudflare/wrangler.json` `{"name":"grabby-<project>"}` first. Overwriting one silently breaks another project's live review channel (it happened twice; PR #45 `share --name` fixes it in code).

Set-up recipe for a site: pin the name, `npx @githumbi/grabby share --origin <live url> --origin http://localhost:<port> --dry-run`, then `--yes`; commit `index.html` + `.mcp.json` + `.gitignore`; deploy; give him the `?grabby=` link. Read with `npx @githumbi/grabby pull --keep` (without `--keep` comments are marked resolved: only when he says a round is done). The inbox link is private: never share or log it.

One client prototype still uses Grabby via a vendored tarball of an old build. **Don't change that project from here unless he asks**; they reverted the last update there.

## Supply chain (keep intact)

- **pnpm 10.33.4.** Don't use 10.34.x, which was published without provenance.
- **`pnpm-workspace.yaml`:** no dependency install scripts (`strictDepBuilds`, all `allowBuilds` false), `minimumReleaseAge` of 7 days, `trustPolicy: no-downgrade` (for releases from the last 30 days) and `blockExoticSubdeps`.
- **Actions are pinned to commit SHAs**, workflows start with `permissions: {}`, checkouts don't keep credentials, and zizmor runs in CI.
- **`release.yml` is split:** build and test run in one job, and a separate publish job gets the built files as an artifact, uses no cache, and alone has `id-token: write`.
- **Dependabot** has a 7-day cooldown (30 days for majors), and each major update gets its own PR. `@angular/*` majors and `@angular-devkit/*` minors and majors are ignored: devkit is versioned `0.MMmm.p`, so a new Angular release arrives as a minor, and it must move together with `@angular/build`.
- **The CLI pins exact versions** in everything it generates (`src/cli/versions.ts` gets them from `build-constants.ts` via tsup `define`).

## Releasing

Both packages publish from `release.yml` with provenance via GitHub Actions trusted publishing (npm org `githumbi`); tokens are disallowed. On npmjs.com each trusted publisher's **Allowed actions** must include direct `npm publish`: new ones are stage-only by default, which fails with E403 "OIDC permission denied".

1. Add a changeset to each PR that changes a published package.
2. After a merge, `release.yml` pushes `changeset-release/main`. Its "create PR" step fails because the repo doesn't let Actions open PRs (kept off on purpose; a PR opened with the workflow token wouldn't run CI anyway).
3. Open the "Version packages" PR from that branch by hand. Check the branch first with `gh api repos/githumbi/grabby/compare/main...changeset-release/main`: it should be 1 commit ahead and 0 behind.
4. Merging it publishes the new version. Afterwards, confirm it on npm (the registry can lag a few minutes; use `npm install --prefer-online`) and run `npm audit signatures`.

**`main` is protected:** changes only through a PR; required checks `test (20/22/24)`, `audit`, `analyze` and `workflow security (zizmor)`; branch up to date and conversations resolved; admins included; no force-push or deletion. One old squash commit on `main` names a client prototype in its body; it cannot be rewritten.

## README

`README.md` is copied to `packages/grabby/README.md` at build.
- Structure: customer/stakeholder feedback first (intro, How it works, "Get feedback on your live site" step by step with `share`, Everyday tasks, Troubleshooting, own server, tag by hand), then What gets captured and Connect your AI agent, then **Developer mode** near the end, then framework, configuration and security reference. Keep that order: live feedback is the product's main use.
- Screenshots: 7 in `docs/images/`, linked by absolute `raw.githubusercontent.com/githumbi/grabby/main/docs/images/…` URLs so they also render on npm. They were captured from the running examples (React on :5181, plain-html `live.html` with the collector on :3456) by puppeteer-core driving Brave, headless with a throwaway profile, at 1200×640 and deviceScaleFactor 2. The script wasn't committed.

**GitHub About section:** the description, homepage (the npm page) and topics are set. The old `angular-grab.com` link is gone.

## Known pitfalls in host apps

- Radix pop-ups trap focus: host apps switch modals to non-modal while `<grabby-root>` is present.
- The picker swallows only `click`, so pointerdown-opened selects fire while picking.

## Backlog and parked ideas

Turbopack isn't supported; Svelte 4 line numbers are untested (only Svelte 5 was run); the Docker image wasn't built; a dashboard on the REST API; tsup → tsdown migration; staged publishing (`npm stage publish` + 2FA); `tsc --noEmit` in CI; dismiss the by-design CodeQL alert (`js/http-to-file-access`, `cli.ts` `--out`); delete merged `grabby-m1`…`grabby-m5`, `react-support` and old feature branches. Ideas he wants later: "Commenting on: X" in the comment box, comment on selected text, screenshot markup (arrow/box/blur), Browse/Comment wording + C shortcut, GitHub Issues adapter, signed link tokens + Turnstile, MCP resolve/reply/watch tools.
