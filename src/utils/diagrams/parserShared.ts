// Helpers shared by the diagram parsers.

/** Report a line (0-based) that was skipped or simplified. */
export type Warn = (line: number, message: string) => void;

export const noWarn: Warn = () => {};

export function stripQuotes(s: string): string {
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    return s.slice(1, -1);
  }
  return s;
}

/** Shorten source text for use inside a warning. */
export function quoteSource(text: string): string {
  const oneLine = text.trim().replace(/\s+/g, ' ');
  return `"${oneLine.length > 60 ? `${oneLine.slice(0, 57)}...` : oneLine}"`;
}

export function warnUnknown(warn: Warn, line: number, text: string): void {
  warn(line, `Skipped, syntax not recognized: ${quoteSource(text)}`);
}

const NAMED_ENTITIES: Record<string, string> = {
  quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", nbsp: '\u00a0', semi: ';', colon: ':', num: '#',
};

/** Decode mermaid's `#quot;` / `#35;` codes and the usual HTML entities. */
export function decodeEntities(text: string): string {
  return text.replace(/[&#]#?(\w{1,8});/g, (whole, code: string) => {
    if (/^\d+$/.test(code)) {
      const n = Number(code);
      return n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : whole;
    }
    return own(NAMED_ENTITIES, code) ?? whole;
  });
}

/** Table lookup by a word from the source. Plain indexing would also find
 *  inherited properties such as `constructor`. */
export function own<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}
