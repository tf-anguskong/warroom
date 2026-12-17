# War Room — notes for working on the code

An incident-response "war room": per-incident voice rooms (LiveKit), chat channels that can be shared across incidents, a native spreadsheet, a timeline, roles and assignments, screen share, guest access by one-time link, and Okta / Microsoft Entra ID sign-in with SCIM. The README covers features and deployment; this file covers how the code is put together and the rules to keep.

## Commands

```powershell
npm install
npm run livekit:dev    # local LiveKit in Docker (devkey / secret)
npm run dev            # API on :3000 (tsx watch) + Vite on :5173, proxied
npm run build          # client (vite) then server (tsc → server/dist)
npm run typecheck
npm run setup-link -w server   # print a one-time admin link (first admin / recovery)
```

- Open http://localhost:5173. In development, **developer sign-in** (name + email, no password) is on; the first user becomes an admin.
- Dev data: `server/data/warroom.db` (SQLite) plus generated keys (`.session-secret` / `.dev-session-secret`). Delete the folder for a clean slate.
- There is no unit-test runner. Changes are verified with end-to-end scripts that drive a throwaway server (`DATA_DIR=<temp>`, `--port 3100`) over HTTP, plus a pass in the browser. Run `npm run build` before calling something done.

## Layout

```
server/src/
  index.ts        Express app, router order, startup (applySettings → listen → setup link)
  config.ts       env-derived starting values (envDefaults) and the live `config` object
  settings.ts     Admin → Settings: field registry, DB storage, validation, Test, live apply
  setup*.ts       one-time setup/recovery links (setup-token.ts has no app imports: used by the CLI)
  hardening.ts    same-origin check (csrfOriginGuard for cookie writes, Socket.IO allowRequest), JSON error handler,
                  404s for unknown API paths, graceful shutdown (SIGTERM closes sockets, then the DB)
  db.ts           node:sqlite schema + additive migrations, `q` helpers, `tx`
  auth.ts         sessions (JWT cookie), OIDC (Okta, Entra), SAML (Entra), dev login, requireAuth
  sso.ts          provider list and SSO → user matching
  users.ts        user rows, admin sources, audit log (logAdminAction)
  scim.ts         SCIM 2.0 (Okta / Entra provisioning)
  api.ts          mounts routes/* under /api behind requireAuth (nothing else lives here)
  routes/         incidents.ts (snapshot, severity/status, roles, command, room admins), voice.ts, assignments.ts,
                  channels.ts (+ posting and reading messages), messages.ts (edit, delete/erase, history, copy, move),
                  timeline.ts (+ export.md), sheets.ts, admin.ts; common.ts has h() and str()
  http.ts         the Express Request type to use in handlers, defaultBody
  model.ts        row types, HttpError, mustIncident/mustChannel/mustSheet, incidentKey, STATUS_LABEL
  permissions.ts  canControl, commanderOf, roomAdminIds, requireControl, requireAdmin
  timeline.ts     addTimeline (emits live and feeds webhooks)
  messages.ts     postMessage, systemNotice, serializeMessage, mentions
  rooms.ts        createVoiceRoom, createChannel, createSheet, channelName
  notes.ts        Markdown notes; saves carry the version they started from (409 on conflict)
  files.ts        uploads to DATA_DIR/files with SHA-256; downloads; Files view API
  archive.ts      room export/import (.warroom: tar.gz + manifest, optional AES-256-GCM); archive-routes.ts, room-cli.ts
  email-login.ts  sign-in with emailed or admin-issued codes for accounts without SSO
  dashboard.ts    war room dashboard (status board + people and coverage), computed from the timeline, template
                  sheets (found by column name), presence and shifts; comms cadence per severity is config.comms
  webhooks.ts     outbound webhooks (Slack, Discord, Mattermost, Teams, generic signed JSON): global (admins) and per
                  room (canControl); fed by addTimeline; encrypted URLs, SSRF-guarded delivery queue. Not in archives
  shifts.ts       shift schedule; a 30 s ticker sends reminders and start/end notices (flags on each row so each fires once)
  guests.ts       guest invites, scopes, deny-by-default route allowlist, email codes, sweeper
  join-requests.ts  "Ask to join" from the room link (public /auth/rooms routes); admitting makes a normal invite.
                  Requests are short-lived, so they're deliberately not in archives
  agents.ts       AI agents: OAuth 2.1 server for MCP clients (DCR, PKCE, refresh rotation), room agent keys,
                  the deny-by-default AGENT_RULES route allowlist, grant lists/revoke. agent-context.ts holds the
                  AsyncLocalStorage that marks a request as an agent's. Grants are short-lived secrets: not in archives
  mcp.ts          MCP server at /mcp (Streamable HTTP, stateless); each tool calls this server's own /api with the
                  agent's token, so every permission check, timeline entry and live update is reused
  mail.ts         nodemailer transport (TLS required), dev outbox
  realtime.ts     Socket.IO: presence, incident rooms, guest-aware broadcast
  mentions.ts     <@user> / <@role:x> / <@here> tokens
  integrations/   Okta, Sumo Logic, CrowdStrike for the Investigate view; tracked endpoints and
                  their poller live in index.ts; secrets.ts = AES-256-GCM
client/src/
  pages/          Login, Join (guest), Setup, Dashboard, IncidentRoom, Admin
  components/     views and dialogs (AdminSettings, AdminIntegrations, Guests, Sidebar, ...)
  lib/            api, app context, socket, voice (LiveKit), format, formula
  styles.css      all styling; colour tokens on :root
docs/CLAUDE_DESIGN_PROMPT.md   design brief for Claude Design; update it when screens change
docs/SHOWCASE.md, docs/wiki/   executive tour and in-depth wiki; keep them in step with features and settings
scripts/capture-showcase.mjs   seeds a fictional incident and regenerates docs/images (needs `npm run build` and Chrome)
```

## Rules that matter

**Configuration lives in Admin → Settings, not in `.env`.**
- `config` is a single mutable object. `applySettings()` writes saved values into it (saved > environment > default) at startup and after every save. Read `config.x` at the moment you need it; never copy it into a module-level constant.
- Anything that caches a client built from config (OIDC discovery, SAML, the SMTP transport) must reset it in `onSettingsChanged`.
- New setting: add a field to `FIELDS` in `settings.ts` (section, kind, label, help, `base`, `apply`); the admin page renders it automatically. Add a Test case in `runTest` if it reaches an external system. Update the README Settings table.
- Secrets use kind `secret`: encrypted at rest, never returned to the browser (only `isSet`), never written to the audit log. An empty secret in a save means "keep".
- Only process-level values stay in the environment: `PORT`, `DATA_DIR`, `NODE_ENV`, `CLIENT_DIST`, `LIVEKIT_KEY_FILE`, and the optional `SESSION_SECRET` / `INTEGRATIONS_KEY` overrides.
- Development sign-in can never be on in production.

**Requests from browsers.**
- Cookie-authenticated writes go through `csrfOriginGuard`: they must come from `config.publicUrl` or the request's own host. A route that must accept a cross-site POST (like SAML's ACS) goes in `CROSS_SITE_OK` in `hardening.ts`, and must not trust the session cookie.
- `req.ip` is only as good as `config.proxyHops` (Admin → Settings); never read `X-Forwarded-For` yourself.
- Express 5 passes errors thrown by `async` handlers to `errorHandler`; routes still use `h()` so `HttpError` becomes a JSON response.
- Import `Request` from `http.ts`, not from `express` (Express 5 types route params as possible arrays). `defaultBody` there keeps `req.body` an object when a request has no body; a router with its own body parser needs it too.
- Express 5 route paths can't contain regex (`:action(copy|move)`) or `:param?`; they crash at startup, which typecheck and build don't catch. Register one literal route per action.
- CI (`.github/workflows/ci.yml`) runs typecheck, build, `npm audit --omit=dev --audit-level=high` and CodeQL.

**Guests are deny-by-default.**
- `requireAuth` runs `guestAllowed`. A new `/api` route is closed to guests unless it is added to `RULES` in `guests.ts` with a scope check.
- Realtime: `emitToIncident` drops events for guests unless they are in `GUEST_EVENTS` or pass a per-socket `canSee` check (`timeline:*`, `sheet:*` with `sheetId`, `note:*` with `noteId`). New events that carry content need that check.
- Guest users can't be admins, IC or room admins, and lose access when it expires, when the incident resolves, or when it's revoked.

**AI agents are deny-by-default too.**
- A request with `Authorization: Bearer` is an agent's (room key `wrk_…` or OAuth access token `wra_…`). `requireAuth` resolves it and only routes in `AGENT_RULES` (`agents.ts`) are open, each with a scope (`read`, `write`, `investigate`) and a war room check. New routes stay closed to agents unless added there.
- Room keys are personal: each acts as the person who created it. Guests may create one only when their scope has `agents: true`; a guest's agent also goes through `guestAllowed`, and its key dies with the guest's access or that flag.
- `canControl` is always false inside an agent request (`currentAgent()`), so moderation, roles, invites and admin can never be reached by an agent.
- Messages and timeline entries record `agent` (the agent's name) when an agent made them; show it wherever the author is shown.
- New MCP tools go in `mcp.ts` and call the REST API through `call()`, never the database directly. Tool output that contains content from people or providers must be labelled as data.

**Outbound webhooks.**
- Webhook URLs are secrets: `secret_enc` only, never returned (show `url_hint`). Delivery goes through `post()` with `guardedLookup` (no internal addresses after DNS unless `config.webhooks.allowPrivate`), no redirects, retries only on 5xx/429/network.
- New webhook events: map a timeline type (or a `ref` marker) in `timelineToWebhooks`, add it to `EVENTS` with a label, and format it in `messageFor`. Respect `detail === 'brief'`: no titles, text or names.
- Defuse mentions in anything sent (`defuse`, Slack escaping, Discord `allowed_mentions`).

**Messages.**
- Never overwrite a message's text without first saving the old version to `message_revisions` (`keepVersion`): edits are `reason = 'edit'` (anyone who can see the message may read them), deletes are `reason = 'delete'` (only `canControl`). Erase is the one exception: it removes the revisions on purpose.
- Moderating someone else's message (edit, delete, copy, move) needs `canControl` for the war room the request comes from (`incidentId`), and writes a `moderation` timeline entry without the deleted text.

**Identity.**
- Entra accounts are matched by object ID, then UPN. Never use Entra's `email` claim to find an account (users can edit it). Okta email is trusted.
- SAML must stay strict: signed assertions, `InResponseTo` required (no IdP-initiated), tenant-specific issuer.
- `returnTo` redirects go through `safeReturnTo` (same-origin paths only).

**Module boundaries.**
- Shared war room logic lives in the small modules (model, permissions, timeline, messages, rooms). Feature modules import those, never `api.ts` or a file in `routes/`. Don't add `await import()` to dodge a cycle; the ones left in `guests.ts` (auth, agents) are a known cycle still to untangle.
- New core routes go in the matching `routes/*.ts` file, wrapped in `h()`, throwing `HttpError` for user-facing failures.

**Room control and accountability.**
- `canControl` = not a guest AND (app admin OR IC OR room admin OR the room has no IC and no admins). Gate moderation routes with it.
- Anything that changes who does what (roles, command handoff, assignments, tasks, guests, moves) writes a timeline entry, so the export can answer "who did what".

**Database.**
- `node:sqlite` (Node 24+). Migrations are additive and idempotent: `CREATE TABLE IF NOT EXISTS`, then add missing columns one at a time after checking `PRAGMA table_info`. `tsx watch` can restart halfway through an edit, so never assume a table was created with its newest columns.
- Store only hashes of tokens and codes (invites, setup links, email codes).
- Admin actions go through `logAdminAction`.

**Integrations.**
- Read-only by design: credentials should only need read scopes, and nothing writes back to the provider.
- Anything typed by a responder that goes into a provider query (Okta filter, Falcon FQL) is validated and quoted; never splice raw input into a query.
- Pollers (Okta watches, tracked endpoints) stop when the incident resolves or the integration is disabled, cap how much they post per poll, and record errors on the row instead of throwing.
- Links from provider data shown in the browser must be checked (https only).

**Files.**
- Uploads are raw bytes (`application/octet-stream`, real type in `X-File-Type`) so `express.json` never parses them; they stream to disk while hashing and stop at the size limit.
- Only images recognised by magic bytes are served inline; everything else is `application/octet-stream` + `attachment`, always with `nosniff` and a sandbox CSP. Never serve uploaded content as HTML/SVG.
- Notes only display images from `/api/files/<id>`; external images are not loaded.
- The viewer (`components/FileViewer.tsx`, lazy-loaded) renders from raw bytes fetched with `?download`/`?preview`: pdf.js with XFA and scripting off (its image decoders are copied to `/pdfjs/` by `vite.config.ts`; never add its quickjs script engine), mammoth + DOMPurify for .docx, plain text for the rest. Never hand a file to the browser to render natively, and never inject unsanitised HTML from a file.

**Client.**
- React 19 + Vite, plain CSS with tokens (no UI framework). Make controls the viewer can't use visibly read-only, with a short reason, instead of hiding them.
- Text is plain and specific: say what happened and what to do next.

## Gotchas

- On Windows, Vite's watcher sometimes misses files written by scripts (Python, sed). If the browser keeps serving an old module, `touch` the file.
- The Vite dev server proxies `/api`, `/auth`, `/scim` and `/socket.io` to `:3000`. Pages that call the API must use those prefixes.
- Voice features (mute, move, remove) call LiveKit's server API at `config.livekit.apiUrl`; with `npm run livekit:dev` that's `http://localhost:7880`.
- In Docker, War Room writes the LiveKit key pair to `LIVEKIT_KEY_FILE` on the shared `livekit-keys` volume, and LiveKit starts after the app is healthy.

**Quick mode and archives.**
- `WARROOM_MODE=now` (config.mode) is the temporary-instance mode used by `warroom-now.sh`: email sign-in on, responder invites by whoever runs the room, export banner.
- Every invite needs a code when it can (`needsCode`): emailed if SMTP works, otherwise shown once to the inviter (`code_mode = 'manual'`).
- New tables that belong to a room must be added to `SPECS` in `archive.ts` (with ID columns marked) or they won't survive export/import. Bump `VERSION` for incompatible format changes.
- Shell files must keep LF line endings (`.gitattributes`).

## Don't

- Don't commit `.env`, `server/data/`, or any key, certificate or token.
- Don't log or return secrets, codes or full tokens.
- Don't add configuration that requires editing a file on the server; add a setting instead.
