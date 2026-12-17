/** ASCII-safe currency for PDF (Helvetica cannot render ৳). */
export function pdfCurrency(amount: number): string {
  return `BDT ${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * jsPDF's standard Helvetica font only supports WinAnsi/Latin-1 glyphs, so
 * characters outside that range (e.g. the Bengali Taka sign ৳, en/em dashes,
 * curly quotes) render as blank boxes or garbled output in the PDF.
 *
 * Replace them with ASCII-safe equivalents so PDF labels/cells stay readable.
 * CSV and XLSX keep the original glyphs — this is applied in the PDF path only.
 */
export function pdfText(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/৳/g, 'BDT')
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/[·•]/g, '-')
    .replace(/\u00A0/g, ' ')
    // Helvetica/WinAnsi cannot render remaining non-Latin-1 glyphs.
    .replace(/[^\n\r\t\u0020-\u00FF]/g, '');
}

export function pdfPct(value: number, decimals = 1): string {
  return `${value.toFixed(decimals)}%`;
}

export function pdfNumber(value: number, decimals = 2): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
