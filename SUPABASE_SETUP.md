# ToolNest OT and Leave Supabase setup

The existing Express login cannot run on the static Netlify site. It used `/api/*` routes that were not deployed, so browser login attempts could receive a network/DNS or 404-style failure.

The `/app` implementation now uses Supabase Auth and Supabase PostgreSQL directly. It requires real project configuration and does not fake successful authentication.

## 1. Create a Supabase project

Create a project at Supabase, then set these public Netlify environment variables:

- `SUPABASE_URL=https://<project-ref>.supabase.co`
- `SUPABASE_PUBLISHABLE_KEY=<your publishable browser key>`

Never place the service-role key in Netlify public variables or frontend files.

## 2. Apply the database migration

Install the Supabase CLI and run:

```sh
supabase login
supabase link --project-ref <project-ref>
supabase db push
```

The migration creates profiles, employment settings, overtime, leave, devices, preferences, notification logs, activity history, indexes and RLS policies.

Before accepting the migration, review it in `supabase/migrations/202612140001_initial_ot_leave.sql`.

## 3. Configure Supabase Auth

In Supabase Authentication URL configuration, add:

- `https://toolnest11.netlify.app/app/`
- `http://localhost:3000/app/` for local testing

Enable email/password authentication and the email confirmation option you choose for production. Configure SMTP in Supabase if email verification or password reset delivery must work.

## 4. Deploy Edge Functions

Set Edge secret values:

```sh
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
supabase secrets set RESEND_API_KEY=<resend-key>
supabase secrets set RESEND_FROM="ToolNest <verified@example.com>"
```

Deploy:

```sh
supabase functions deploy send-notification --no-verify-jwt=false
supabase functions deploy delete-account --no-verify-jwt=false
```

Optional Twilio variables are documented in `.env.example`. SMS is disabled until separately implemented and verified.

## 5. Redeploy Netlify

The Netlify build runs `node scripts/generate-supabase-config.js`, which writes public browser configuration to `app/supabase-config.json`.

Do not set a service-role key or Resend key as public Netlify variables.

## 6. Verification

After credentials are configured:

- create a new account and verify email delivery,
- confirm a second device displays the same cloud records,
- test OT and leave CRUD through Supabase,
- test cross-device realtime updates,
- test RLS with two authenticated users,
- test account deletion,
- test data export,
- test password and email workflows,
- verify notification logs and provider status.
