/**
 * RFC 4180 CSV formatting helpers with CSV formula injection (DDE) neutralization.
 */

const SIGNED_NUMBER_REGEX = /^[+-]?\d+(\.\d+)?$/;
const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

export function formatCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }

  let str = String(value);

  // Neutralize spreadsheet formula injection for non-numeric strings starting with =, +, -, @, \t, or \r
  const trimmedStart = str.trimStart();
  if (
    (FORMULA_PREFIX_REGEX.test(str) || FORMULA_PREFIX_REGEX.test(trimmedStart)) &&
    !SIGNED_NUMBER_REGEX.test(str.trim())
  ) {
    str = `'${str}`;
  }

  // Apply RFC 4180 quoting when value contains comma, double quote, CR, or LF
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }

  return str;
}

export function formatCsvRow(cells: unknown[]): string {
  return cells.map(formatCsvCell).join(',');
}
