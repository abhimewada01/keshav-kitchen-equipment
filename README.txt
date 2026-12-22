Keshav Kitchen Equipment — Factory Material Stock
=================================================

Run Locally:
  python -m http.server 8000
  Then open http://localhost:8000 in Chrome or Edge.
  (Or run `vercel dev` to run with serverless /api/login locally.)

Deploy Free on Vercel:
  1. Push this folder to GitHub OR run `vercel` from this folder in a terminal.
  2. Vercel automatically serves index.html, logo.jpg, logo-mark.png, and
     the serverless login API (/api/login and /api/session) on the free Hobby plan.
  3. (Recommended) In Vercel Project Settings -> Environment Variables, add:
       AUTH_SECRET = any long random secret string
       APP_USERS   = JSON array to change/add users & passwords without editing code

Users & Roles:
  - admin : Full access (all pages, Delete entries, Download Excel, Google Sheet settings)
  - store : Home, Purchase, New Entry, Today Use, History, Monthly Report, Download Excel
  - staff : Home, New Entry, Today Use

Google Sheets Setup (for shared live data across devices):
  Sheet URL: https://docs.google.com/spreadsheets/d/1sy8eJCQH-fz6E4-WRM5sfIv4Y8WKM7-kltn0ad_jFSA/edit
  1. Open the sheet above (already set up with the "Entries" tab and headers)
  2. Go to Extensions -> Apps Script
  3. Paste the full contents of google-sheet-script.gs into Code.gs and Save
  4. Click Deploy -> New deployment -> Web app
     - Execute as: Me
     - Who has access: Anyone
  5. Copy the Web app URL (ends with /exec)
  6. Log in as admin, open the "Google Sheet" tab, paste the URL, and click "Save & Connect"
