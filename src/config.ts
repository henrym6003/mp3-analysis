/**
 * Parses the MAX_UPLOAD_MB environment variable. Returns `undefined` when it is
 * unset or empty (so the app default applies) and throws a clear error for
 * anything that is not a positive number, instead of failing on every upload later.
 */
export function parseMaxUploadMb(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;

  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`MAX_UPLOAD_MB must be a positive number (got "${raw}")`);
  }
  return value;
}
