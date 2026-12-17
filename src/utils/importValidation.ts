/**
 * Safe JSON import validation utility for retirement plan backups.
 * Enforces file size limits, protects against prototype pollution keys,
 * and validates the top-level payload shape.
 */

export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type ImportValidationResult =
  | { ok: true; data: any; error?: undefined }
  | { ok: false; data?: undefined; error: string };

/**
 * Recursively checks an unknown parsed JSON value for prototype pollution keys.
 */
function hasForbiddenKeys(value: unknown, depth: number = 0): boolean {
  if (depth > 64) return true;
  if (value === null || typeof value !== 'object') return false;

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (hasForbiddenKeys(value[i], depth + 1)) return true;
    }
    return false;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKeys(record[key], depth + 1)) return true;
  }

  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Parses and validates an imported JSON string.
 * - Enforces the 5 MB file size limit (via `fileSizeBytes` and raw UTF-8 byte length).
 * - Safely parses JSON without throwing.
 * - Rejects non-object payloads and any `__proto__`, `constructor`, or `prototype` keys.
 * - Verifies the payload has either a `scenarios` array, a `profile` object,
 *   or is a non-empty array of scenario objects each containing a `profile` object.
 */
export function parseAndValidateImportJson(
  rawText: string,
  fileSizeBytes?: number
): ImportValidationResult {
  if (fileSizeBytes !== undefined && fileSizeBytes > MAX_IMPORT_FILE_BYTES) {
    return {
      ok: false,
      error: `Import file is too large (${(fileSizeBytes / (1024 * 1024)).toFixed(1)} MB). Maximum allowed size is 5 MB.`,
    };
  }

  const rawByteLength =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(rawText).byteLength
      : rawText.length;

  if (rawByteLength > MAX_IMPORT_FILE_BYTES) {
    return {
      ok: false,
      error: 'Import file exceeds the maximum allowed size of 5 MB.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      error: 'Failed to parse JSON file. Please ensure the file contains valid JSON data.',
    };
  }

  if (parsed === null || typeof parsed !== 'object') {
    return {
      ok: false,
      error: 'Invalid JSON file: Root payload must be a JSON object or scenario array.',
    };
  }

  if (hasForbiddenKeys(parsed)) {
    return {
      ok: false,
      error: 'Invalid JSON file: Unsafe or disallowed object keys detected.',
    };
  }

  if (Array.isArray(parsed)) {
    const allHaveProfile =
      parsed.length > 0 &&
      parsed.every((item) => isPlainObject(item) && isPlainObject(item.profile));
    if (!allHaveProfile) {
      return {
        ok: false,
        error: 'Invalid JSON file: Scenario array must contain valid scenario objects with a profile.',
      };
    }
    return { ok: true, data: parsed };
  }

  const obj = parsed as Record<string, unknown>;
  const hasScenariosArray = Array.isArray(obj.scenarios);
  const hasProfileObject = isPlainObject(obj.profile);

  if (!hasScenariosArray && !hasProfileObject) {
    return {
      ok: false,
      error: 'Invalid JSON file: Expected a "scenarios" array or a "profile" object.',
    };
  }

  return { ok: true, data: parsed };
}
