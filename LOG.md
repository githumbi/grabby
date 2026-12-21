# Grabby · session log

Append-only. Newest entry at the bottom. Entry template: `~/Documents/Brain/_templates/log-entry.md`. Detailed release notes are in `packages/*/CHANGELOG.md`; open work is in `gh pr list`. This repo is public: no client names, keys or collector URLs in this file.

## 2026-09-23 → 2026-09-26 · Claude Code · angular-grab becomes Grabby
**Done:** 23 Sep angular-grab 1.1.2 gained React support (vendored tarballs in a few prototypes). 26 Sep rename to Grabby; PR #1 (`445c73a`) brought in all five milestones (rename and security, capture and Copy & clear, adapters and build plugin, live mode and the collector with Finish review, packaging/CI/docs); 0.1.0 published by hand, 0.1.1 first automated release, 0.1.2; PR #9 supply-chain hardening (`SECURITY.md`); PR #13 README rewrite. 206 tests. Verified in a browser: React, Vue, Svelte, Angular, plain HTML; live mode with two reviewers end to end through the collector, `pull` and MCP; SRI against jsDelivr; strict CSP + Trusted Types with zero violations.
**Touched:** whole repo; npm `@githumbi/grabby` 0.1.2, `@githumbi/grabby-server` 0.1.0.

## 2026-09-27 · Claude Code · 0.2.0 / 0.2.1, competitor scan
**Done:** 0.2.0 (share to the developer's own Cloudflare, web inbox, alerts, flag-free pull/MCP, 14-day outbox retry) and 0.2.1 (share retries, Astro `is:inline`); PR #27 reviewer plain labels (0.3.0). Competitor scan (Agentation, Vibe Annotations, react-grab, FasterFixes, BugDrop). Demo dashboard "Duka Pulse" built in `~/Documents/grabby-demo-dashboard` (see its `DEMO-NOTES.md`).
**Next:** Dependabot majors #15–#19 one at a time.

## 2026-10-05 → 2026-11-11 · Claude Code · Collectors in the field
**Done:** 5 Oct a `share` run in a generically named folder overwrote another project's collector (first time); that project got its own pinned name. 28 Oct and 30 Nov two more client prototypes got pinned collectors. 11 Nov a prototype on 0.2.1 with `window.grabby.show()` on every visit.
**Open questions:** the collector-name clash needs a fix in code, not just the recipe.

## 2026-11-23 · Claude Code · 0.4.0 → 0.6.1 in one day
**Done:** held element while commenting, collapsible toolbar, numbered page markers, page-coordinate markers, drag/⌘-click multi-select and area comments, pointermove drags. `@githumbi/grabby` 0.6.1 and `@githumbi/grabby-server` 0.6.0 on npm. PR #44 docs + hygiene opened (CLAUDE.md/README for 0.6.1); public-repo hygiene scrub of PR descriptions and a tracked settings file.
**Next:** his "merge" for #44.

## 2026-12-11 → 2026-12-13 · Claude Code · Share name clash fixed
**Done:** 11 Dec `share` from a folder called `prototype` overwrote another project's collector again; restored with `wrangler deploy` from that project's `.grabby/cloudflare`. 13 Dec PR #45 `fix/share-name-clash` opened (share must not redeploy another project's collector; `share --name`; grabby minor, server patch).
**Next:** his explicit "merge" for #45 and #44, then open the Version packages PR by hand. Dependabot #15–#19 and #33 still unreviewed.
**Touched:** `packages/grabby/src/cli/commands/share.ts`, changesets.

## 2026-12-21 · Claude Code (Fable 5.1) · Harness-agnostic layout
**Done:** `CLAUDE.md` → `AGENTS.md` by `git mv` (on the checked-out branch `fix/share-name-clash`), rewritten: stable layout/architecture/rules kept, the stale "State (2026-09-27)" and "Next steps" sections moved here as back-dated entries with the real version history from the Brain hub; Claude-only pointers (`~/.claude/plans/…`, `launch.json`) replaced by the harness-neutral dev-server recipe; client names removed (public repo). Start-here block added. New one-line `CLAUDE.md` stub `@AGENTS.md`. Nothing committed. Brain hub: `~/Documents/Brain/projects/grabby.md`.
**Next:** Joseph confirms, then commit (on this branch or `main` via PR, his call). Product work continues from the 13 Dec entry.
**Touched:** `AGENTS.md`, `LOG.md`, `CLAUDE.md`.
