# Deployment guide

## Requirements
Node 20+ (tested on 22), PostgreSQL 14+ (tested on 16), persistent disk or S3-compatible bucket for documents, SMTP account, SMS/OTP gateway.

## Local / demo
```bash
cp .env.example .env            # set DATABASE_URL and a long random SESSION_SECRET
npm install
npm run db:migrate && npm run db:seed   # or: npm run db:reset (drops everything!)
npm run dev                      # http://localhost:3000 — OTP shows on the login screen in dev
```
Production-mode locally: `npm run build && npm start` (the OTP is then only printed to the server log when `OTP_PROVIDER=console`).

## Production checklist
1. **Database**: managed Postgres (AWS RDS / Azure Flexible Server / Supabase) with daily backups + point-in-time recovery. Run `npm run db:migrate` on each release. **Do not run the seed in production**; create the MD/IT users with SQL or a one-off script, then use Admin → Employees.
2. **Secrets**: `SESSION_SECRET` (≥32 random chars), `INBOUND_WEBHOOK_SECRET`, `WEBSITE_LEAD_SECRET`.
3. **OTP**: `OTP_PROVIDER=msg91` (`MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID` — DLT-approved template) or `twilio`.
4. **Email**: `SMTP_HOST/PORT/USER/PASS`, `MAIL_FROM`; `APP_URL` enables open-tracking pixels. Client stage updates are emailed through the same SMTP account.
4a. **WhatsApp client updates**: in Meta Business Manager create a WhatsApp Business account and phone number, then a **Utility** message template named `project_update` (language English) with the body
   `Dear {{1}}, update on your project {{2}}: {{3}} — Team Enversys`.
   After Meta approves it, set `WHATSAPP_PROVIDER=meta`, `WHATSAPP_TOKEN` (a permanent system-user token), `WHATSAPP_PHONE_ID` (the phone number ID) and, if you used other names, `WHATSAPP_TEMPLATE` / `WHATSAPP_LANG`. Until then updates are kept in each project's message log and marked "demo". Failed messages are listed on the project's *Stages & client updates* tab with a Retry button.
4b. **AI agents** (enquiry follow-up and purchase). Everything works without AI: replies are read by keyword rules, follow-ups use fixed texts, and emailed quotations wait for the buyer to type the rates. To switch Claude on:
   - Create an API key at console.anthropic.com (Settings → API keys) and add it in Render → Environment as `ANTHROPIC_API_KEY`. Never commit it. Locally you can instead run `ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart`.
   - The default model needs the Anthropic organisation's 30-day data retention (the normal setting). If your organisation uses zero data retention, set `AI_MODEL` to a model allowed under it. Requests use server-side fallbacks, so a refused request is retried on another model automatically. Every call is logged in the `ai_run` table (Directors dashboard → AI agents).
   - **WhatsApp templates** (Meta Business Manager → Message templates, category Utility, English), each with 3 body variables in this order: name, reference, message text:
     - `enquiry_followup`: `Dear {{1}}, regarding your enquiry {{2}}: {{3}} — Team Enversys`
     - `rfq_invite`: `Dear {{1}}, Enversys request for quotation {{2}}: {{3}}`
   - **Replies on WhatsApp**: in the Meta app → WhatsApp → Configuration set the callback URL `https://app.enversys.com/api/webhooks/whatsapp`, the verify token = `WHATSAPP_VERIFY_TOKEN`, subscribe to `messages`, and set `WHATSAPP_APP_SECRET` (App settings → Basic → App secret) so the app can check Meta's signature.
   - **Email replies from clients** arrive through the inbound mail webhook (API.md); replies to follow-up mails are matched to the lead.
   - **Purchase mailbox**: create `purchase@enversys.com` (Hostinger → Emails). Set `PURCHASE_IMAP_HOST` (Hostinger: `imap.hostinger.com`), `PURCHASE_IMAP_USER`, `PURCHASE_IMAP_PASS` (for Gmail/Google Workspace use an app password). Every 15 minutes the agent reads new mail, matches the supplier and RFQ, saves attachments, reads the quotation and adds it to the comparison. RFQ mails go out through the SMTP account; set `PURCHASE_MAIL_FROM` if SMTP may send as the purchase address.
   - **Supplier links** use `APP_URL` (`https://app.enversys.com/rfq/<private code>`); no login is needed and our budget rates are never shown.
   - **Scheduler**: runs inside the app every `AGENT_INTERVAL_MIN` minutes (follow-ups Mon–Sat 9 am–7 pm IST, RFQ reminders a day before the due date, the mailbox). On Render's free plan the service sleeps, so add a cron job (Render Cron Job or cron-job.org) that POSTs to `/api/agents/run` with header `x-cron-secret: <CRON_SECRET>`.
5. **Storage**: `STORAGE_DIR` on a persistent volume and include it in backups. For S3, implement the S3 driver behind `putFile/getFile` in `src/lib/storage.ts` (not yet done).
6. **HTTPS** is mandatory (cookies are `Secure` in production). Put the app behind a load balancer / Vercel / Azure App Service.
7. **Website form & inbound mail**: configure both webhooks (see API.md).
8. **Templates**: replace the default Word/Excel templates with letterhead versions in Admin → Templates.

## One-click on Render (demo)
The repo has a `render.yaml` blueprint. In Render choose **New → Blueprint**, then pick this repository and click **Apply**. It creates a PostgreSQL database and the web service, generates the secrets, runs migrations, seeds the demo data on first start (the seed is skipped if data already exists) and turns on `DEMO_MODE` (the OTP is shown on the login screen).
- Free-tier limits: the web service sleeps after about 15 minutes idle (first load then takes about a minute), the free database expires after 30 days, and uploaded/generated files are lost when the service restarts. Quote templates fall back to the bundled defaults in `templates/`.
- Before real use: switch to paid plans, add a persistent disk (mounted at `storage/`) or S3, set `DEMO_MODE=false`, configure `OTP_PROVIDER=msg91` and SMTP, and replace the demo data with real users.

## Custom domain: app.enversys.com
The public website stays on www.enversys.com (Hostinger). The app runs on the subdomain **app.enversys.com**.
1. Render → the `enversys-erp` web service → **Settings → Custom Domains → Add** `app.enversys.com`. Render shows a target like `enversys-erp.onrender.com`.
2. Hostinger hPanel → **Domains → enversys.com → DNS / Nameservers → DNS records → Add record**: type **CNAME**, name **app**, target the Render address from step 1, TTL default. Do not change the existing `@` or `www` records — they serve the website.
3. Back in Render click **Verify**. The HTTPS certificate is issued automatically (usually within 30 minutes of DNS propagating).
4. Optional: on the website add a **Login** button linking to `https://app.enversys.com`.
If the domain's nameservers point somewhere other than Hostinger (for example Cloudflare), add the same CNAME there; on Cloudflare set it to **DNS only** (grey cloud) until Render has issued the certificate.

## Hosting options
- **Vercel + Supabase**: works for the app, but local-disk storage is not persistent on Vercel. Use the S3/Supabase Storage driver first.
- **Single VM / container (simplest)**: `npm ci && npm run build && npm start` behind nginx, with Postgres managed separately and a mounted volume for `storage/`.

## Tests
```bash
createdb enversys_test   # once
npm test                 # resets the test DB, seeds it, runs unit + end-to-end flow tests
```
