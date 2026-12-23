# Pilot Ops — Project Handoff

_Last updated: 2026-12-23_

This document is the single-page orientation for anyone taking over, operating, or
reviewing **Pilot Ops** — the GGIS UAV operations platform. It covers what the system
is, how it's deployed, everything built to date, how to operate it, and what's still
open. Deep procedural docs are linked where they exist; this file is the map.

---

## 1. What Pilot Ops is

A multi-tenant web platform for running drone (UAV) flight operations end to end:

- **Organizations** sign up, each fully isolated (own pilots, fleet, flights, media, config).
- **Admins** manage the team, fleet, KYC verification, incidents, and org settings.
- **Pilots** run pre-flight checks, start/stop missions, and fly.
- **Live video** from the drone controller's screen is cast into the matching flight's
  livestream in near-real-time (sub-second), recorded, and attached to the flight.
- **Stakeholders** get mission start/end notices, a public "watch live" link, and a
  post-flight summary email (with PDF).

Companion pieces:
- **GGIS UAV Companion** — native Android app installed on the drone controller that
  mirrors the controller screen and casts it into Pilot Ops.
- **Watch page** — public, per-org keyed page for viewing a live flight without an account.

---

## 2. Architecture at a glance

```
                          ┌───────────────────────────── Supabase Cloud ─────────────────────────────┐
  Browser (SPA)  ───────► │  Auth (GoTrue) · Postgres + RLS · REST (PostgREST) · Realtime · Storage    │
  pilothub.ggis.africa    │  project ref: zfpuulhgcubndcywfjxy                                          │
  pilotops.vercel.app     └───────────────▲──────────────────────────────────▲──────────────────────────┘
                                          │ service-role (server only)        │ Send Email Hook (signed)
                                          │                                   │
  Controller (Android) ──RTMP/SRT──►  ┌───┴──────────── EC2 stream server ────┴───┐
  GGIS UAV Companion                  │  pilotops-stream.duckdns.org               │
                                      │  Caddy (TLS) → MediaMTX (video) +          │
  Browser ◄──WHEP/HLS via Caddy───────│  stream-gateway (Node: auth, recordings,   │
                                      │  invite/auth/summary emails)               │
                                      └────────────────────────────────────────────┘
```

**Frontend:** Vite multi-page app (React + `window.*` global-module pattern). Pages:
`index` (dashboard), `login`, `admin-login`, `admin-signup`, `watch`. Built to a static
`dist/`.

**Backend data:** Supabase Cloud. Multi-tenancy is enforced by `org_id` columns +
restrictive Row-Level-Security (`org_isolate`) policies. New API-key system in use:
`sb_publishable_…` for the frontend (respects RLS), `sb_secret_…` server-side (bypasses
RLS). Legacy anon/service_role JWTs are disabled.

**Streaming/email server:** a single EC2 host running Docker Compose — Caddy (auto-TLS),
MediaMTX (ingest RTMP/SRT → redistribute WebRTC/WHEP + HLS, record fmp4), and
`stream-gateway` (Node/Express ESM). The gateway holds the service-role key and is the
only component that sends email and writes recordings.

---

## 3. Deployments — where everything runs

| Piece | Location | How it updates |
|---|---|---|
| **Staging frontend** | `pilotops.vercel.app` | **Auto-deploys** on every `git push` to `main`. Use this to test. |
| **Production frontend** | `pilothub.ggis.africa` | **Static build**, hosted by the web team on cPanel. **Frozen** until you hand them a fresh `dist/`. Does NOT auto-update. |
| **Backend** | Supabase Cloud, ref `zfpuulhgcubndcywfjxy` | Migrations applied by hand (SQL editor / CLI). Shared by both frontends. |
| **Stream + email server** | EC2 `pilotops-stream.duckdns.org` | `git pull` + `docker compose up -d --build` over SSH. |
| **Android app** | GGIS UAV Companion (sideloaded APK) | Built locally, signed, sideloaded onto controllers. |

> **Key operational fact:** both frontends share the **same** Supabase + EC2 backend.
> A backend or gateway change is live for both instantly. A frontend change is live on
> vercel immediately but only reaches pilothub after a `dist` handoff. When something
> "works on vercel but not on pilothub," it's almost always this gap.

---

## 4. What's been built (chronological feature history)

The project has **95 commits**. Grouped by theme:

**Foundation**
- Full-stack Vite/React SPA + self-hosted Supabase schema, functions, RLS, storage.
- Flight Hub (active/inactive states, nav badges), multi-screen view, expand/remove tiles.
- Secure admin sign-up (first-run bootstrap) that closes the `is_admin` privilege hole.
- Start-mission flow: pilot-in-command = signed-in user, selectable co-pilot.
- Post-flight summary: recipient management, send, PDF attachment.

**Multi-tenancy & org config**
- Isolated organizations (`org_id` + RLS everywhere).
- Per-org roles/sectors config; working notification bell + settings menu.
- Per-org branding (org name + "powered by GGIS").

**KYC & onboarding**
- Role-aware KYC captured at registration; admin verification gate.
- KYC restricted to crew; member-detail view in the Team roster.
- **Confirmation email** after new-org registration (via Send Email Hook — see §6).
- **Invite links emailed** to the invited member's address.
- **KYC gate**: members cannot use any feature until an admin verifies them.

**Live video (GGIS UAV Companion)**
- MediaMTX + stream-gateway; controller screen → RTMP/SRT → WHEP/HLS in the browser.
- `LiveVideoFeed` web player replaces the old simulated feed; HLS fallback.
- Controller pairing on Start mission (companion code entry).
- Android app built, signed, APK produced; release signing config.
- Controller location shown on the map.
- Per-player and per-watch-tile **Data saver** (snapshot) toggle; auto-pause when hidden.
- **Live drone position + telemetry from DJI FlightHub 2** (2026-12-11): drone and
  controller both on the map; altitude / speed / battery / home distance tiles replace the
  old hardcoded placeholders (Live stream, Flight Hub, Multi-screen). See §7.7.
- **CARTO basemaps fixed** (now keyed via `VITE_CARTO_API_KEY`); Voyager is the default.

**Email system**
- Real mission start/end notices + post-flight summary (Resend, then per-org SMTP).
- Per-org email config (SMTP or Resend) with a global fallback.
- Mismatched-cert SMTP tolerance (shared hosting presents `*.web-hosting.com`).
- Configurable per-org "Watch live" link in notices.
- Summary fixes: pilot name, draft handling, attachments.

**Ops, notifications, safety**
- Resilient watch-page polling + real-time in-app notifications (unread dot, mark-all-read, clear).
- Pilot lockout with admin notify + override; instant summary.
- Incidents, emergency reviews, integrations, webhooks.
- **Org deletion with a 48h grace period** + auto-purge.

**Member ops & tenant hardening (2026-12-11)**
- **Remove member** is now a real hard delete via gateway `POST /remove-member` (caller's
  own org only; blocks removing yourself, the last admin, or a platform admin). Previously
  it only dropped the row from the admin's screen.
- **Member status** changes (suspend/standby/…) persist explicitly with an error toast on
  failure (was a silent best-effort side-effect of the cache helper).
- **Last active / Joined** in Members & Invites are real: mapped from
  `profiles.last_active` / `created_at` (were hardcoded to page-load time). A heartbeat
  (`src/api/activity.js`) stamps `last_active` on load, every 5 min while the tab is
  visible, and on tab return — pilot app + admin console. "Never" = no recorded activity.
- Gateway provisioning (`/platform/create-org`, `register-pilot`, `create-demo-pilot`)
  looks up roles **within the target org** (was name-only → could pick another org's
  role) and seeds org config (`seed_org_config`) first. Auth `deleteUser` errors are now
  checked; `purgeOrg` fails loudly if the org row survives.
- **Migration 0041** scopes `set_member_admin` / `set_member_roles` to the caller's org —
  before, any org admin could promote or re-role a member of another org (see §5).
- Caddy (both `deploy/stream-server/` and `docker/`) now routes `/platform/*` and
  `/remove-member` to the gateway. **Before this, the stream server's Caddy answered
  `/platform/*` itself with a plain 200**, so platform-console calls through it never
  reached the gateway.

**Logbook & compliance — Phase 1 (2026-12-23, migration 0043)** — DroneLogbook-style layer, see §7.8
- Recorded **flight track** (from FlightHub 2 telemetry) with map replay, altitude profile, GPX export.
- Flight stats on completion (distance, max altitude, max range); aircraft hours + flight count
  and **battery cycles** roll up automatically; battery picker on Start mission.
- **Maintenance schedules** by hours / flights / days, Mark done + service history.
- **Pilot documents** (licence, medical, insurance…) with scans and expiry alerts.

**Deployment tooling & docs**
- Managed path: Supabase Cloud + static host.
- `cloud-bootstrap.sql` one-shot Supabase Cloud setup.
- `scripts/build-dist.sh` — safe one-command frontend handoff (aborts if a secret key
  leaks into the bundle, verifies project/stream host, zips as `pilotops-dist-<date>.zip`).
- Docs: `DEPLOY.md`, `DEPLOY-CLOUD.md`, `DEPLOY-STATIC.md`, `TRANSFER-GUIDE.md`.

---

## 5. Database migrations

Applied in order under `supabase/migrations/`. Highlights:

| # | What |
|---|---|
| 0001–0004 | Base schema, functions, RLS, storage |
| 0005–0007 | Member IDs, permissions, admin signup |
| 0008–0009 | **Multi-tenancy**, per-org config |
| 0010 | **KYC** (`profiles.kyc_status`: pending/verified/rejected) |
| 0011–0020 | Streaming, pairing, public watch, public chat, auto-logbook, permanent/active watch keys, ingest keys |
| 0021–0025 | Integrations, webhooks, crew exclusivity, pilot lockout, notifications realtime |
| 0026–0028 | Per-org email settings, SMTP cert flag, email live-url |
| 0029 | Org deletion (48h grace) |
| 0030 | **profiles SELECT grant** — restores table-level grant after legacy keys were disabled (fixed the "not an admin" login bug) |
| 0031 | **finalize_my_invite()** — email-keyed, idempotent invite acceptance (assigns org + roles, marks accepted). Robust against a lost invite token; run on the member's first sign-in/app entry |
| 0032 | **aircraft write policy** — permissive RLS so `fleet.manage` holders (Maintenance Tech) can manage the aircraft registry, not just admins (see §7) |
| 0033 | **org isolation fix** — re-asserts the `trg_org_id` trigger + restrictive `org_isolate` policy across all per-org tables (a fresh DB or a partial apply can leave the restrictive policy inactive → cross-org leakage, e.g. stations). Idempotent; safe to re-run |
| 0034 | **logbook attachment** — `log_path/log_name/log_size` on `logbook_entries` so a pilot can attach a raw `.bin` flight log to a manual entry (file lives in the `media` bucket) |
| 0035 | **platform super-admin** — `platform_admins` table + `auth_is_platform_admin()`, license columns on `organizations` (`license_status`/`license_expires_at`/`seat_limit`), `org_is_licensed()` (see §7.5) |
| 0036 | **platform RPCs** — cross-tenant `platform_list_orgs`, `platform_org_members`, `platform_set_license`, `platform_rename_org`, `platform_get/set_org_email_settings` (all gated on `auth_is_platform_admin()`) |
| 0037 | **platform_set_pilot_code** — platform-admin/service-role launch-code setter so the platform console can (re)set any member's code and issue codes for demo pilots (see §7.5) |
| 0038 | **device licensing** — `license_keys` + `device_activations` tables; member RPCs `device_status`/`activate_device` (scoped to `auth_org()`), platform RPCs `platform_list_license_keys`/`platform_create_license_key`/`platform_revoke_license_key`/`platform_release_device`; `platform_list_orgs` gains a `device_count` (see §7.6) |
| 0039 | **device token → text** — widens `device_activations.device_token` (uuid→text) and recreates `device_status`/`activate_device` with `p_token text`, so the Android companion can bind with its hardware `ANDROID_ID` alongside the web app's UUID (see §7.6) |
| 0040 | **seed_org_config → service_role** — the gateway calls `seed_org_config` when provisioning orgs/pilots via `/platform/*` |
| 0041 | **org-scoped member RPCs** — `set_member_admin` / `set_member_roles` restricted to the caller's org (were cross-tenant; roles matched by name across all orgs). Also deletes existing cross-org `member_roles` links |
| 0042 | **drone telemetry** — `flights.drone_lat/drone_lng/telemetry/telemetry_at`, written by the gateway from DJI FlightHub 2 while a flight is live (see §7.7) |
| 0045 | **mission planning (phase 3)** — `mission_plans` (ops calendar, risk score + answers + weather snapshot), `no_fly_zones` (circle/polygon, altitude band, active window; admins manage), `link_plan_flight()`, `run_compliance_alerts()` adds a 24 h mission reminder (see §7.10) |
| 0044 | **log import (phase 2)** — `flight_track.entry_id` (tracks on manual logbook entries), entry track/stat columns, shared `track_stats()` (rollup now uses it), `import_entry_track()` + `count_entry_on_aircraft()` RPCs (see §7.9) |
| 0043 | **logbook & compliance phase 1** — `flight_track` + track trigger, completion rollup (flight stats, aircraft hours/`flight_count`, battery cycles via `flights.battery_ids`), maintenance rules + `maintenance_log` + `complete_maintenance()`, `currencies` document fields + pilot self-manage policy, deduped alerts (`notifications.dedupe_key`) + `run_compliance_alerts()` (see §7.8) |

> **Pending live-DB migrations checklist.** These aren't obvious from the app code
> (the policies/functions live only in the migration files). On any DB — especially a
> fresh Supabase project — confirm **0033** (org isolation), **0034** (logbook attach),
> **0035 + 0036 + 0037** (platform), **0038 + 0039** (device licensing), **0040 + 0041** (gateway seeding, member RPC scoping), **0042** (drone telemetry), **0043** (logbook & compliance), **0044** (log import), **0045** (mission planning) have been applied.
> `cloud-bootstrap.sql` bundles the base schema; the later migrations (0026+) must be
> applied after if not included.

---

## 6. Onboarding & email — how the current flow works

**Registration → confirmation email**
1. `admin-signup.js` calls `supabase.auth.signUp` with `pending_org_name` stashed in
   user metadata and `emailRedirectTo = <origin>/admin-login.html`.
2. Supabase fires the **Send Email Hook** (Standard Webhooks spec) → POSTs the signed
   payload to the gateway (`/auth-email-hook` or `/email-hook`).
3. The gateway verifies the HMAC signature, builds the verify link from the **Supabase
   project URL** (`${SUPABASE_URL}/auth/v1/verify?token=…&type=…&redirect_to=…`), and
   sends a branded email through the cert-tolerant transport.
4. If no session comes back (confirm-email on), the signup page shows a **"Confirm your
   email"** screen (`showConfirm()`).
5. User clicks the link → verified → redirected to admin sign-in. On first sign-in the
   org is created from `pending_org_name` (deferred org creation in `admin-login.js`).

Why the hook (not Supabase's built-in SMTP): the shared host's cert mismatch
(`*.web-hosting.com`) can't be tolerated by Supabase's built-in SMTP; the gateway's
nodemailer transport can (`smtp_allow_invalid_cert`).

**Invited-member registration → confirmation → launch code** (`login.js`)
1. `members-invites.jsx` POSTs to the gateway `/send-invite`, which emails the invite
   link through the inviting admin's org transport. Revoked invites drop off Pending.
2. The member opens the link, fills name + KYC + password, and registers. Because
   email confirmation is on, `signUp` returns no session — so the KYC, a generated
   pilot code, and the invite token are **stashed in `user_metadata`** and a
   **"Confirm your email"** screen is shown. (Same Send Email Hook as above.)
3. If the email is **already registered**, `signUp` is a silent no-op (enumeration-safe:
   empty `identities`); the flow detects this and tells them to **sign in instead**.
4. Member confirms → returns to `/login.html` → signs in. On first sign-in, the
   **finalizer** runs: `finalize_my_invite()` (accepts the invite by email → org + roles),
   saves the stashed KYC, sets the pilot code, and **reveals the launch code**.
5. The finalizer **also runs on first app entry** (`main.jsx`) as the guaranteed
   chokepoint, and the launch code is shown again on the KYC-pending gate so a gated
   member can still save it.

Why email-keyed (`finalize_my_invite`, migration 0031): the old token-based
acceptance broke when the stashed token was lost (e.g. a duplicate `signUp`), leaving
the invite permanently "pending". Accepting by the signed-in user's email is robust and
idempotent. Note: `supabase.rpc()` **resolves with `{error}` — it does not throw** — so
RPC errors must be checked, not wrapped in try/catch.

**KYC gate** — `main.jsx` blocks non-admins whose `kyc_status !== 'verified'` with a
"pending verification" screen (which also shows their launch code). Founders are
auto-verified via `create_org_and_claim`. An admin verifies members in the Team roster
(`set_kyc_status`).

**Deliverability caveat (now blocking):** emails **send** but land in Gmail spam without
SPF/DKIM/DMARC for `pilothub.ggis.africa`. Since invited members **must** click the
confirmation link to finish, this blocks real onboarding until fixed in
cPanel → Email Deliverability.

**Auth redirect config (required):** Supabase → Authentication → URL Configuration must
list **both** `https://pilotops.vercel.app/**` and `https://pilothub.ggis.africa/**` under
Redirect URLs. Otherwise GoTrue ignores the requested `redirect_to` and sends the confirm
link to the Site URL. Confirm links always return to the origin the member **registered**
on — don't mix sites within one test.

---

## 7. Roles & access model

There are **two areas** on the same domain, each with its own auth storage key
(`src/api/supabase.js`) so a person can be signed into both independently:

- **Operational Pilot Ops app** (`/`, sign in at `/login.html`) — pilots **and all
  other operational roles** work here.
- **Admin console** (`/admin*.html`, sign in at `/admin-login.html`) — admins, **plus
  specific non-admin roles scoped to just their pages** (see below).

**Who can enter the operational app:** anyone holding an operational role
(`PILOT_OPS_ROLES` in `main.jsx`: Pilot, Co-pilot, Mission Commander, Safety Officer,
Observer, Maintenance Tech, Dispatcher, Director). The **KYC gate** still applies to
non-admins.

**Permissions** are the union of a member's roles' `permissions` arrays (`0006`),
enforced **server-side by RLS** via `auth_has_perm(...)` — so unchecking a permission
actually blocks the action, not just the button. Canonical vocabulary:
`flight.create, incident.create, media.upload, report.create, battery.update,
fleet.manage, emergency.review, audit.read`, and `*` (admin/Director).

**Role-scoped admin access** — some tools live in the admin console but are needed by
non-admin roles. Rather than duplicate them, those roles get into the console with a
**nav filtered to only their pages** (`ADMIN_PAGE_PERM` in `admin-app.jsx` is the single
source of truth; the login gate and `admin-main.jsx` mirror it via `ADMIN_SURFACED_PERMS`):

| Role | Permission | Admin pages they see |
|---|---|---|
| Maintenance Tech | `fleet.manage` | Aircraft registry (+ batteries) |
| Safety Officer | `emergency.review`, `audit.read` | Emergency reviews, Incident log, Audit log |
| Admin / Director | `*` | Everything |

Enforcement is layered: **login gate** (`admin-login.js` — must hold a surfaced
permission), **nav filter + hash guard** (`admin-app.jsx` — can't reach admin-only pages
by URL), **scoped permissions** (`admin-main.jsx` loads real perms, not `*`), and
**RLS** (writes gated server-side; migration 0032 added the aircraft-write policy for
`fleet.manage`). A role with no surfaced permission (e.g. a plain Pilot) is refused at
the console login with *"This account doesn't have admin-console access."*

To change what a role can do or see: edit its permissions in **Admin → Roles &
permissions** (`set` via the roles table). To add a new scoped admin page, add an entry
to `ADMIN_PAGE_PERM` and (if it needs a new write) an RLS policy gated on that permission.

---

## 7.5 Platform super-admin (Geoinfotech)

A separate console for the **platform operator** (Geoinfotech) to manage every org
that registers — above and outside any single tenant. It deliberately crosses the
`org_isolate` boundary, but **safely**: the tenant RLS is never weakened.

**Where it lives**
- `/platform-login.html` → `src/platform-login.js` — dedicated sign-in, gated on
  `auth_is_platform_admin()`. Non-platform accounts are rejected even with valid creds.
- `/platform.html` → `src/platform-main.jsx` → `src/platform-app.jsx` — the console:
  Organizations table (license, seats, members, flights, email-configured), **Create
  organization**, and a per-org **Manage** drawer (License / Devices / Email delivery /
  Members / Danger).
- Uses its own auth storage key `po-auth-platform` (`src/api/supabase.js`), independent
  of tenant admin/pilot sessions.

**How cross-tenant access is done (security)**
- Data: SECURITY DEFINER RPCs (`platform_*`, migration 0036) that each gate on
  `auth_is_platform_admin()` as their first statement (definer fns run as `postgres`,
  bypassing RLS). Same pattern as `org_email_settings`. A missing gate = data exposure,
  so review each fn's first line if editing.
- Account creation (needs the Auth Admin API, can't be SQL): gateway endpoints
  `POST /platform/create-org` and `POST /platform/register-pilot` — gated on
  `platform_admins` membership, using the service-role key. They create an email-confirmed
  account with no password and email a **recovery ("set password") link** (and also return
  it so the operator can copy it if email isn't configured). Provisioning emails use the
  **global** gateway transport (`SMTP_*`/`RESEND_API_KEY`).
- Other gateway `/platform/*` endpoints: `create-demo-pilot`, `delete-member`,
  `reset-password`. All are reached via Caddy's `handle /platform/*` route — if you add a
  new top-level gateway path, add a matching `handle` in **both** Caddyfiles and the Vite
  dev proxy (`vite.config.js`), then restart Caddy.

**License model (0035):** `organizations.license_status` (active/suspended/expired),
`license_expires_at` (date, null = none), `seat_limit` (int, null = ∞). Seat cap is
enforced when registering a member. **Login enforcement:** suspended or expired orgs are
blocked at every entry gate — `admin-login.js`, `admin-main.jsx` (admin) and `main.jsx`
(pilot; `login.js` redirects into it) — with a "contact your provider" message. (Gate-level
for v1; deeper RLS-level enforcement is a future hardening step.)

**Bootstrap the first super-admin (run once):**
```sql
-- 1. Create the dedicated Geoinfotech account (Supabase dashboard → Auth → Add user,
--    or one-off generateLink). It should have NO tenant org_id.
-- 2. Mark it a platform admin:
insert into platform_admins (profile_id)
values ('<that-users-profile-uuid>')
on conflict do nothing;
```
Then sign in at `/platform-login.html`.

---

## 7.6 Per-device (controller/PC) licensing (0038 + 0039)

Ties a Pilot Ops activation to **one controller/PC** so the app can't just be copied onto
another laptop/controller and used. Two surfaces, one shared set of keys: the **web app**
(browser deterrent) and the **GGIS UAV Companion APK** (real hardware lock). Layered on top
of the per-org license (§7.5); independent of it (`seat_limit` caps member accounts,
`max_activations` caps devices). `device_token` is a **text** column (0039) so it holds both
the web UUID and the Android hardware ID.

**Model**
- `license_keys` — a key issued to an org (`PLOPS-XXXX-XXXX-XXXX`), with `max_activations`
  (set **1** for one-key-one-device, or **N** for a shared fleet key) and `status`
  (active/revoked).
- `device_activations` — one row per bound controller: `device_token` (a UUID the client
  stores in `localStorage["po:device"]`), `fingerprint`, `device_label`, `last_seen_at`,
  `status` (active/released).

**Client** (`src/api/device.js`): `deviceToken()` (persistent UUID), `deviceFingerprint()`
(SHA-256 of browser/hardware signals), `deviceLabelGuess()`.

**Enforcement** — in `src/main.jsx` `start()`, right after the org-license gate: calls
`device_status(token)`; if not activated it renders the **"Activate this controller"**
screen (license-key input) → `activate_device(key, token, fingerprint, label)`. Kept in
`main.jsx` only (the single chokepoint). Platform admins never hit it; org admins do.

**Provisioning** — platform console → org **Manage → Devices** tab: create keys (label +
controller count → key revealed via `RevealModal`), see bound devices with **Release**
(frees a slot for a replacement controller) and **Revoke key**. All via the `platform_*`
RPCs (gated on `auth_is_platform_admin()`); member activation via `auth_org()`-scoped RPCs.

**Web strength & limits:** the web surface is a **browser deterrent, not a hardware lock**.
The token lives in `localStorage`; clearing site data or using a different browser looks
like a new device. A fingerprint-match rebind (in `activate_device`) covers a cache-clear
on the *same* browser without burning a slot; a genuinely different browser needs a fresh
slot or an admin **Release**.

**Android companion — hardware lock (0039):** the GGIS UAV Companion binds to
`Settings.Secure.ANDROID_ID` (`android/.../data/Device.kt` → `token()`), a genuine
per-device ID that survives reinstall (same signing key) and changes only on factory reset.
Side-load the APK onto another controller → different ID → not activated → **blocked before
it can pair/cast**. Gate: `LoginActivity` calls `Supabase.deviceStatus()` right after
sign-in; if not activated it routes to `ActivateActivity` (license-key entry →
`activate_device`) instead of `PairActivity`. A successful check/activation is cached in
`SharedPreferences` (`Device.setActivated`), so a **network error** at the gate falls back
to the last-known state (a bound controller isn't stranded in the field); a definitive
server "not activated" always overrides the cache. Requires rebuilding + re-signing the APK
(`versionCode 2` / `versionName 1.1`).

**Slot counting caveat:** the web app (localStorage UUID) and the companion (ANDROID_ID)
present **different tokens**, so one physical Android controller running *both* the browser
app and the companion consumes **two** activation slots on the same key. Size
`max_activations` to the number of app installs to license, or issue separate keys. (The
browser genuinely cannot read ANDROID_ID, so the two can't be unified.)

**Rollout (grandfathering):** `device_status` returns `activated:true` for any org that has
**no active keys**, so existing orgs/installs are unrestricted until the super admin issues
that org its first key. Enforcement (web **and** companion) turns on the moment a key exists.

---

## 7.7 Live drone tracking & telemetry (DJI FlightHub 2) + basemaps (0042)

**Two positions per flight**
- **Controller** — GGIS UAV Companion GPS → `flights.cur_lat/cur_lng` (unchanged).
- **Drone** — DJI FlightHub 2 device state → `flights.drone_lat/drone_lng`, plus a
  normalized `flights.telemetry` (jsonb) and `telemetry_at` (migration **0042**).

Maps (Flight Hub, Live stream) show the drone (dot + heading wedge) and the controller
(hollow square) joined by a dashed line. Telemetry older than 15 s is **stale**: the drone
stays at its last fix, dimmed, and the tiles show "—" with the reason.

**How data flows (the DJI token never reaches a browser)**
1. `stream-gateway` polls every `DJI_POLL_MS` (3 s) — **only** flights with `status = live`
   whose `aircraft.serial` is set.
2. It maps serial → FlightHub drone **SN** across all projects in the DJI org (or only
   `DJI_FLIGHTHUB_PROJECT_UUID`, comma-separated, if set), cached ≤ 1 min.
3. `GET /openapi/v0.1/device/{sn}/state` (headers `X-User-Token`, `X-Project-Uuid`,
   `X-Request-Id`, `X-Language`). `device_state` is `null` while the drone is offline.
4. The gateway writes the snapshot to the flight row; browsers get it over the existing
   `flights` realtime channel (`src/api/live-flights.js` → `useLiveFlights`,
   `liveTelemetry`, `flightMapItems`).

Normalized fields (`normalizeDjiState`, matched by DJI Cloud API key names, nested-safe):
`lat lng alt` (elevation above take-off) `height speed vspeed heading battery`
`flightTimeLeft homeDistance wind gps rtk mode signal`; the raw state is kept under
`telemetry.raw` when ≤ 8 KB. (0,0) = no fix → position not written.

**Linking an aircraft:** Admin → Aircraft registry → **Serial number = the DJI aircraft
SN** (auto upper-cased). FlightHub "UAVIS" project drones as of 2026-12-11:
Matrice 400 `1581F8DBW256R00A2QEJ`, Matrice 4T `1581F7K3C24CQ00A2JNT`,
Matrice 400-1 `1581F8DBW25A700A30TH`.

**Config**
- Gateway env (EC2 `deploy/stream-server/.env`, **server-side only**):
  `DJI_FLIGHTHUB_API_URL=https://es-flight-api-us.djigate.com` (the international
  FlightHub 2 OpenAPI host — `api.flighthub.dji.com` does not resolve),
  `DJI_FLIGHTHUB_API_TOKEN` (org-level OpenAPI token from FlightHub 2 → Organization
  settings), `DJI_FLIGHTHUB_PROJECT_UUID` (blank = all projects). Blank token = poller off.
  Startup log shows `dji telemetry: polling …`; the first state per drone logs
  `dji device_state keys` — use it to refine field mapping.
- **Unverified against a live drone** (all were offline when built): confirm the field
  names on the first real flight.
- **Single DJI org for the whole platform** — any tenant whose aircraft serial matches a
  drone in that org gets its telemetry. If other customers bring their own FlightHub,
  move the token to per-org settings (like `org_email_settings`).

**Basemaps:** CARTO now requires an API key — keyless requests return an "API KEY
REQUIRED" tile. `VITE_CARTO_API_KEY` (Vercel env, saved as **Config/public** — it's a
browser-side tile key; restrict it by referrer in the CARTO dashboard) powers the
Light / Dark / **Voyager** (default) presets via `basemaps.cartocdn.com/rastertiles/…`.
Without the key those presets fall back to Esri canvas / OSM tiles. `build-dist.sh`
bakes it from the local `.env`.

---

## 7.8 Logbook & compliance — Phase 1 (0043)

Inspired by DroneLogbook. Everything here runs off data Pilot Ops already collects.

**Flight track.** Each time the gateway writes a FlightHub 2 fix onto a live flight
(`telemetry_at` changes), trigger `trg_flight_track` appends a row to `flight_track`
(lat/lng/alt/speed/heading/battery/home). Fixes at (0,0) are skipped. No FlightHub
match (aircraft serial ≠ drone SN) → no track; the flight still logs normally.
UI: logbook **Distance** column / entry detail → **View track & replay**
(`src/views/flight-track.jsx`: map replay 1–32×, altitude profile, GPX export); also
"Recent flights" in the Fleet aircraft detail.

**Completion rollup** (`trg_flight_rollup`, BEFORE UPDATE when status → `completed`):
- `flights.distance_m / max_alt_m / max_home_m / track_points` from the track (GPS jumps
  > 40 m/s are dropped from the distance).
- `aircraft.flight_hours += duration`, `aircraft.flight_count += 1`.
- `batteries.cycles += 1` for each id in `flights.battery_ids` — chosen on **Start
  mission** (defaults to the two highest-charge usable packs paired with the UAV).
  Emergency launches don't pick batteries, so they don't add cycles.
- Raises `maintenance_due` / `battery_cycles` (≥ 90% of rating) alerts.
- Backfill on apply: `flight_count` from completed history; `flight_hours` only where it
  was 0 (manually entered totals are never doubled).

**Maintenance** (`src/views/maintenance.jsx`, Fleet → Maintenance tab, aircraft detail,
Admin → Aircraft registry → Maintenance). One-off (due date) or recurring every N hours /
N flights / N days (whichever first), counted from a "last done" baseline. States: OK →
due soon (10% of interval, min 2 h / 1 flight / 7 d, capped at 25%) → overdue. JS
`maintEval` (store.jsx) mirrors SQL `maint_eval` — change both together. **Mark done**
→ `complete_maintenance()` logs to `maintenance_log` and resets the baseline (recurring)
or closes the task (one-off). Write access: admins + `fleet.manage` (Maintenance Tech).

**Pilot documents** (`currencies` + `title/doc_number/issued_on/file_path/file_name/notes`).
Logbook → *Documents & currency*. Pilots manage their own (`currencies_own` policy);
admins anyone's. Scans live in the `media` bucket under `<pilot>/docs/`.

**Alerts.** All alerts are `notifications` rows with a `dedupe_key`, so each fires once per
task-state / doc-bucket / battery-state. The gateway calls `run_compliance_alerts()`
(service_role only) on start + hourly: documents at 30 d, 7 d, expired; maintenance by
date/hours/flights. Bell labels: `complianceNotif()` in `src/api/notif-read.js`.

**Phase 2:** shipped — see §7.9. **Phase 3:** built — see §7.10. **Phase 4:** built — see §7.11. **Decision 2026-12-23:** Phase 3 ships **without** an admin approval step or supervisor
sign-off for now.

---

## 7.9 Flight-log import — Phase 2 (0044)

Flights flown outside Pilot Ops (another controller, older missions) get the same
track / replay / stats as live FlightHub flights.

**Parsing is in the browser** — `src/api/flightlog.js` (pure JS, also runs in Node),
run in a Web Worker (`flightlog-worker.js`, wrapper `flightlog-client.js`). Formats:

| Format | Source of position / time | Notes |
|---|---|---|
| ArduPilot `.bin` / text `.log` | `GPS` (instance 0, status ≥ 3); UTC from `GWk/GMS` | battery `BAT.RemPct`, firmware from `MSG` |
| PX4 `.ulg` | `vehicle_gps_position` → `sensor_gps` → `vehicle_global_position`; UTC from `time_utc_usec` | battery `battery_status.remaining`, firmware from `ver_sw_release` |
| MAVLink `.tlog` | `GLOBAL_POSITION_INT` (fallback `GPS_RAW_INT`) of the system with most fixes; tlog record time | battery `SYS_STATUS` |
| DJI CSV (Airdata, PhantomHelp/FlightReader, Litchi…) | lat/lon/height columns by header alias; feet/mph/km/h converted | UTC `datetime(utc)` or local `CUSTOM.date`+`updateTime` |
| GPX | `<trkpt>` + `<time>` | |
| DJI `.txt` (native) | — | encrypted since app v13 → message asks for a CSV export |

Tracks are thinned to ≤ 1 pt/s and ≤ 5,000 points; alt is made relative to take-off.
Parsers were checked against pymavlink / pyulog on real sample logs (positions and
start times match).

**UI.** Logbook → *Log flight*: drop a log → preview map + stats, date / start time /
duration / night auto-filled; the raw file is still attached. Option *Add this flight to
<aircraft>'s hours* → `count_entry_on_aircraft()` (once per entry; never for auto-logged
mission entries, which roll up on completion). Entry detail: *Import track from attached
log* (older entries), *Attach & import a flight log*, *Add to <aircraft> hours*.
Replay uses the same `FlightTrackModal` (`entryId` instead of `flightId`).

**DB.** `import_entry_track(entry, points, source, meta, started_at)` — owner or org admin;
replaces any previous track; clock-less logs are anchored on the entry's start time;
stats via shared `track_stats()`.

## 7.10 Mission planning — Phase 3 (0045)

New page **Operations → Mission planner** (`src/views/mission-planner.jsx`; logic in `src/api/planning.js`).

- **Calendar** (month view): planned missions coloured by risk level; optional maintenance due dates
  and document expiries. Click a day to plan there. **Upcoming** list. **No-fly zones** tab.
- **Plan a mission**: title, purpose, area, date/time, duration, altitude, pilot, aircraft, crew,
  station / site (click map) + operating radius, night / BVLOS. Live checks for the window:
  - **Forecast** — Open-Meteo (free, no key, 16 days): wind 10 m / 80 m + gusts, rain %, temp,
    visibility, sunrise/sunset (auto-ticks *Night* when the window leaves daylight).
  - **Kp** — NOAA SWPC planetary K-index (observed + 3-day forecast).
  - **No-fly zones** — overlap / within 1 km, respecting the zone's altitude band and active window.
  - **Clashes** — same pilot, crew or aircraft in an overlapping planned window.
  - **Risk score** = auto factors (wind ≥ 8 / 12 m/s, storm, rain, visibility, dark-but-not-night,
    Kp ≥ 4/5/7, night, BVLOS, > 120 m, zones, expired pilot document, aircraft maintenance) +
    7 site-hazard questions. Low ≤ 4 · Medium 5–9 · High ≥ 10. **Informational only** — no approval,
    no sign-off, never blocks launch (decision 2026-12-23).
- **Plan detail**: live re-forecast while upcoming ("Save updated assessment" when the score moves),
  stored snapshot after. **Start mission** (assigned pilot only) prefills the Start-mission draft
  (localStorage `po:mission-draft:<uid>` + `po:mission-plan:<uid>`); on launch the composer calls
  `link_plan_flight()` → plan becomes *Flown* and links to the flight.
- **Zones** (admins): circle or polygon drawn on the map, type prohibited / restricted / caution,
  optional floor/ceiling and active window. Drawn on the Flight Hub maps too.
- **Pre-flight checklist** (embedded in Start mission): weather items now show the **live forecast
  for the selected station** + nearby zones and Kp; the template's invented sample readings
  ("LAANC approved", "8 kt SE"…) are no longer shown.
  **Every item now starts unanswered** — the pilot marks each one Pass / Fail / N/A (the old
  default pre-passed all "auto" items). Launch still needs every critical item passed + sign-off.
- **Reminder**: the hourly sweep posts a `mission_upcoming` bell notice 24 h before each planned
  mission (once per plan / time).
- Permissions (RLS): any member can plan; the planner, the assigned pilot or an admin can edit,
  cancel or delete. Zones: everyone reads, admins write.

## 7.11 Printable logbooks — Phase 4 (no migration)

Client-side only: `src/api/logbook-pdf.js` builds standalone A4-landscape HTML and prints it from
a hidden iframe (the browser's **Save as PDF**) — same approach as the post-flight summary; no
PDF library, real searchable text. Dialogs in `src/views/logbook-print.jsx`.

- **Pilot logbook** — Logbook → *Print logbook* (any pilot with entries; period: all / this year /
  last 12 months / custom). Summary page: particulars (licence no. from the pilot's licence
  document, else profile), period totals (total, PIC, day, night, VLOS, BVLOS, landings, distance,
  last 90 days), time by aircraft type, documents with status. Flight record: chronological rows
  (date, 24 h take-off, type, ID, role, area, time columns, landings, distance, max alt, remarks)
  with **this page / brought forward / total to date** on every page (22 rows/page), and the
  pilot's own certification + signature line at the end (no supervisor sign-off).
- **Aircraft logbook** — Fleet → aircraft → *Aircraft logbook (PDF)*. Particulars, totals, open
  maintenance (rule, remaining, status), batteries, maintenance history, and every flight on the
  airframe — Pilot Ops missions (from `flights`) + logbook entries counted on it (0044) — with a
  running **airframe total** that ends at the aircraft's recorded hours (column hidden if the
  history doesn't reconcile, e.g. hours entered by hand above the logged flights).
- Store: logbook entries now carry `aircraftCode` / `aircraftModel` (live flights only stored the
  model on the entry).
- Not an official NCAA form — a clean logbook layout with the fields a regulator asks for.

---

## 8. Operating the system

**Push a frontend change**
```bash
git push origin main          # → vercel.app rebuilds automatically
bash scripts/build-dist.sh    # → pilotops-dist-<date>.zip for pilothub
# hand the zip + DEPLOY-STATIC.md to the web team
```

**Deploy a gateway / stream-server change**
```bash
ssh -i ssh-keypair.pem ubuntu@pilotops-stream.duckdns.org
cd ~/pilotops && git pull --ff-only
cd deploy/stream-server && sudo docker compose up -d --build stream-gateway
sudo docker compose logs --tail=50 stream-gateway
sudo docker compose restart caddy   # only if a Caddyfile changed
```
> SSH port 22 is IP-restricted; your IP rotates, so you may need to re-whitelist it in
> the EC2 security group each session. See the `stream-server-ops` memory note.
> Use `ssh -4`: the hostname also resolves to a NAT64 IPv6 address that fails with
> "Network is unreachable" on some networks.
> On Windows, OpenSSH refuses `ssh-keypair.pem` if its ACL is too open — use a copy
> restricted to your user only (`icacls <copy> /inheritance:r /grant:r "<you>:F"`).

**Apply a DB migration** — run the SQL in the Supabase dashboard SQL editor against ref
`zfpuulhgcubndcywfjxy`, or via the Supabase CLI.

**Build/sign the Android app** — see `android/README.md`. Release keystore location,
alias, and build command are in the `android-release-signing` memory note.

---

## 9. Secrets & security (where they live — never in git)

The repo is **public**. The following must never be committed and are gitignored
(`*.pem`, `*.key`, `*.jks`, `*.keystore`, `*.apk`):

- `ssh-keypair.pem` — EC2 SSH key.
- Android release keystore `android/app/ggis-release.jks` (alias `ggis`).
- `SUPABASE_SERVICE_ROLE_KEY` / `sb_secret_…` — server-side only, on the EC2 `.env`.
- `SEND_EMAIL_HOOK_SECRET` (`v1,whsec_…`) — on the EC2 `.env`; matches the secret
  generated in Supabase's Send Email Hook config.
- `DJI_FLIGHTHUB_API_TOKEN` — org-level FlightHub 2 OpenAPI token; on the EC2 `.env` only
  (never `VITE_`, never in Vercel). Long-lived — rotate in FlightHub 2 if exposed.
- `VITE_CARTO_API_KEY` is the exception that **is** public by design (tile key, in the
  bundle); protect it with a referrer restriction in CARTO, not by hiding it.
- Per-org SMTP/Resend secrets — stored in `org_email_settings` (write-only RPCs).

**Rules:** service_role / `sb_secret_` keys must **never** be a `VITE_` frontend variable
(only publishable/anon may be baked into the bundle — `build-dist.sh` enforces this).
Git commits end with `Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>`.

---

## 10. Open items / next steps

| Item | Status |
|---|---|
| Full onboarding flow (confirmation email, invited-member confirm + launch code, robust invite acceptance, KYC gate) | **Shipped & verified end-to-end on vercel.** Migration 0031 applied; Auth Redirect URLs configured for both domains. |
| Role-scoped admin access (Maintenance Tech → Aircraft registry; Safety Officer → Emergency reviews / Incidents / Audit) — see §7 | **Shipped.** Requires **migration 0032** applied to the live DB (aircraft-write policy). |
| Hand fresh `dist` to web team for pilothub | **`pilotops-dist-20261223-planner.zip` ready** (built 2026-12-23 from `c368885` + the pre-flight checklist change: Logbook Phases 1–3 — track replay, maintenance, documents, flight-log import, mission planner / risk / weather / no-fly zones — and checklist items that start unanswered). Give with `DEPLOY-STATIC.md`. Backend (0043–0045 + gateway) is already live, so no separate DB step. ⚠ Superseded zips: `-logimport` (no Phase 3); the plain `pilotops-dist-20261223.zip` (Phase 1 only) was overwritten by this build and no longer exists. `build-dist.sh` names by date, so same-day rebuilds are renamed by hand. |
| Live drone tracking & telemetry (DJI FlightHub 2) + CARTO basemaps — see §7.7 | **Shipped 2026-12-11.** Migration **0042** applied; gateway redeployed with DJI env; `VITE_CARTO_API_KEY` set in Vercel (Config) — maps verified working. **To do:** enter DJI SNs in the Aircraft registry; verify telemetry field mapping on the first live flight (check `dji device_state keys` in the gateway log); restrict the CARTO key by referrer. |
| Logbook & compliance Phase 1 (0043) — see §7.8 | **Deployed 2026-12-23.** Migration **0043** applied to the live DB; `stream-gateway` redeployed (`84efe9f`, hourly `run_compliance_alerts` confirmed running); frontend live on vercel; pilothub pending the `20261223` dist handoff. **To verify on the first live FlightHub flight:** aircraft serial = drone SN, `flight_track` fills, the completed flight shows distance + track, selected batteries gain a cycle. |
| Printable logbooks Phase 4 — see §7.11 | **Built 2026-12-23, not yet deployed.** Frontend only (no migration, no gateway). To ship: push, then re-hand pilothub a fresh dist. |
| Mission planning Phase 3 (0045) — see §7.10 | **Deployed 2026-12-23.** Migration **0045** applied to the live DB; frontend pushed (vercel). No gateway rebuild needed (its hourly `run_compliance_alerts` call picks up the new reminder). Pilothub: `20261223-planner` dist ready (row above). Browser needs outbound access to `api.open-meteo.com` and `services.swpc.noaa.gov`. |
| Flight-log import Phase 2 (0044) — see §7.9 | **Deployed 2026-12-23.** Migration **0044** applied to the live DB; frontend pushed (vercel). No gateway change. Pilothub: `20261223-logimport` dist ready (row above). **To do:** try a real Airdata / PhantomHelp CSV and an ArduPilot text `.log` (tested only with synthetic CSVs / no text-log sample). |
| `*.vercel.app` unreachable on some networks | Seen 2026-12-11 on a `105.117.x` network (Vercel edge IPs time out; site fine elsewhere). A custom domain (e.g. `ops.ggis.africa`) on Vercel would avoid it. |
| Member ops & tenant hardening (2026-12-11) — see §4 | **Shipped.** Migrations **0040 + 0041** applied to live DB; gateway + Caddy redeployed on the stream server; frontend pushed (`92a4ca3`). |
| **Rotate the Supabase `service_role` key** | **Overdue** — it was pasted in chat during a stream-server setup. Rotate in the dashboard, update the EC2 `.env`, restart `stream-gateway`. |
| Last active from the Android companion | Unverified — the heartbeat runs in the web app; if the companion has its own sign-in path (not the web app), its usage won't update `last_active`. |
| **SPF/DKIM/DMARC for `pilothub.ggis.africa`** | **Blocking for real onboarding** — invited members must click the confirm email, which currently lands in spam. cPanel → Email Deliverability. |
| Admin invite list is not realtime | Minor — the admin must refresh to see an accepted invite move to Active. Could add a realtime subscription if desired. |
| Move production to a **company Supabase account** | Decided yes; guide written (`TRANSFER-GUIDE.md`). Not yet executed. |
| Supabase Branching | Deferred until on the Pro plan. |
| Recording storage backend | Undecided — see `video-storage-pending` memory note (<45MB → gallery, >45MB purged after 7 days). |

---

## 11. File reference (where to look)

- **Frontend entry / gate:** `src/main.jsx` (KYC gate + invite finalizer on app entry),
  `src/login.js` (invited-member registration, confirm screen, launch-code reveal,
  duplicate-email guard), `src/admin-signup.js`, `src/admin-login.js` (deferred org
  creation + role-scoped console gate).
- **Admin console:** `src/admin-main.jsx` (auth gate + scoped permission loading),
  `src/admin-app.jsx` (`ADMIN_PAGE_PERM`, nav filter, hash guard) — see §7.
- **Views:** `src/views/*.jsx` — e.g. `members-invites.jsx`, `live-video.jsx`,
  `admin-email-settings.jsx`, `admin-danger.jsx` (org deletion).
- **Gateway:** `services/stream-gateway/index.mjs` — auth, recordings, all
  outbound email (`/send-invite`, `/auth-email-hook`, `/send-summary`, `/send-test-email`),
  and the DJI FlightHub 2 telemetry poller (`pollDjiTelemetry`, `normalizeDjiState`).
- **Printable logbooks (Phase 4):** `src/api/logbook-pdf.js` (HTML builders + `printHtml`),
  `src/views/logbook-print.jsx` (`PrintPilotLogbookModal`, `PrintAircraftLogbookModal`).
- **Mission planning (0045):** `src/api/planning.js` (forecast, Kp, zone geometry, risk),
  `src/views/mission-planner.jsx` (calendar, plan / detail / zone modals); `shapes` prop on
  `MapCanvas` (`src/shared.jsx`); plan link in `src/views/notify-composer.jsx`.
- **Log import (0044):** `src/api/flightlog.js` (parsers), `src/api/flightlog-worker.js`,
  `src/api/flightlog-client.js`; `LogImportCard` / `EntryLogActions` in `src/views/logbook.jsx`.
- **Logbook & compliance (0043):** `src/views/flight-track.jsx` (track replay/GPX),
  `src/views/maintenance.jsx` (schedules, Mark done, history), `src/views/logbook.jsx`
  (documents card), `maintEval` in `src/store.jsx`, `complianceNotif` in `src/api/notif-read.js`.
- **Live map/telemetry:** `src/api/live-flights.js` (realtime merge, staleness, map pins),
  `src/shared.jsx` (`MapCanvas`, `BASEMAPS`), `src/views/live-stream.jsx`.
- **Infra:** `docker-compose.yml`, `deploy/stream-server/`, `docker/Caddyfile`,
  `docker/mediamtx.yml`.
- **DB:** `supabase/migrations/`, `cloud-bootstrap.sql`.
- **Android:** `android/` (`README.md` for build/sideload).
- **Docs:** `DEPLOY.md`, `DEPLOY-CLOUD.md`, `DEPLOY-STATIC.md`, `TRANSFER-GUIDE.md`.
- **Tooling:** `scripts/build-dist.sh`.
