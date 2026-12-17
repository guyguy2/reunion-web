# AGENTS.md

Guidance for coding agents working in `reunion-web`.

## Overview

`reunion-web` is a private, Hebrew right-to-left (`lang="he" dir="rtl"`) high school class reunion web app. One Node process serves the JSON API, passcode-gated media, and the built React SPA. Production runs as a single container on Railway with all persistent state (SQLite database, image tiles, uploads, custom branding) in `DATA_DIR` (`/data` in production).

### Stack

- **Runtime & Package Manager**: Node 24 (`.node-version`), `pnpm` (`pnpm@10.33.0`), ESM (`"type": "module"`).
- **Server**: TypeScript, Hono (`@hono/node-server`), Node built-in `node:sqlite` (`DatabaseSync`), `sharp`. Bundled for production with `esbuild`.
- **Client**: React 19, React Router v7, Vite 8, Tailwind CSS v4, OpenSeadragon, Annotorious (`@annotorious/openseadragon`), MediaPipe (`@mediapipe/tasks-vision`), `img-comparison-slider`.
- **Testing**: Vitest (`environment: 'node'`) for API and client helper tests; Playwright (`chromium`, `he-IL` locale) for end-to-end browser tests.

## Repository Layout

- `server/` - Hono backend, one file per domain:
  - `index.ts` (HTTP entry point), `app.ts` (middleware, public/member/owner routes, static SPA serving), `admin.ts` (`/api/admin/*`), `config.ts`, `db.ts` (SQLite setup and migrations), `auth.ts` (sessions, PIN scrypt hashing, in-memory rate limiters/lockouts), `http.ts`.
  - Feature modules: `people.ts`, `scenes.ts`, `images.ts`, `roster.ts`, `notes.ts`, `tapes.ts`, `videos.ts`, `quotes.ts`, `album.ts`, `branding.ts`, `credits.ts`, `feedback.ts`, `recovery.ts`, `email.ts`, `demo.ts`.
- `web/` - Vite + React SPA (`root: 'web'` in `vite.config.ts`):
  - `index.html`, `public/branding/` (neutral placeholder branding assets).
  - `src/App.tsx`, `src/store.tsx`, `src/api.ts`, `src/styles.css`.
  - `src/routes/` (pages; `Admin.tsx` and `Branding.tsx` are lazy-loaded) and `src/components/` (shared UI).
  - Pure client helpers (`yearbook.ts`, `tapes.ts`, `videos.ts`, `roster.ts`, `days.ts`, `personLink.ts`, `fetchImage.ts`, `taggerSave.ts`, `adminBusy.ts`, `adminKeys.ts`, `adminOnce.ts`, `adminQueue.ts`, `adminBackup.ts`, `detectFaces.ts`, `useEscape.ts`).
- `content/event.json` - Placeholder event metadata showing the schema for `EVENT_JSON`.
- `scripts/` - `seed.ts` (demo data), `import-roster.ts` (CLI roster import), `gmail-relay.gs` (Google Apps Script HTTPS mail relay).
- `tests/` - Vitest suites covering API, auth, hardening, admin, portrait wall, email, roster, and client helpers.
- `e2e/` - Playwright specs (`*.spec.ts`), `fixtures.ts`, `server.ts`, `global-setup.ts`.
- `docs/` - `manual-tests.md` (post-deploy checklist) and `switch-gmail-sender.md`.

## Commands

```sh
pnpm dev                  # API (tsx watch, loads .env) + Vite dev server on :5173
pnpm typecheck            # tsc --noEmit
pnpm test                 # vitest run
pnpm test:e2e             # pnpm build && playwright test (Chromium)
pnpm build                # builds dist/web and dist/server/index.js
pnpm start                # runs dist/server/index.js (reads process env, not .env)
pnpm seed                 # seeds demo data into an empty DATA_DIR
pnpm roster:import <file> # applies an exported roster JSON file
```

Notes:
- Always run Playwright through `pnpm` (e.g., `pnpm exec playwright test e2e/smoke.spec.ts`), never a global `playwright` binary.
- `pnpm release` deploys to Railway after running typecheck, tests, build, and a clean-git check. Never run `pnpm release` unless explicitly instructed.
- `pnpm dev` proxies `/api`, `/media`, and `/booth` to the API server, while `/branding/*` serves placeholders directly from `web/public/branding/`. To test uploaded branding locally, run `pnpm build && pnpm start`.

## Code & Style Conventions

- **TypeScript**: `strict: true` and `allowImportingTsExtensions: true`. Always include explicit `.ts` / `.tsx` extensions on relative imports.
- **Hebrew UI & Errors**:
  - All user-facing copy, labels, and validation errors are in Hebrew (RTL layout).
  - In `server/app.ts`, `badRequest()` forwards error messages containing Hebrew characters to the client as-is and replaces non-Hebrew/internal errors with a generic Hebrew message (`הבקשה לא תקינה`) while logging the real error. Throw Hebrew `Error` messages for user-facing validation failures; keep internal errors in English so they are not exposed.
- **Database & Migrations (`server/db.ts`)**:
  - Uses `node:sqlite` (`DatabaseSync`) with WAL mode and `PRAGMA foreign_keys = ON`.
  - `MIGRATIONS` is **append-only** (versioned by `PRAGMA user_version`). Never modify an existing shipped migration; append a new SQL entry instead.
  - Wrap multi-step writes in `BEGIN` / `COMMIT` / `ROLLBACK`. Delete disk files only after `COMMIT`, and remove newly written files on `ROLLBACK` (see `DELETE /api/me` and `rebuildWall`).
- **Client Helpers**: Extract non-trivial UI state/logic into small pure TypeScript helpers (like `taggerSave.ts`, `adminBusy.ts`, `yearbook.ts`) so they can be unit-tested in Vitest under Node without jsdom.

## Security & Privacy Invariants

Preserve these invariants on every change:

1. **No real data or secrets in git**: Real class photos, school branding images, the standalone booth HTML, real event details, `GOOGLE_PHOTOS_ALBUM_URL`, and credentials must never be committed. Real event details come from `EVENT_JSON`; real branding lives in `DATA_DIR/branding/` and the photo booth lives in `DATA_DIR/booth/index.html`.
2. **Passcode gate**: Everything under `/api/*` and `/media/*` must require a valid signed `reunion_session` cookie (`requireSession`). Only `/healthz`, `/branding/*`, `/booth`, `/api/session`, `/api/login`, and `/api/logout` are public. Every response sets `X-Robots-Tag: noindex, nofollow`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: same-origin`.
3. **Session & token handling**:
   - The session cookie embeds an HMAC of the active passcode, so changing `CLASS_PASSCODE` or `ADMIN_PASSCODE` invalidates existing sessions for that role.
   - Profile ownership uses the `x-edit-token` header matched against SHA-256 hashes in `people.edit_token_hash` or `device_tokens.token_hash`. PINs use salted `scrypt`. Never store or return raw secrets or hashes in API responses.
   - `serializePerson(row, 'public' | 'full')` must omit hidden contact fields in `'public'` view and never expose `edit_token_hash` or `pin_hash`.
4. **Notes & staff privacy**:
   - Anonymous notes must store `null` for both `sender_id` and `sender_name`. Only the recipient may list, mark read, or delete their notes.
   - Staff tags (`is_staff = 1`) stay in the database for admin roster review (`listScenes(db, { staff: true })`) and must never leak into public scenes, search, or counts.
5. **Path confinement & body limits**:
   - Keep `sendFile` confined to its root directory and `/media/*` limited to `scenes` and `uploads`.
   - `/api/*` defaults to a 64 KB body limit; upload/import routes must be explicitly listed in `largeBodies` in `server/app.ts`, with `/api/admin/*` large limits enforced only after confirming `role === 'admin'`.
6. **Rate limiting**:
   - In-memory limiters in `server/auth.ts` key clients via `clientKey(c)` (`X-Real-IP` first for Railway, last `X-Forwarded-For` hop fallback).
   - Keep admin passcode failure tracking independent from class passcode logins so a valid class login does not reset admin lockout.

## Testing Expectations

- **Unit & API tests (`tests/`)**:
  - Run in Vitest's Node environment (`pnpm test`).
  - API tests create a temporary `dataDir`, open a fresh SQLite DB, pass a stub `Mailer` if testing email, and invoke `createApp(config, db, mailer).request(...)` directly.
  - Component markup tests use `react-dom/server` (`renderToStaticMarkup`) and pure helper imports rather than a browser/DOM emulator.
- **End-to-end tests (`e2e/`)**:
  - Run against the production build (`pnpm test:e2e`), using per-file isolated server instances seeded from demo data in `e2e/global-setup.ts`.
  - Always import `{ test, expect, login, PASSCODES }` from `./fixtures.ts`.
  - Use the `anotherUser` fixture instead of `browser.newContext()` so new contexts inherit `baseURL`, `he-IL` locale, a unique `x-real-ip`, blocked external requests, and automatic `pageerror` failure checks.
  - Tests within one spec file run sequentially against the same server and database (`fullyParallel: false`).
- **Verification**:
  - Run `pnpm typecheck && pnpm test` before finishing any code change.
  - Run `pnpm test:e2e` as well whenever modifying client UI, routes, builds, or end-to-end flows.
