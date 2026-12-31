/**
 * What `record` itself holds under `key`, for keys that come from a file or
 * from what someone typed. Looked up plainly, a form's label "Constructor"
 * found the function every object has under that name and stopped the whole
 * fill (2026-12-31).
 */
export function own<T>(record: Readonly<Record<string, T>> | null | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}
