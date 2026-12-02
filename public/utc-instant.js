const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

export function normalizeUtcInstant(value) {
  if (typeof value !== 'string' || !UTC_INSTANT.test(value)) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const normalized = new Date(timestamp).toISOString();
  if (value !== normalized && value !== normalized.replace('.000Z', 'Z')) return null;
  return normalized;
}
