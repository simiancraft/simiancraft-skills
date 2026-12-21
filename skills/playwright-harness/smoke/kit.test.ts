import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { caseId, casesAt, decodePng, diagnoseLink, discoverCases, judgeCase } from './kit.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'pw-smoke-kit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Writes an empty file at `path` below the scratch directory, making its directories. */
function touch(...path: string[]): string {
  const file = join(scratch, ...path);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, '');
  return file;
}

describe('case discovery', () => {
  const skills = join(scratch, 'skills');
  const first = touch('skills', 'alpha', 'smoke', 'b.case.mjs');
  const second = touch('skills', 'alpha', 'smoke', 'a.case.mjs');
  const third = touch('skills', 'beta', 'smoke', 'only.case.mjs');
  const broken = touch('skills', 'alpha', 'smoke', 'broken', 'fails.case.mjs');
  touch('skills', 'alpha', 'smoke', 'kit.mjs');
  touch('skills', 'gamma', 'SKILL.md');
  touch('skills', 'README.md');

  it('finds every installed case, by skill and then by name', () => {
    expect(discoverCases(skills)).toEqual([second, first, third]);
  });

  it('leaves a case below the smoke directory to be named by path', () => {
    expect(discoverCases(skills)).not.toContain(broken);
    expect(casesAt(join(skills, 'alpha', 'smoke', 'broken'))).toEqual([broken]);
    expect(casesAt(broken)).toEqual([broken]);
  });

  it('refuses a path that names no case', () => {
    expect(() => casesAt(join(skills, 'gamma'))).toThrow('no .case.mjs case at');
    expect(() => casesAt(join(skills, 'alpha', 'smoke', 'kit.mjs'))).toThrow('no .case.mjs case');
    expect(() => casesAt(join(skills, 'missing'))).toThrow('no .case.mjs case at');
  });

  it('names a case by its path below the skills directory', () => {
    expect(caseId(skills, first)).toBe('alpha/smoke/b');
    expect(caseId(skills, broken)).toBe('alpha/smoke/broken/fails');
    expect(caseId(join(skills, 'beta'), first)).toBe(first.slice(0, -'.case.mjs'.length));
  });
});

describe('diagnoseLink', () => {
  const install = join(scratch, 'install', 'node_modules');
  touch('install', 'node_modules', 'playwright', 'package.json');
  const empty = join(scratch, 'empty', 'node_modules');
  mkdirSync(empty, { recursive: true });

  /** A scratch directory whose `node_modules` links to `target`. */
  function linkTo(name: string, target: string): string {
    const link = join(scratch, name, 'node_modules');
    mkdirSync(join(scratch, name));
    symlinkSync(target, link, 'dir');
    return link;
  }

  it('reports a link to an install that holds playwright as linked', () => {
    expect(diagnoseLink(linkTo('good', install)).state).toBe('linked');
  });

  it('reports a link whose target does not exist as dangling', () => {
    const { state, detail } = diagnoseLink(linkTo('gone', join(scratch, 'nowhere')));
    expect(state).toBe('dangling');
    expect(detail).toContain(`${join(scratch, 'nowhere')} does not exist`);
  });

  it('reports a link to a directory without playwright as misdirected', () => {
    const { state, detail } = diagnoseLink(linkTo('wrong', empty));
    expect(state).toBe('misdirected');
    expect(detail).toContain(`${empty} holds no playwright package`);
  });

  it('reports a scratch directory with no link as absent', () => {
    expect(diagnoseLink(join(scratch, 'install', 'nothing')).state).toBe('absent');
  });

  it('accepts a real node_modules directory, as an install made in place leaves', () => {
    expect(diagnoseLink(install).state).toBe('linked');
    expect(diagnoseLink(empty).state).toBe('misdirected');
  });
});

describe('decodePng', () => {
  /** The Paeth predictor, written out from the PNG specification, apart from the decoder's. */
  function paeth(left: number, up: number, upLeft: number): number {
    const estimate = left + up - upLeft;
    const distances = [left, up, upLeft].map((value) => Math.abs(estimate - value));
    return [left, up, upLeft][distances.indexOf(Math.min(...distances))]!;
  }

  /** A PNG chunk; the decoder does not read checksums, so the CRC is left zero. */
  function chunk(type: string, body: Buffer): Buffer {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    return Buffer.concat([length, Buffer.from(type, 'latin1'), body, Buffer.alloc(4)]);
  }

  /** Encodes `rows` of pixels as an 8-bit PNG, filtering row `y` with filter type `y % 5`. */
  function encode(rows: number[][][], colorType: 2 | 6, idatSplit = 0): Buffer {
    const channels = colorType === 6 ? 4 : 3;
    const flat = rows.map((row) => row.flat());
    const stored = flat.flatMap((row, y) => {
      const filter = y % 5;
      const bytes = row.map((value, x) => {
        const left = x >= channels ? row[x - channels]! : 0;
        const up = y > 0 ? flat[y - 1]![x]! : 0;
        const upLeft = x >= channels && y > 0 ? flat[y - 1]![x - channels]! : 0;
        const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][filter]!;
        return (value - predicted) & 255;
      });
      return [filter, ...bytes];
    });
    const header = Buffer.alloc(13);
    header.writeUInt32BE(rows[0]!.length, 0);
    header.writeUInt32BE(rows.length, 4);
    header.set([8, colorType, 0, 0, 0], 8);
    const data = deflateSync(Buffer.from(stored));
    const parts = idatSplit > 0 ? [data.subarray(0, idatSplit), data.subarray(idatSplit)] : [data];
    return Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', header),
      ...parts.map((part) => chunk('IDAT', part)),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  }

  /** A `width` by `height` image whose every channel differs from its neighbours. */
  function image(width: number, height: number, channels: 3 | 4): number[][][] {
    return Array.from({ length: height }, (_, y) =>
      Array.from({ length: width }, (_, x) =>
        Array.from({ length: channels }, (_, c) => (x * 37 + y * 101 + c * 59 + x * y * 7) % 256),
      ),
    );
  }

  it('reads back every pixel of an RGBA image through all five row filters', () => {
    const rows = image(7, 11, 4);
    const png = decodePng(encode(rows, 6));
    expect([png.width, png.height]).toEqual([7, 11]);
    for (const [y, row] of rows.entries())
      for (const [x, pixel] of row.entries()) expect(png.pixel(x, y)).toEqual(pixel);
  });

  it('reads an RGB image as opaque, across split data chunks', () => {
    const rows = image(5, 6, 3);
    const png = decodePng(encode(rows, 2, 9));
    for (const [y, row] of rows.entries())
      for (const [x, pixel] of row.entries()) expect(png.pixel(x, y)).toEqual([...pixel, 255]);
  });

  it('refuses a read outside the image, and bytes that are not a PNG', () => {
    const png = decodePng(encode(image(2, 2, 4), 6));
    expect(() => png.pixel(2, 0)).toThrow('pixel (2, 0) is outside the 2x2 screenshot');
    expect(() => png.pixel(0.5, 0)).toThrow('outside the 2x2 screenshot');
    expect(() => decodePng(Buffer.from('<!doctype html>'))).toThrow('not a PNG');
  });
});

describe('judgeCase', () => {
  const clean = { observed: [], expected: [], screenshots: 1 };

  it('passes a case with no errors and a screenshot read', () => {
    expect(judgeCase(clean)).toEqual([]);
  });

  it('fails on a page error or a console error the case did not declare', () => {
    expect(judgeCase({ ...clean, observed: ['pageerror: boom'] })).toEqual([
      'unexpected error: pageerror: boom',
    ]);
    expect(judgeCase({ ...clean, observed: ['console: bad'] })).toEqual([
      'unexpected error: console: bad',
    ]);
  });

  it('passes declared errors, by substring or by pattern, only when they were observed', () => {
    const expected = ['pageerror: boom', /status of 404.*\/app\.js\)$/];
    const observed = ['console: status of 404 (http://host/app.js)', 'pageerror: boom'];
    expect(judgeCase({ ...clean, expected, observed })).toEqual([]);
    expect(judgeCase({ ...clean, expected, observed: ['pageerror: boom'] })).toEqual([
      'expected error not observed: /status of 404.*\\/app\\.js\\)$/',
    ]);
  });

  it('judges a global or sticky pattern the same on every comparison', () => {
    for (const pattern of [/boom/g, /console: boom/y, /console: boom/gy]) {
      const once = { ...clean, expected: [pattern], observed: ['console: boom'] };
      expect(judgeCase(once)).toEqual([]);
      expect(judgeCase(once)).toEqual([]);
      expect(pattern.lastIndex).toBe(0);

      // A pattern the case already used elsewhere, and one that has to match two errors.
      pattern.lastIndex = 5;
      const twice = { ...once, observed: ['console: boom', 'console: boom again'] };
      expect(judgeCase(twice)).toEqual([]);
      expect(pattern.lastIndex).toBe(5);
    }
  });

  it('anchors a sticky pattern at the start of the error', () => {
    expect(judgeCase({ ...clean, expected: [/boom/y], observed: ['console: boom'] })).toEqual([
      'unexpected error: console: boom',
      'expected error not observed: /boom/y',
    ]);
  });

  it('does not let a declared error hide an undeclared one', () => {
    const observed = ['pageerror: boom', 'console: something else broke'];
    expect(judgeCase({ ...clean, expected: ['pageerror: boom'], observed })).toEqual([
      'unexpected error: console: something else broke',
    ]);
  });

  it('fails a case that read no screenshot', () => {
    expect(judgeCase({ ...clean, screenshots: 0 })).toEqual(['no screenshot was read']);
  });

  it('reports what a case threw with the errors seen, and not what it never reached', () => {
    const result = judgeCase({
      thrown: new Error('wrong pixel'),
      observed: ['console: bad'],
      expected: ['pageerror: never reached'],
      screenshots: 0,
    });
    expect(result).toEqual(['threw: wrong pixel', 'unexpected error: console: bad']);
    expect(judgeCase({ ...clean, thrown: 'a string' })).toEqual(['threw: a string']);
  });
});

describe('the static-sub-path case', () => {
  /** The error the run collects when `path` on a fixture server answers 404. */
  const notFound = (path: string) =>
    `console: Failed to load resource: the server responded with a status of 404 (File not found) (http://127.0.0.1:39145${path})`;
  const own = [notFound('/_app/app.js'), notFound('/static/style.css')];

  it('declares its own two asset errors, and no other 404 that ends the same way', async () => {
    // A computed specifier: a case is a plain module the run loads, outside the typed program.
    const file = new URL('./static-sub-path.case.mjs', import.meta.url).href;
    const { default: subPath } = await import(file);
    const judge = (observed: string[]) =>
      judgeCase({ observed, expected: subPath.expectErrors, screenshots: 1 });

    expect(judge(own)).toEqual([]);
    for (const path of ['/other/_app/app.js', '/base-path/static/style.css', '/_app/app.js.map'])
      expect(judge([...own, notFound(path)])).toEqual([`unexpected error: ${notFound(path)}`]);
  });
});
