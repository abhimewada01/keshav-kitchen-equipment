Keshav Kitchen Equipment — Factory Material Stock
================================================

Migration overview
-----------------
The existing single-page stock UI and its FIFO cost, dashboard, purchase,
today-use, history, monthly-report, search, Excel-export and stock-check
calculations are retained. The app now reads and writes shared data through an
authenticated Cloudflare Worker. Google Sheets remains the data store and
keeps its existing private `Entries` tab and ten columns:

  id | date | type | mat | unit | qty | rate | total | who | at

Read/add/update/delete, item search and optional type/date/material/unit
filters are supported by the Worker API. Existing browser-only records created
by the previous app can be explicitly imported from the Google Sheet page after
the new backend is configured. Import skips IDs already in the sheet.

Architecture and security
-------------------------
* Frontend: Vite build deployed to GitHub Pages at
  https://abhimewada01.github.io/keshav-kitchen-equipment/
* Backend: Cloudflare Worker with a Durable Object for session revocation,
  expiry and login rate limits.
* Password: one admin username; password verification uses PBKDF2-HMAC-SHA256
  with 600,000 iterations and a random 16-byte salt.
* Sessions: random opaque tokens, at most one hour, revocable on logout.
  Tokens and matching CSRF proof are kept only in the current tab's
  sessionStorage. Protected requests require both; the Worker verifies each
  request. Exact-origin CORS is enforced.
* Google Sheets: Worker-only service-account access. Do not make the sheet
  public and do not put credentials in the frontend or this repository.
* The old Google Apps Script code is retired in this repository. A previously
  deployed public endpoint may remain live until you manually disable it.

Required manual setup
---------------------
No GitHub, Cloudflare, or Google changes were made by this migration. Complete
these steps in the corresponding accounts before deploying:

1. Google Sheets
   - Keep the existing spreadsheet and `Entries` tab. Do not delete, reorder,
     rename, or recreate its columns; the Worker verifies the exact header row.
   - In Google Cloud Console, enable the Google Sheets API and create a
     service account. Download its JSON key securely; never commit it.
   - Share the existing spreadsheet privately with the service account's
     `client_email`, granting Editor access. Remove public/anyone access.
   - Retire the prior Apps Script web deployment (the old version permitted
     anonymous access). The `google-sheet-script.gs` file is now only a schema
     notice and must not be deployed.

2. Cloudflare Worker
   - Install Node.js 22+, then run `npm ci`.
   - Authenticate Wrangler locally with `npx wrangler login`.
   - Generate an admin password hash in a private terminal:

         npm run admin:hash

     Choose a unique password of at least 14 characters. The script does not
     print the password; it prints a random salt and PBKDF2 hash to configure
     as secrets. Do not paste the password into command arguments or source.
   - Set the generated salt and hash, the spreadsheet ID, and the complete
     service-account JSON as Cloudflare Worker secrets:

         npx wrangler secret put ADMIN_PASSWORD_SALT
         npx wrangler secret put ADMIN_PASSWORD_HASH
         npx wrangler secret put GOOGLE_SHEET_ID
         npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON

     The first two commands take the exact generated hex values. Enter the
     service-account JSON securely when prompted. These values are not in the
     repo or browser bundle.
   - `wrangler.jsonc` sets the allowed frontend origin to
     `https://abhimewada01.github.io`, admin username to `admin`, and session
     lifetime to 3600 seconds. Change the username/origin there before deploy
     if needed. The frontend origin is the host origin, without the project
     path.
   - Deploy manually only after reviewing the secrets and configuration:

         npx wrangler deploy

     Wrangler provisions the Durable Object binding/migration from
     `wrangler.jsonc`. The Worker requests a 1000 ms CPU budget for PBKDF2;
     use a Cloudflare plan that permits that configured limit. Copy the
     resulting Worker URL for the next step.

3. GitHub Pages
   - In the repository's Settings → Pages, select GitHub Actions as the build
     and deployment source.
   - In Settings → Secrets and variables → Actions → Variables, add
     `VITE_API_BASE_URL` with the Worker origin, for example
     `https://kke-material-api.<your-account>.workers.dev` (no trailing slash).
     This URL is public configuration, not a credential.
     If using a custom Worker hostname, add that exact host to the
     `connect-src` directive in the Content-Security-Policy meta tag in
     `index.html`.
   - Push to `main` to trigger `.github/workflows/deploy-pages.yml`. The
     workflow builds Vite with `/keshav-kitchen-equipment/` as the base path
     and deploys `dist/` to GitHub Pages. No deploy is triggered by this setup
     work itself.

Local development
-----------------
1. `npm ci`
2. Copy `.dev.vars.example` to `.dev.vars`, and fill in local-only secrets.
   Keep `.dev.vars` untracked; `.gitignore` excludes it.
3. Start the Worker with a localhost-only origin:

       npm run worker:dev -- --var FRONTEND_ORIGIN:http://localhost:5173

4. In another terminal, run:

       VITE_API_BASE_URL=http://127.0.0.1:8787 npm run dev -- --host localhost

Open the Vite URL shown in the terminal. The browser origin must match the
Worker's `FRONTEND_ORIGIN` exactly. Do not copy production secrets into a
shared or public environment.

API summary
-----------
Every route except login and preflight is session-protected:

  POST   /api/auth/login       { "username": "...", "password": "..." }
  GET    /api/auth/session     Verify current session and CSRF proof
  POST   /api/auth/logout      Revoke current session
  GET    /api/entries          List; supports q/search, type, from, to, mat, unit
  POST   /api/entries          Add one entry
  POST   /api/entries/import   Import up to 1000 legacy browser entries
  PUT    /api/entries/{id}     Update an entry
  DELETE /api/entries/{id}     Delete an entry

The Worker validates entry fields and prevents a new use entry from exceeding
the available stock on that date. Search/filter reads do not write to Sheets.
Google credentials are never sent to or bundled with the frontend.

Build and checks
----------------
  npm run build
  node --test

The `dist/` output is generated and must not be committed.
