# Deployment guide — Kolenbrander Farm Management

This takes about 45–60 minutes the first time. You need a computer with a web
browser. Everything is created in **your own** accounts, so you own the code,
the database, the photos and the hosting.

| What | Service | Why |
|---|---|---|
| Source code | GitHub (this repository) | You already have it. |
| Database, logins, photo storage | **Supabase** (PostgreSQL) | Central permanent database with server-side security. |
| Website / phone app | **Cloudflare Pages** (or Netlify) | Free hosting for the app files; commercial use allowed. |
| Alert emails (optional) | Resend | Free tier is enough. |
| Meter-photo reading (optional) | Anthropic API | About 1–2 US cents per photo. |

---

## Step 1 — Create the Supabase project

1. Go to <https://supabase.com>, sign up, and create an **organisation** in your name.
2. **New project** → name `kolenbrander-farm` → choose a strong database password
   (save it in a password manager) → region **South Africa (Cape Town)** if offered,
   otherwise **Europe (Frankfurt/London)**.
3. Upgrade the organisation to the **Pro plan** (see costs below). The free plan
   pauses after a week without use and has no backups — not suitable for permanent records.

## Step 2 — Create the database

Option A (no software to install):

1. In Supabase open **SQL Editor → New query**.
2. Copy and run, **in this order**, the full contents of:
   1. `supabase/migrations/20261127000001_core_schema.sql`
   2. `supabase/migrations/20261127000002_security_rpc_alerts.sql`
   3. `supabase/migrations/20261127000003_notifications.sql`
   4. `supabase/seed.sql` (farm details, 12 blocks, 40 L/tree target, the main meter,
      and the provisional historical readings as *pending* import records)

Option B (Supabase CLI): `supabase link --project-ref <ref>` then `supabase db push`
and run `supabase/seed.sql` in the SQL editor.

> **Important:** the 12 blocks are seeded with placeholder sizes that add up to
> your totals (10 ha, 3,120 trees, A4 7 ha / 816 3 ha). Enter the real per-block
> trees and hectares in **Farm settings → Blocks** before relying on per-block figures.

## Step 3 — Turn off public sign-up and create your login

1. Supabase → **Authentication → Sign In / Providers → Email**: keep Email enabled,
   turn **off** "Allow new users to sign up". (Users are created by you in the app.)
2. **Authentication → Users → Add user → Create new user**: your email + a strong
   password, tick *Auto confirm*.
3. Make yourself administrator — SQL Editor:
   ```sql
   update profiles set role = 'admin', active = true, full_name = 'Your Name'
   where id = (select id from auth.users where email = 'you@example.com');
   ```

## Step 4 — Deploy the server functions

Install the Supabase CLI (<https://supabase.com/docs/guides/cli>), then from the repository folder:

```bash
supabase login
supabase link --project-ref <your-project-ref>
supabase functions deploy admin-users      # lets you create Levy's login from the app
supabase functions deploy read-meter       # optional: AI meter-photo reading for imports
supabase functions deploy daily-alerts     # optional: alert emails
```

Optional secrets (Supabase → **Edge Functions → Secrets**, or `supabase secrets set NAME=value`):

| Secret | Needed for |
|---|---|
| `ANTHROPIC_API_KEY` | Meter-photo reading (from <https://console.anthropic.com>) |
| `RESEND_API_KEY`, `ALERT_FROM_EMAIL` | Alert emails (verify your sending domain in Resend) |
| `CRON_SECRET` | Any long random text; protects the alert job |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided automatically to
functions — the service-role key is **never** put in the app.

**Schedule the alert email job** (SQL Editor; enable the `pg_cron` and `pg_net`
extensions first under Database → Extensions):

```sql
select cron.schedule('irrigation-alerts', '5 * * * *', $$
  select net.http_post(
    url := 'https://<your-project-ref>.supabase.co/functions/v1/daily-alerts',
    headers := '{"x-cron-secret": "<your CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb)
$$);
```

Turn emails on and choose recipients, minimum level and quiet hours in the app
under **Farm settings → Alerts & notifications**. In-app alerts on the dashboard
work without any of this.

## Step 5 — Host the app (Cloudflare Pages)

1. <https://dash.cloudflare.com> → sign up → **Workers & Pages → Create → Pages →
   Connect to Git** → choose this repository.
2. Build settings:
   - Root directory: `app`
   - Build command: `npm ci && npm run build`
   - Output directory: `dist`
3. Environment variables (Supabase → Project Settings → **API**):
   - `VITE_SUPABASE_URL` = Project URL
   - `VITE_SUPABASE_ANON_KEY` = `anon` `public` key
   (The anon key is designed to be public; all protection is enforced in the database.)
4. Deploy. You get an address like `https://kolenbrander.pages.dev`.
   Optionally connect your own domain (e.g. `irrigation.yourfarm.co.za`).
5. Supabase → Authentication → **URL Configuration** → set *Site URL* to your app address.

Without the two `VITE_` variables the app runs in **demo mode** (clearly labelled,
data only in that browser) — useful for trying it out.

## Step 6 — Create Levy's login and install on his phone

1. Sign in to the app → **Users → Add user**: name *Levy*, an email (any address
   you control works, e.g. `levy@yourfarm.co.za`), a password, role **Operator**.
2. On Levy's phone, open the app address in **Chrome** (Android) or **Safari** (iPhone),
   sign in once **with signal**, then:
   - Android: menu ⋮ → **Add to Home screen / Install app**.
   - iPhone: Share □↑ → **Add to Home Screen**.
3. Open it from the home-screen icon once more while online so it saves itself for offline use.
4. Give Levy `docs/LEVY_GUIDE.md` (print it).

## Step 7 — Backups

See `docs/BACKUP_AND_RESTORE.md`. In short: Supabase Pro takes daily backups,
and the included GitHub workflow takes an additional encrypted nightly copy —
add the two repository secrets it needs.

## Step 8 — Import the WhatsApp history

**WhatsApp import** screen in the app: export the chat with Levy (*Export Chat →
Attach Media*), unzip, upload `_chat.txt` and the photos. Every extracted record
lands in a review list; nothing enters the permanent database until you approve it.
The 13 provisional readings from earlier discussions are already in the review list.
The 19 Nov 2026 reading will show as a duplicate if you have entered it already.

---

## Expected costs

Prices are US-dollar list prices as at late 2026 — check the providers' pricing
pages before signing up. Rand amounts assume roughly R18 per US$.

| Item | Monthly | Notes |
|---|---|---|
| Supabase Pro | US$25 (≈ R450) | 8 GB database, 100 GB photo storage, daily backups (7 days), no pausing. This farm will use well under 1 GB of database in 10+ years; ~250 KB per photo ≈ 0.5 GB/year at 6 photos/day. |
| Cloudflare Pages | Free | Unlimited visits; commercial use allowed. |
| GitHub | Free | Private repository + the nightly backup workflow (a few minutes/month). |
| Resend (alert emails) | Free | Up to 3,000 emails/month. |
| Anthropic API (photo reading) | ≈ US$0.01–0.02 per photo | Only when you press *Read with AI* during imports. Reading 2,000 historical photos ≈ US$20–40 once. |
| Own domain (optional) | ≈ R15–25 | ~R150–250 per year for a `.co.za`. |
| **Total** | **≈ R450–500 / month** | Mostly the Supabase Pro plan. |

The free Supabase plan (US$0) works technically for testing, but it pauses after
7 days without activity and has no backups, so don't keep your only copy of the
records there.

## Things only you can do

- Create the Supabase, Cloudflare (and optionally Resend / Anthropic) accounts and enter payment details.
- Run the SQL in Step 2 and the CLI commands in Step 4.
- Enter the real per-block tree counts and hectares.
- Create Levy's login and install the app on his phone.
- Add the backup secrets in GitHub (Settings → Secrets and variables → Actions).
