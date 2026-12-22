import assert from 'node:assert/strict';
import test from 'node:test';

test('creates an XLSX workbook for the existing report export', async () => {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Stock').addRows([
    ['Item', 'Unit', 'Remaining'],
    ['Steel', 'kg', 12]
  ]);
  const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');
  assert.ok(bytes.length > 1000);
});
