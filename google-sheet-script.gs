/**
 * Retired: do not deploy this file as a Google Apps Script Web App.
 *
 * The former "Anyone" web app exposed spreadsheet operations without backend
 * authentication. Google Sheets is now accessed only by the authenticated
 * Cloudflare Worker. Keep this file as a schema reference for existing data:
 *
 * Sheet tab: Entries
 * Columns: id, date, type, mat, unit, qty, rate, total, who, at
 *
 * Keep the existing tab and rows unchanged. Configure the Worker service
 * account with access to the private spreadsheet; see README.txt.
 */
