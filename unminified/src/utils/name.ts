// Preserve every full-name token without guessing surname boundaries.
export function splitFullName(name?: string): string[] {
  if (typeof name !== 'string' || !name.trim()) return [];
  const parts = name.trim().split(/\s+/);
  return parts.length > 1 ? [parts[0], parts.slice(1).join(' ')] : [parts[0]];
}
