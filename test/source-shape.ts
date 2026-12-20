// Tests that pin the shape of production code read its source as text. A formatter may wrap a call
// over several lines or add a trailing comma without changing what the code does, so these helpers
// read source by its tokens and its top-level declarations, never by where its lines happen to break.

/**
 * `text` without its layout: every run of whitespace is one space, none is left just inside a
 * bracket or before a member access, and a trailing comma before a closing bracket is dropped.
 * Flatten both sides of a comparison: `expect(flat(source)).toContain(flat(snippet))`.
 */
export function flat(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/([([{]) /g, '$1')
    .replace(/ (?=[)\]}])/g, '')
    .replace(/ (?=\??\.[\w$#])/g, '')
    .replace(/,(?=[)\]}])/g, '');
}

/**
 * A top-level function, from `declaration` at the start of a line to the `}` that closes it: the
 * first `}` alone on a line at column 0. A signature wrapped over several lines closes its
 * parameters or return type with `}:`, `})`, or `} {`, never with a `}` that ends its line.
 */
export function topLevelFunction(source: string, declaration: string): string {
  const start = `\n${source}`.indexOf(`\n${declaration}`);
  if (start < 0) throw new Error(`no top-level ${declaration}`);
  // Line endings may be CRLF in a checkout made on Windows.
  const closing = /\r?\n\}(?=\r?\n)/g;
  closing.lastIndex = start;
  const end = closing.exec(`${source}\n`);
  if (!end) throw new Error(`no closing brace at column 0 after ${declaration}`);
  return source.slice(start, end.index + end[0].length);
}
