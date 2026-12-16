# ToolNest OT and Leave — Supabase setup

The OT and Leave application is the static `/app/` site. The root ToolNest AI homepage, its AdSense integration, and the legacy Express/SQLite application are separate and are not changed by the Supabase setup.

## Frontend configuration

This repository does **not** use Vite. Netlify runs `node scripts/generate-supabase-config.js`, which writes the ignored, generated `app/supabase-config.json` file during the build. The browser reads that file and creates its Supabase client from `url` and `publishableKey`.

Set these Netlify build environment variables (the names are case-sensitive):

- `SUPABASE_URL=https://<project-ref>.supabase.co`
- `SUPABASE_PUBLISHABLE_KEY=<Supabase publishable key>`

Do not rename them to `VITE_*`; no Vite build or `import.meta.env` is used. Do not put a service-role key, database password, Resend key, or other server secret in frontend code or public Netlify variables. Service-role credentials are only for trusted server/Edge Function environments.

The generated browser config is intentionally git-ignored. The build logs a warning if either value is missing/invalid. After changing Netlify variables, trigger a fresh deploy and verify the build generated a config with `configured: true` without publishing any server secret.

## Migration deployment — preserve existing data

The initial schema is [202612140001_initial_ot_leave.sql](./supabase/migrations/202612140001_initial_ot_leave.sql). The forward-only hardening migration [202612140002_harden_rls_realtime.sql](./supabase/migrations/202612140002_harden_rls_realtime.sql) adds restrictive owner guards to all eight user-owned tables, explicit authenticated grants, update timestamps, and Realtime publication membership. These migrations do not drop application tables or rows.

First install/use the Supabase CLI, authenticate, link the project, and inspect its migration history:

```sh
npx supabase login
npx supabase link --project-ref <project-ref>
npx supabase migration list
```

### New/empty Supabase database

Review the two migration files, then preview and apply:

```sh
npx supabase db push --dry-run
npx supabase db push
```

The initial migration creates profiles, employment settings, overtime entries, leave entries, device records, notification preferences, notification logs, and activity history; it also installs signup/update triggers and the initial RLS policies. The second migration hardens ownership checks and enables live synchronization for app-visible tables.

### Existing or previously modified database

Do not run `db push` until the remote migration history and schema are reconciled. The initial migration uses `CREATE TABLE IF NOT EXISTS`, which preserves rows, but assumes any pre-existing tables have the expected columns and it creates named policies/triggers. A table with a different shape or an already-created policy can make that migration fail.

Use the Supabase SQL Editor to inspect existing objects before deciding how to reconcile:

```sql
select
  table_name,
  column_name,
  data_type
from information_schema.columns
where table_schema = 'public'
  and table_name in (
    'profiles',
    'employment_settings',
    'overtime_entries',
    'leave_entries',
    'user_devices',
    'notification_preferences',
    'notification_logs',
    'activity_history'
  )
order by table_name, ordinal_position;

select schemaname, tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
  and tablename in (
    'profiles',
    'employment_settings',
    'overtime_entries',
    'leave_entries',
    'user_devices',
    'notification_preferences',
    'notification_logs',
    'activity_history'
  )
order by tablename, policyname;
```

If migration `202612140001` was already applied manually and the inspected schema is a complete match, record that fact with `npx supabase migration repair 202612140001 --status applied`, then preview and apply the pending migration. Do **not** mark it applied for a partial or mismatched schema. Stop and reconcile manually if existing columns or policies differ; do not drop tables to make the migration pass. `202612140002` is safe to re-run and does not rewrite user rows.

## Authentication and application URLs

In Supabase Authentication → URL Configuration:

- Set the production site URL to `https://toolnest11.netlify.app`.
- Add `https://toolnest11.netlify.app/app/` to allowed redirect URLs.
- For local testing, add the exact local `/app/` URL you use (for example `http://localhost:3000/app/`).
- Enable email/password sign-in and configure email confirmation according to your production policy. When confirmation is required, users must verify their address before password login; the app offers a resend link if the first message does not arrive.
- Configure a working email provider under Supabase Authentication → SMTP Settings for signup confirmations, password recovery, and email changes. Set a verified sender/domain and test delivery; the app's notification Edge Function/Resend settings do not send Supabase Auth emails. Check spam and provider logs if a confirmation message is missing. Only disable email confirmation if that matches your account-security policy.

The app implements signup, password login, logout, and recovery links. Password recovery uses Supabase Auth's non-enumerating reset flow: the same response is shown whether or not an eligible account exists, and no reset email is sent for an unknown account. Actual delivery requires working Auth SMTP. A recovery link opens an authenticated recovery session; enter the new password under Account → Change password.

## Edge Functions

The notification and account-deletion functions use a service-role key only in Supabase's Edge Function secret store. Never add it to the frontend, Git, or public Netlify settings. Configure the required secrets in the Supabase dashboard or with the CLI:

```sh
npx supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
npx supabase secrets set RESEND_API_KEY=<resend-key>
npx supabase secrets set RESEND_FROM="ToolNest <verified@example.com>"
npx supabase functions deploy send-notification
npx supabase functions deploy delete-account
```

Configure an email provider before expecting email notifications to be delivered. SMS remains disabled in the application.

## Validation

Run the local checks:

```sh
npm test
node --check app/app.js
```

The tests cover Netlify's build-time variable names and ensure the generated browser configuration never includes a service-role value. They do not substitute for testing against the live Supabase project.

After applying migrations and deploying, use two **disposable test accounts** to verify:

1. Signup creates a profile, employment settings, and notification preferences; confirm email if enabled.
2. Both accounts can log in, log out, and complete password recovery.
3. Each account can create and read its own OT/leave records, and those records remain after a fresh login.
4. Account B cannot read Account A's rows in any of the eight user-owned tables.
5. Account A's OT, leave, profile/settings, devices, and preferences changes appear in a second browser/device session.

For a transactional database-side check of all eight tables, copy [rls_smoke.sql](./supabase/tests/rls_smoke.sql), replace its owner UUID placeholders with the two disposable users' IDs, and execute the whole script in the Supabase SQL Editor as a database administrator. It checks cross-user reads, updates, deletes, an insert, and owner reads; the final `ROLLBACK` removes its seed rows. If execution stops with an error before reaching the rollback, run `ROLLBACK;` before retrying.

Use only test accounts and test records for verification. Confirm the auth, persistence, and second-session sync results in the browser and Supabase Table Editor; do not use or disclose service-role credentials for client tests.
