import { describe, expect, it } from 'bun:test';
import { topLevelFunction } from './source-shape.ts';

describe('topLevelFunction', () => {
  const source =
    'const a = 1;\nexport function pinned(\n  x: number,\n): number {\n  return x;\n}\nfunction next() {}\n';

  it('reads a function to the brace that closes it at column 0', () => {
    expect(topLevelFunction(source, 'export function pinned(')).toBe(
      'export function pinned(\n  x: number,\n): number {\n  return x;\n}',
    );
  });

  it('reads the same function from a checkout with CRLF line endings', () => {
    const crlf = source.replaceAll('\n', '\r\n');
    expect(topLevelFunction(crlf, 'export function pinned(')).toBe(
      'export function pinned(\r\n  x: number,\r\n): number {\r\n  return x;\r\n}',
    );
  });
});
