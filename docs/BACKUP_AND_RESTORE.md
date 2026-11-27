# Backups and restoring

Your records are protected in four independent ways:

1. **Nothing can be deleted** through the app or API — not even by an
   administrator. Wrong records are *voided* or *corrected*, and every correction
   is stored in the audit trail with the original value, new value, who and why.
2. **Supabase daily backups** (Pro plan, 7 days kept). Supabase → Database → Backups.
   Point-in-time recovery can be added (paid add-on) if you want to restore to any minute.
3. **Nightly encrypted backup to GitHub** (`.github/workflows/backup.yml`), kept 90 days.
4. **Manual full export** — app → *Reports & export → Full export (Excel/JSON)*.
   Do this monthly and keep the file on your computer or OneDrive/Google Drive.

## Setting up the nightly GitHub backup

GitHub → this repository → **Settings → Secrets and variables → Actions → New repository secret**:

| Name | Value |
|---|---|
| `SUPABASE_DB_URL` | Supabase → **Connect** → *Session pooler* connection string (URI), with your database password filled in |
| `BACKUP_PASSPHRASE` | A long passphrase. **Save it in your password manager — without it a backup cannot be opened.** |

Then **Actions → Nightly database backup → Run workflow** once to test it. Each
run produces an artifact `kolenbrander-db-backup` containing
`kolenbrander-YYYY-MM-DD.dump.gpg`.

Meter photos are files in Supabase Storage. They are not inside the database
dump (the dump keeps the list of photo paths). Supabase Storage is durable
storage; for an extra copy, download the `farm-photos` bucket occasionally
(Supabase → Storage) or ask a developer to add a photo-sync step.

## Restoring

### A. Undo a mistake in a few records
Use the app: open the day in **Irrigation history → Open → Correct…** and enter
the correct value with a reason. The audit trail shows the original values.

### B. Restore the whole database from a Supabase backup
Supabase → **Database → Backups** → choose a day → **Restore**. This replaces the
current database with that day's copy (anything entered after it is lost, so
export first if needed).

### C. Restore from the encrypted GitHub backup (e.g. into a new project)
On a computer with PostgreSQL 17 client tools and GnuPG installed:

```bash
# 1. Download the artifact from GitHub Actions and unzip it, then decrypt:
gpg --decrypt kolenbrander-2026-11-27.dump.gpg > kolenbrander.dump

# 2. Create a NEW empty Supabase project (Step 1 of DEPLOYMENT.md, skip Step 2).

# 3. Restore everything into it:
pg_restore --no-owner --no-privileges --clean --if-exists \
  -d "postgresql://postgres.<ref>:<password>@<pooler-host>:5432/postgres" kolenbrander.dump
```

Then point the app at the new project (change `VITE_SUPABASE_URL` and
`VITE_SUPABASE_ANON_KEY` in Cloudflare Pages and redeploy) and redeploy the
Edge Functions. Logins (the `auth` schema) are included in the dump.

### D. Test your backups
Twice a year, restore the latest GitHub backup into a temporary free Supabase
project and check that the dashboard shows your history. Then delete the
temporary project.
