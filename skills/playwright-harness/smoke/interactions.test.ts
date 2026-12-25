import { describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { checks, DONE, FIXTURE, IDLE } from './interactions.mjs';

/** A screenshot that is `rgb` everywhere, recording which pixel was read. */
function flat(rgb: number[]) {
  const read: number[][] = [];
  const pixel = (x: number, y: number) => {
    read.push([x, y]);
    return [...rgb, 255];
  };
  return { path: '/scratch/case/after.png', pixel, read };
}

describe('the interactions fixture', () => {
  it('holds every page the cases open', () => {
    const pages = ['locators', 'actions', 'waits', 'arrived', 'assertions', 'patterns'];
    for (const page of pages) expect(existsSync(join(FIXTURE, `${page}.html`))).toBe(true);
    expect(existsSync(join(FIXTURE, 'api', 'me.json'))).toBe(true);
  });
});

describe('confirm', () => {
  it('notes a value that is the expected one', () => {
    const notes: string[] = [];
    checks((text) => notes.push(text)).confirm('#name after fill', 'Ada', 'Ada');
    expect(notes).toEqual(['#name after fill: "Ada"']);
  });

  it('compares rows by value', () => {
    const notes: string[] = [];
    checks((text) => notes.push(text)).confirm('rows', [['a', '1']], [['a', '1']]);
    expect(notes).toEqual(['rows: [["a","1"]]']);
  });

  it('throws on any other value, naming both, and notes nothing', () => {
    const notes: string[] = [];
    const { confirm } = checks((text) => notes.push(text));
    expect(() => confirm('#news isChecked', false, true)).toThrow(
      '#news isChecked: false; expected true',
    );
    expect(() => confirm('count', '1', 1)).toThrow('count: "1"; expected 1');
    expect(() => confirm('attribute', undefined, null)).toThrow(
      'attribute: undefined; expected null',
    );
    expect(notes).toEqual([]);
  });
});

describe('paint', () => {
  it('reads the pixel just inside the corner of the box and notes it by target', () => {
    const notes: string[] = [];
    const shot = flat(DONE);
    checks((text) => notes.push(text)).paint(shot, '#save', { x: 15.6, y: 23.4 }, DONE);
    expect(shot.read).toEqual([[20, 27]]);
    expect(notes).toEqual(['after.png pixel (20, 27), inside #save, is rgb(0, 128, 0)']);
  });

  it('allows a channel to be 8 away and no further', () => {
    const { paint } = checks(() => {});
    const box = { x: 0, y: 0 };
    expect(() => paint(flat([8, 120, 0]), '#save', box, DONE)).not.toThrow();
    expect(() => paint(flat([0, 137, 0]), '#save', box, DONE)).toThrow(
      'after.png pixel (4, 4), inside #save, is rgb(0, 137, 0); expected rgb(0, 128, 0) within 8',
    );
    expect(() => paint(flat(IDLE), '#save', box, DONE)).toThrow('expected rgb(0, 128, 0)');
  });

  it('throws for a target that has no box', () => {
    const { paint } = checks(() => {});
    expect(() => paint(flat(DONE), '#concealed', null, DONE)).toThrow(
      '#concealed has no box; it is not rendered',
    );
  });
});
