# FM360 — Farm Manager 360

**Complete Control. From Soil to Harvest.**

FM360 is one platform to manage the entire farming operation, from daily employee instructions to
production and profitability. **Farm Kolenbrander** (macadamias, Mbombela) is the first registered
farm. The platform is multi-farm, multi-owner and multi-crop from the start, with strict separation
of each customer's data.

| Module | Status |
|---|---|
| Irrigation management: meter readings, photos, litres per tree, targets, rainfall, instructions, problems, history, WhatsApp import | Phase 1 ✔ |
| Time & attendance: live-photo clock-in/out by the supervisor, absences, corrections, task allocation | Phase 1 ✔ |
| HR & payroll: employee register, leave, Generate Payroll → Approve → bank file → payslips, labour cost | Phase 1 ✔ |
| AI assistant: attendance, wages, overtime and labour-cost questions using verified records | Phase 1 ✔ |
| Water sources, dams, programmes, inventory, equipment, harvests, finance | Database prepared |

## Documents
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md): set-up step by step, and **costs**
- [`docs/LEVY_GUIDE.md`](docs/LEVY_GUIDE.md): simple guide for the supervisor (print it)
- [`docs/PAYROLL_AND_POPIA.md`](docs/PAYROLL_AND_POPIA.md): how pay is calculated, limitations, POPIA
- [`docs/BACKUP_AND_RESTORE.md`](docs/BACKUP_AND_RESTORE.md): backups and restoring

## Architecture
```
 Supervisor's phone (PWA, offline)         Management (phone / tablet / PC)
 IndexedDB outbox · live camera            dashboards · payroll · assistant
                │  HTTPS, syncs when signal returns   │
        ┌───────▼─────────────────────────────────────▼───────┐
        │ Supabase: PostgreSQL + row-level security per farm,  │
        │ Auth, private photo storage, Edge Functions          │
        │ (team invites, AI assistant relay, meter OCR,        │
        │  alert e-mails, POPIA photo purge)                   │
        └──────────────────────────────────────────────────────┘
```
- **Tenancy:** every row carries `farm_id`. Composite foreign keys `(farm_id, id)` make
  cross-farm references impossible. Users have a role per farm (owner, manager, supervisor, viewer),
  and confidential **pay access** is granted separately. Organisations and subscription plans are in
  place for future commercialisation.
- **History never changes:** irrigation targets, block sizes, pay rates and statutory rules
  (minimum wage, UIF, PAYE tables, BCEA rules) all have effective dates and are snapshotted onto records.
- **Nothing is deleted:** database triggers block deletes. Corrections need a reason, and for
  attendance also management approval. Every change is in the audit log.
- **Deterministic money:** payroll comes from `app/src/lib/payroll.ts` (unit-tested). The AI
  assistant calls tools that run this engine in the browser under the user's own permissions; it
  never does arithmetic.

| Folder | Contents |
|---|---|
| `app/src/lib/calc.ts` | irrigation calculations |
| `app/src/lib/payroll.ts`, `leave.ts`, `payrollData.ts` | payroll engine, BCEA leave, SA public holidays, labour cost allocation |
| `app/src/operator/` | supervisor screens: irrigation START/STOP, attendance, tasks, rain, problems |
| `app/src/admin/` | dashboards, irrigation history, people, attendance, leave, payroll, labour cost, assistant, settings |
| `app/src/offline/outbox.ts` | offline queue (records tagged with their farm, never duplicated) |
| `supabase/migrations/` | platform + irrigation · security, RPCs & alerts · HR, attendance & payroll |
| `supabase/seed.sql` | crops, SA statutory rules, public holidays, Farm Kolenbrander |
| `supabase/functions/` | `admin-users`, `assistant`, `read-meter`, `daily-alerts`, `purge-photos` |

## Running locally
```bash
cd app && npm install && npm run dev     # demo mode, no database needed → http://localhost:5173
# demo logins: owner@demo (management) / levy@demo (supervisor), password demo1234
cp .env.example .env.local               # add Supabase URL + anon key for the real database
```

## Tests
```bash
cd app && npm test                                   # 61 unit tests: irrigation, payroll, leave, WhatsApp parser, offline sync
PGHOST=... PGUSER=postgres ./supabase/tests/run.sh   # database: farm isolation, permissions, attendance, payroll workflow
cd app && npm run build && npx vite preview --port 4173 & node e2e/demo-flow.mjs   # 46 browser checks
```
The tests cover:
- **Irrigation:** the 19 Nov irrigation reference figures (89,000 L, 28.53 L/tree, 71.31 %); offline sync and lost-response re-sends.
- **Payroll:** your weekly wage example (R1,440 + R96 = R1,536); minimum wage and the 4-hour minimum; Sunday and public-holiday rates; UIF ceiling; PAYE from both tax years; deductions above 25 %.
- **Data protection:** farm-to-farm isolation; the supervisor can't see pay or edit attendance; duplicate clock-in prevention; approval locks and duplicate-payment prevention.
- **Live camera:** continuous clock-in tested in Chromium.
