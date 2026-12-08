type Cell = string | number;

export function escapeReportMarkup(value: Cell): string {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
}

export function downloadReportTable(
  filename: string,
  rows: Cell[][],
  format: 'csv' | 'excel',
) {
  const content = format === 'csv'
    ? '\uFEFF' + rows.map(row => row.map(value => {
      const text = String(value ?? '');
      const safe = typeof value === 'string' && /^\s*[=+@-]/.test(text) ? "'" + text : text;
      return '"' + safe.replaceAll('"', '""') + '"';
    }).join(',')).join('\r\n')
    : '<?xml version="1.0" encoding="UTF-8"?>\n<?mso-application progid="Excel.Sheet"?>\n' +
      '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">' +
      '<Worksheet ss:Name="Cleanzo"><Table>' +
      rows.map(row => '<Row>' + row.map(value => {
        const type = typeof value === 'number' && Number.isFinite(value) ? 'Number' : 'String';
        const text = String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
        return `<Cell><Data ss:Type="${type}">${escapeReportMarkup(text)}</Data></Cell>`;
      }).join('') + '</Row>').join('') + '</Table></Worksheet></Workbook>';
  const blob = new Blob([content], { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${filename}.${format === 'csv' ? 'csv' : 'xml'}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
