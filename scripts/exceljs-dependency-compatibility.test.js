import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

function readStreamingRows(bytes) {
  return new Promise((resolve, reject) => {
    const reader = new ExcelJS.stream.xlsx.WorkbookReader();
    const worksheets = [];
    reader.on('worksheet', (worksheet) => {
      const rows = [];
      worksheets.push(rows);
      worksheet.on('row', (row) => rows.push(row.values.slice(1)));
      worksheet.on('error', reject);
    });
    reader.once('error', reject);
    reader.once('finished', () => resolve(worksheets));
    reader.read(Readable.from([bytes]), {
      worksheets: 'emit',
      sharedStrings: 'cache',
      styles: 'cache'
    });
  });
}

describe('ExcelJS dependency compatibility', () => {
  it('streams worksheets in order and preserves shared strings and scalar values', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Players').addRows([
      ['Name', 'Hours', 'Active'],
      ['Alice', 7.5, true],
      ['Alice', 0, false]
    ]);
    workbook.addWorksheet('Summary').addRow(['Players', 2]);

    const worksheets = await readStreamingRows(await workbook.xlsx.writeBuffer());

    expect(worksheets).toEqual([
      [['Name', 'Hours', 'Active'], ['Alice', 7.5, true], ['Alice', 0, false]],
      [['Players', 2]]
    ]);
  });

  it('rejects an invalid archive through the streaming error boundary', async () => {
    await expect(readStreamingRows(Buffer.from('not an XLSX archive'))).rejects.toThrow();
  });
});
