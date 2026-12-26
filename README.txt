Keshav Kitchen Equipment — Factory Material Stock
================================================

Firebase setup
--------------
The app uses Firebase Authentication and Cloud Firestore. Firestore is in
Mumbai (asia-south1) on the Spark no-cost plan. The web app uses a Firebase
client configuration; its API key is public configuration, not a database
credential. Firestore rules protect the data.

Before the app can sign in:

1. In Firebase Console, open Firestore Database → Rules. Paste the contents of
   `firestore.rules` and click Publish. These rules deny access unless a signed
   in Firebase user has an active admin marker.
2. Open Authentication → Users → Add user. Create the admin using the email and
   a password you choose. Do not share the password in chat or commit it.
3. Copy that user's UID. In Firestore → Data, create collection `admins`, use
   the UID as the document ID, and add field `active` with Boolean value `true`.
   Do not let users create or edit admin documents from the app.
4. In the app, sign in using the same email and password.

The Firebase web API key in `src/firebase.js` is designed to be visible in a
browser bundle. It does not grant access on its own. Do not weaken Firestore
rules or enable public database access.

Data migration
--------------
Existing data in the old Google Sheet has not been deleted. It remains a
separate backup until you import it. To move the existing `Entries` sheet,
export that tab as CSV from Google Sheets. In the app, open Shared Firebase
Data → Import Existing Google Sheet CSV and select the downloaded file. The CSV
must retain these ten columns in this order:

  id | date | type | mat | unit | qty | rate | total | who | at

Existing IDs are skipped to avoid duplicate rows. Browser-only entries from the
old app can still be imported with the separate browser-local import button.

Application features
--------------------
The dashboard, FIFO stock calculations, purchases, reports, search, Excel
export, edits, deletes and date-specific stock checks remain in the app. Signed
in admins receive Firestore snapshot updates as data changes. Entry writes use
Firestore transactions to recheck stock before committing.

Local development
-----------------
1. Install Node.js 22 or newer.
2. Run `npm ci`.
3. Run `npm run dev` and open the local Vite URL.
4. Sign in with an account whose UID has an active `admins/{uid}` document.

Deployment
----------
The frontend continues to deploy to GitHub Pages through the existing GitHub
Actions workflow. Commit and push the updated project to `main` after checking
the build. Firebase Hosting is not required. The old Cloudflare Worker and
Google Sheet are not used by the new frontend; keep the spreadsheet as backup
until its CSV data is confirmed in Firestore. Do not put service-account JSON,
passwords, or private keys in this repository.

Firestore rules
---------------
`firestore.rules` is the source file for the rules. Publish it through Firebase
Console → Firestore Database → Rules before creating the admin marker.
