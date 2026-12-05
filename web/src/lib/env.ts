/**
 * The publishable (anon) key as injected at build time, cleaned of a leading byte-order mark and
 * surrounding whitespace. A BOM pasted into the Actions variable once broke every request (the
 * header value became invalid), so the key is never used raw. Empty string when missing.
 */
export function cleanAnonKey(raw: string | undefined | null): string {
  return (raw ?? '').replace(/^[\s﻿]+|[\s﻿]+$/g, '');
}
