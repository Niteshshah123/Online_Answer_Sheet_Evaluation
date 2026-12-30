const XLSX = require('xlsx');

const AUMS_HEADERS = ['RollNo', 'Mark', 'AbsentYn'];

class AUMSExportAdapter {
  /**
   * Generates an Excel workbook buffer in AUMS upload format (RollNo, Mark, AbsentYn).
   * @param {Array} rows - Array of student report objects.
   * @returns {Buffer} Excel file buffer.
   */
  generateAUMSWorkbook(rows = []) {
    const data = rows
      .map((r) => {
        const numericMark = Number(r.convertedMarks);
        return {
          RollNo: String(r.registrationNumber || '').trim().toLowerCase(),
          Mark: Number.isFinite(numericMark) ? numericMark : 0,
          AbsentYn: 'N'
        };
      })
      .sort((a, b) => a.RollNo.localeCompare(b.RollNo));

    const worksheet = XLSX.utils.json_to_sheet(data, { header: AUMS_HEADERS });

    // Set column widths for readability
    worksheet['!cols'] = [
      { wch: 22 }, // RollNo
      { wch: 10 }, // Mark
      { wch: 12 }  // AbsentYn
    ];

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'AUMS Score Import');

    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  }
}

module.exports = new AUMSExportAdapter();
