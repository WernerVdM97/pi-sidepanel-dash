# SPEC: pi-sidepanel-dash conformance fixes

Derived from the convention audit against `pi-sidepanel/AGENTS.md` (2026-06-14).
Covers the **substantive** fixes for this extension. Minor items (missing
`LICENSE`, stale README) and cross-cutting items (CI `master`/`main`,
action-version doc drift, the undocumented `render(width, height?)` interface
extension) are out of scope for this spec.

## Overview

`pi-sidepanel-dash` has one unbounded collection, rolls its own `visibleWidth`
instead of using the injected pi-tui utility, never emits `sidepanel:busy`
despite slow async replay, and is checked out as an embedded git repo rather
than a standard submodule. The four fixes are independent and can land in any
order; recommended order below is by risk/size.

## Dependency graph

```
D1 cap skillEntries ──┐
D2 injected visibleWidth ──┤ all independent (different concerns, same files for D1/D2/D3)
D3 emit sidepanel:busy ──┘
D4 de-embed .git submodule ── independent of all code fixes (git-ops only)
```

Recommended order: **D1 → D2 → D3** (all touch `dash.ts`/`index.ts`; batch them
to verify once), then **D4** (git operation, no code).

---

## Fix D1: Cap the `skillEntries` collection

**Description:** `skillEntries` (`dash.ts:103`) grows without bound.
`addSkillEntry` (`dash.ts:159`) pushes new names with no eviction; it is fed by
live `/skill:` input (`index.ts:272`), agent reads of `*/skills/*/SKILL.md`
(`index.ts:330`), and replay. `reset()` only clears on `session_start`. Over a
long session this is an unbounded leak. Note the existing `MAX_SKILLS = 8`
(`dash.ts:366`) is a *display* cap only — it does not bound storage. Add a
storage cap with eviction, matching the framework rule (`AGENTS.md:669`).

**Acceptance criteria:**
- [ ] `skillEntries` is capped at a documented constant (~300, per
      `AGENTS.md:442`); oldest entries evicted past the cap.
- [ ] De-dup on `name` is preserved (existing entry updated, not duplicated —
      current behavior at `dash.ts:160`).
- [ ] Eviction does not break the display-cap/sort logic (`dash.ts:366-370`).

**Verification:**
- [ ] New unit test in `test/dash.test.ts`: push > cap entries, assert length is
      bounded and newest retained.
- [ ] `node --test test/*.test.ts` passes.

**Dependencies:** None.
**Files likely touched:** `dash.ts`, `test/dash.test.ts`.
**Estimated scope:** S (1–2 files).

---

## Fix D2: Use injected `visibleWidth` from pi-tui

**Description:** `dash.ts:17-19` defines a home-rolled `visibleWidth` via a local
`ANSI_RE` (`/\x1b\[[0-9;?=]*[A-Za-z]/g`) and uses it throughout render
(`dash.ts:279,348,418`, etc.). The framework requires `visibleWidth` from
`@earendil-works/pi-tui` (`AGENTS.md:366`); the local regex misses SGR forms the
real utility handles, so width math (right-align / gap fill) can drift and break
the panel box shape. The `DashTuiUtils` interface (`dash.ts:59`) already injects
`truncateToWidth` but omits `visibleWidth` — add it there.

**Acceptance criteria:**
- [ ] `DashTuiUtils` includes `visibleWidth`; `dash.ts` uses the injected one
      everywhere and the local `ANSI_RE` + `export function visibleWidth` is
      removed.
- [ ] `index.ts:22` passes the real `visibleWidth` from `@earendil-works/pi-tui`
      alongside `truncateToWidth`.
- [ ] `test/dash.test.ts` constructs the component with the vendored
      `pi-tui-stub.mjs` `visibleWidth`.

**Verification:**
- [ ] `node --test test/*.test.ts` passes; existing width-compliance assertions
      still hold.
- [ ] Manual: render with ANSI-colored tool names; no line exceeds inner width.

**Dependencies:** None (independent of D1).
**Files likely touched:** `dash.ts`, `index.ts`, `test/dash.test.ts`.
**Estimated scope:** S (2–3 files).

---

## Fix D3: Emit `sidepanel:busy` around slow replay

**Description:** Dash does slow synchronous + awaited disk work during
`session_start` replay (session entries + multiple `SKILL.md` reads,
`index.ts:133-142`) but never emits `sidepanel:busy` (zero occurrences in
`index.ts`), so the panel shows a frozen view instead of the "Loading…"
placeholder (`AGENTS.md:198`). Add busy true/false around replay and cover it in
the integration suite, which currently asserts neither busy nor a non-empty
replay (`boot()` always uses empty entries).

**Acceptance criteria:**
- [ ] `sidepanel:busy { busy: true, message: … }` emitted before replay work and
      `{ busy: false }` after, in a `finally` so it always clears.
- [ ] Busy is keyed to the dash `tabId`.
- [ ] Registration still occurs even if replay throws (existing `finally`
      behavior preserved).

**Verification:**
- [ ] `test/integration.test.ts` adds: (a) busy lifecycle assertion (true with
      message, then false) and (b) a replay test feeding `toolCall`/`toolResult`/
      usage fixtures through `getEntries()` and asserting the reconstructed
      render (`AGENTS.md:585,588`).
- [ ] `node --test test/*.test.ts` passes.

**Dependencies:** None.
**Files likely touched:** `index.ts`, `test/integration.test.ts`.
**Estimated scope:** S (1–2 files).

---

## Fix D4: De-embed `.git` into the standard submodule layout

**Description:** Unlike every sibling (which has a one-line `.git` **gitlink
file** pointing to `dotVault/.git/modules/…`), `pi-sidepanel-dash` carries a
full self-contained `.git/` **directory** in its working tree. The parent repo
records it as gitlink `160000` and `.gitmodules` declares it, but the on-disk
layout is an embedded nested repo — the exact orphaned-pointer failure class the
repo `AGENTS.md` warns about. Normalize it to the standard submodule layout so
its git data lives under `dotVault/.git/modules/…` with a gitlink file.

**Acceptance criteria:**
- [ ] `.pi/agent/extensions/pi-sidepanel-dash/.git` is a **file** (gitlink),
      matching siblings; git data lives under
      `dotVault/.git/modules/.pi/agent/extensions/pi-sidepanel-dash`.
- [ ] `git -C dotVault submodule status` shows dash like the others (no `+`/`-`
      surprise; recorded SHA exists on the remote).
- [ ] No commits are lost: the SHA the parent records is present on
      `pi-sidepanel-dash`'s remote before/after.
- [ ] Working tree of dash is clean afterward (or only intended changes remain).

**Verification:**
- [ ] `file .pi/agent/extensions/pi-sidepanel-dash/.git` → "ASCII text".
- [ ] `git -C dotVault status` shows no unexpected submodule churn.
- [ ] `cd` into dash, `git log -1` matches the parent's recorded pointer.

**Dependencies:** None (git-ops only; do **not** combine with code commits).
**Files likely touched:** none in working tree (git metadata move). Procedure:
ensure dash's current commit is pushed to its remote → deinit/move `.git` into
`.git/modules/…` (or re-clone via `git submodule absorbgitdirs`) → re-checkout.
**Estimated scope:** S — but irreversible if mishandled; back up `.git` first.

---

## Checkpoint: after D1–D3

- [ ] `node --test test/*.test.ts` — all suites pass.
- [ ] No home-rolled `visibleWidth` remains; `skillEntries` bounded; busy emitted.

## Checkpoint: after D4

- [ ] dash behaves like every sibling submodule; parent status clean.

## Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| `git absorbgitdirs` / move loses unpushed commits | High | Push dash to its remote first; back up the `.git/` dir before moving. |
| Removing local `visibleWidth` changes width math | Med | Keep render fixtures; diff output before/after D2. |
| Submodule pointer orphan on push | High | Commit inside dash, push it **before** the parent pointer (repo `AGENTS.md`). |

## Out of scope (tracked elsewhere)

- Missing `LICENSE` (trivial: add MIT, matching siblings — README already claims
  MIT).
- Stale README (docs: missing install/keybindings/previews; "Top Tools" says 5,
  code caps at 10).
- CI `branches: [master]`→? and `@v6` vs documented `@v4` (cross-cutting / doc
  drift).
- `render(width, height?)` interface extension (decide framework-wide whether to
  document `height` or drop the dependency).
