# KOLENBRANDER FARM MANAGEMENT — Irrigation Management

Irrigation management app for **Farm Kolenbrander** (macadamias, Mbombela).
It replaces the daily WhatsApp reporting: Levy captures meter readings, photos,
block minutes, rainfall and problems on his phone (works offline), and
management watches a dashboard with litres per tree, targets, rainfall, alerts
and the full multi-year history.

- **Levy's guide:** [`docs/LEVY_GUIDE.md`](docs/LEVY_GUIDE.md)
- **Deployment + costs:** [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)
- **Backups & restore:** [`docs/BACKUP_AND_RESTORE.md`](docs/BACKUP_AND_RESTORE.md)

## Architecture

```
 Levy's phone (PWA, offline)          Management (iPhone / tablet / PC)
 ┌───────────────────────────┐        ┌───────────────────────────┐
 │ React app                 │        │ same app, admin screens   │
 │ IndexedDB outbox + photos │        └─────────────┬─────────────┘
 └─────────────┬─────────────┘                      │ HTTPS
               │ HTTPS (sync when signal returns)   │
        ┌──────▼────────────────────────────────────▼──────┐
        │ Supabase: PostgreSQL + row-level security,       │
        │ Auth (individual logins), Storage (private       │
        │ photos), Edge Functions (users, photo AI, email) │
        └──────────────────────────────────────────────────┘
```

| Folder | Contents |
|---|---|
| `app/` | Progressive Web App (React + TypeScript + Vite). Installable on Android/iPhone home screens, offline-capable. |
| `app/src/lib/calc.ts` | **All irrigation calculations** (single source of truth, unit-tested). |
| `app/src/lib/whatsapp.ts` | WhatsApp export parser + extraction of readings, minutes, blocks, rain, problems, instructions. |
| `app/src/offline/outbox.ts` | Offline queue: every capture is stored on the phone first, sent in order, never duplicated. |
| `app/src/operator/` | Levy's screens (START / STOP / summary / no irrigation / rain / problem / history). |
| `app/src/admin/` | Dashboard, history & corrections, instructions, rainfall, problems, reports, import, settings, users, audit. |
| `supabase/migrations/` | Database schema, security rules, server functions, alerts. |
| `supabase/seed.sql` | Farm configuration + the provisional historical readings (as *pending* import records). |
| `supabase/functions/` | `admin-users`, `read-meter` (Claude vision), `daily-alerts` (email). |
| `supabase/tests/` | Database behaviour tests (run on plain PostgreSQL). |
| `.github/workflows/` | CI (all tests + build) and the nightly encrypted backup. |

## Calculations

| Figure | Formula |
|---|---|
| Water m³ | closing − opening (per session; closing < opening is rejected) |
| Litres | m³ × 1,000 |
| Litres per tree | litres ÷ trees in the blocks actually completed (each block once per day) |
| Litres per hectare | litres ÷ hectares of completed blocks |
| Depth (mm) | litres ÷ (hectares × 10,000) |
| Daily target | trees irrigated × target L/tree applicable **on that date** |
| % of target | litres ÷ target × 100 |
| System operating time | measured START→STOP time minus interruptions; if unavailable, Σ block minutes ÷ blocks running simultaneously (12 × 30 min ÷ 2 = 3 h, **not** 30 min) |
| Flow (L/h) | litres ÷ operating hours |
| Water per block | **estimate only** (single main meter): litres × (trees × minutes) share — always labelled as estimated |

Multiple sessions on a day are separate meter intervals and are added together,
so nothing is double counted; any gap between one session's closing and the
next opening is reported as *unaccounted water* and never allocated to a date.
Targets and block sizes are **effective-dated** and also snapshotted onto each
record, so changing today's target or tree count never changes historical
performance. Days without a report appear as **missing**, never as zero.

Reference test (19 Nov 2026, 20,730 → 20,819 m³, 12 blocks, 3,120 trees, 30 min):
89 m³ · 89,000 L · 28.53 L/tree · 8,900 L/ha · 0.89 mm · target 124,800 L · 71.31 % — verified in the
unit tests, the database tests and the browser test.

## Security & data integrity

- Individual logins; roles **admin**, **operator** (Levy), **viewer**.
- Row-level security on every table, enforced by PostgreSQL — not just hidden buttons.
- Operators can only *add* records and complete their own in-progress session;
  they cannot edit completed records, change settings or delete anything.
- **No deletes at all** (database triggers): records are voided/corrected instead.
- Every correction requires a reason; the audit log stores original value,
  corrected value, who and when, and is append-only.
- New sign-ups are inactive until management activates them; the role is never
  taken from user input. The service-role key is only used inside Edge Functions.
- Photos are in a private storage bucket, served via short-lived signed links.

## Running locally

```bash
cd app
npm install
npm run dev            # demo mode (no Supabase needed) → http://localhost:5173
                       # demo logins: owner@demo / levy@demo, password demo1234
cp .env.example .env.local   # add your Supabase URL + anon key to use the real database
```

## Tests

```bash
cd app && npm test                                  # 36 unit tests: calculations, parser, offline sync
PGHOST=... PGUSER=postgres ./supabase/tests/run.sh  # database: schema, permissions, imports, history
cd app && npm run build && npx vite preview --port 4173 &
node e2e/demo-flow.mjs                              # 31 browser checks of the full Levy → dashboard flow
```

Covered: the 19 Nov reference example, offline capture and re-sync, lost-response
re-sends (no duplicates), closing < opening, opening below previous closing,
multiple daily sessions, historical target and block-size changes, missing days,
meter replacement, duplicate/conflicting/undated imports, corrections with audit,
and operator/inactive-user permission limits.

## Future modules (database prepared)

Water sources (river, borehole, dam transfers, pump hours, dam levels,
abstraction limits), harvests per block, A4 vs 816 production, nut quality,
fertiliser and foliar sprays, soil moisture and electricity costs. Supply meters
can already be recorded under *Water sources* and are kept separate from water
applied to the trees.
