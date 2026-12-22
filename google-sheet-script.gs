/**
 * Factory Material Stock - Google Sheets Backend (Google Apps Script)
 *
 * SETUP INSTRUCTIONS:
 * 1. Create a new Google Sheet (https://sheets.new).
 * 2. Open Extensions -> Apps Script.
 * 3. Delete any code in Code.gs and paste this entire file.
 * 4. Click Save (disk icon).
 * 5. Click Deploy -> New deployment.
 * 6. Click the gear icon next to "Select type" and choose "Web app".
 * 7. Set:
 *      - Description: Factory Stock API
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 8. Click Deploy, authorize access, and copy the Web app URL (ends with /exec).
 * 9. In the Factory Material Stock web app, open the "Google Sheet" tab,
 *    paste the Web app URL, and click "Save & Connect".
 */

var SHEET_NAME = 'Entries';
var HEADERS = ['id', 'date', 'type', 'mat', 'unit', 'qty', 'rate', 'total', 'who', 'at'];

function getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold').setBackground('#f1f5f9');
    sheet.setFrozenRows(1);
    sheet.getRange('A:B').setNumberFormat('@');
  }
  return sheet;
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function formatDate_(val) {
  if (val instanceof Date) {
    return Utilities.formatDate(val, Session.getScriptTimeZone() || 'Asia/Kolkata', 'yyyy-MM-dd');
  }
  var s = String(val || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  var d = new Date(s);
  if (!isNaN(d.getTime())) {
    return Utilities.formatDate(d, Session.getScriptTimeZone() || 'Asia/Kolkata', 'yyyy-MM-dd');
  }
  return s;
}

function readEntries_(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
  var entries = [];
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    if (!r[0] && !r[3]) continue;
    entries.push({
      id: String(r[0] || ''),
      date: formatDate_(r[1]),
      type: String(r[2] || 'out'),
      mat: String(r[3] || ''),
      unit: String(r[4] || ''),
      qty: Number(r[5]) || 0,
      rate: Number(r[6]) || 0,
      who: String(r[8] || ''),
      at: Number(r[9]) || 0
    });
  }
  return entries;
}

function toRow_(e) {
  var qty = Number(e.qty) || 0;
  var rate = e.type === 'out' ? 0 : (Number(e.rate) || 0);
  var total = Math.round(qty * rate * 100) / 100;
  return [
    String(e.id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 7))),
    String(e.date || ''),
    String(e.type || 'out'),
    String(e.mat || ''),
    String(e.unit || ''),
    qty,
    rate,
    total,
    String(e.who || ''),
    Number(e.at) || Date.now()
  ];
}

function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) || 'list';
    var sheet = getSheet_();
    if (action === 'ping') {
      return jsonOut_({ ok: true, sheet: SHEET_NAME, count: Math.max(0, sheet.getLastRow() - 1) });
    }
    return jsonOut_({ ok: true, entries: readEntries_(sheet) });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var action = body.action || '';
    var sheet = getSheet_();

    if (action === 'add' && body.entry) {
      var row = toRow_(body.entry);
      var nextRow = sheet.getLastRow() + 1;
      sheet.getRange(nextRow, 1, 1, 2).setNumberFormat('@');
      sheet.getRange(nextRow, 1, 1, HEADERS.length).setValues([row]);
      return jsonOut_({ ok: true, id: row[0], entries: readEntries_(sheet) });
    }

    if (action === 'bulkAdd' && Array.isArray(body.entries)) {
      var existing = {};
      var current = readEntries_(sheet);
      for (var i = 0; i < current.length; i++) existing[current[i].id] = true;

      var rows = [];
      for (var j = 0; j < body.entries.length; j++) {
        var item = body.entries[j];
        var id = String(item.id || '');
        if (id && existing[id]) continue;
        var built = toRow_(item);
        existing[built[0]] = true;
        rows.push(built);
      }
      if (rows.length > 0) {
        var startRow = sheet.getLastRow() + 1;
        sheet.getRange(startRow, 1, rows.length, 2).setNumberFormat('@');
        sheet.getRange(startRow, 1, rows.length, HEADERS.length).setValues(rows);
      }
      return jsonOut_({ ok: true, added: rows.length, entries: readEntries_(sheet) });
    }

    if (action === 'delete' && body.id) {
      var targetId = String(body.id);
      var lastRow = sheet.getLastRow();
      var deleted = false;
      if (lastRow >= 2) {
        var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
        for (var k = ids.length - 1; k >= 0; k--) {
          if (String(ids[k][0]) === targetId) {
            sheet.deleteRow(k + 2);
            deleted = true;
            break;
          }
        }
      }
      return jsonOut_({ ok: true, deleted: deleted, entries: readEntries_(sheet) });
    }

    return jsonOut_({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}
