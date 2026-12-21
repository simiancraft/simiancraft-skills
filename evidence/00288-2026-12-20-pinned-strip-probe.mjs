// Reads one strip screenshot (twelve frames, each above its mask) with the kit of the checkout it
// is started from, unmodified and under a table of changes to the picture, and prints what the
// kit's motion check says for each. The same file runs at a commit whose kit has no slip read:
// the slip column then prints n/a and the limits are the five that commit's case held.
// usage (from the root of a checkout): node pinned-strip-probe.mjs <strip.png>
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const at = (path) => pathToFileURL(resolve(path)).href;
const kit = await import(at('skills/playwright-camera-mask-testing/smoke/kit.mjs'));
const { decodePng } = await import(at('skills/playwright-harness/smoke/kit.mjs'));
const { readStrip, motionFaults, TILE_WIDTH, TILES } = kit;
const limits = kit.MOTION_LIMITS ?? { travel: 20, interior: 0.97, edge: 0.2, flicker: 0.08, crawl: 0.08 };

const bytes = readFileSync(process.argv[2]);
const live = decodePng(bytes);
const tileHeight = live.height / 2;
console.log(`strip: ${live.width}x${live.height}, ${bytes.length} bytes, sha256 ${createHash('sha256').update(bytes).digest('hex')}`);
console.log(`kit exports: outlineChange ${typeof kit.outlineChange}, MOTION_LIMITS ${typeof kit.MOTION_LIMITS}`);
console.log(`limits: ${JSON.stringify(limits)}`);

/**
 * The strip with, per tile: the mask drawn `dx` px to the right, and the frame and the mask both
 * drawn `down` px lower (a subject that moved vertically with its mask). What slides in is ground
 * colour in the frame and black in the mask.
 */
const changed = (change) => ({
  ...live,
  pixel(x, y) {
    const tile = Math.floor(x / TILE_WIDTH);
    const { dx = 0, down = 0, empty = false } = change(tile);
    const inMask = y >= tileHeight;
    const row = (inMask ? y - tileHeight : y) - down;
    const column = (x % TILE_WIDTH) - (inMask ? dx : 0);
    const inside = row >= 0 && row < tileHeight && column >= 0 && column < TILE_WIDTH;
    if (inMask && empty) return [0, 0, 0, 255];
    if (!inside) return inMask ? [0, 0, 0, 255] : [205, 208, 212, 255];
    return live.pixel(tile * TILE_WIDTH + column, row + (inMask ? tileHeight : 0));
  },
});

const turns = (n) => (tile) => ({ dx: tile % 2 === 0 ? n : -n });
const rows = [
  ['P0', 'the strip as it is', () => ({})],
  ['P1', 'masks 2 px right on even tiles, 2 px left on odd tiles', turns(2)],
  ['P2', 'masks 1 px right on even tiles, 1 px left on odd tiles', turns(1)],
  ['P3', 'masks 3 px right on even tiles, 3 px left on odd tiles', turns(3)],
  ['P4', 'masks 2 px right on odd tiles only', (tile) => ({ dx: tile % 2 ? 2 : 0 })],
  ['P5', 'masks 4 px right on odd tiles only', (tile) => ({ dx: tile % 2 ? 4 : 0 })],
  ['P6', 'masks 2 px right on every tile (steady)', () => ({ dx: 2 })],
  ['P7', 'masks 4 px right on every tile (steady)', () => ({ dx: 4 })],
  ['P8', 'frame and mask together 1 px lower on odd tiles (the subject bobs, the mask follows)', (tile) => ({ down: tile % 2 ? 1 : 0 })],
  ['P9', 'frame and mask together 2 px lower on odd tiles', (tile) => ({ down: tile % 2 ? 2 : 0 })],
  ['P10', 'frame and mask together 4 px lower on odd tiles', (tile) => ({ down: tile % 2 ? 4 : 0 })],
  ['P11', 'the mask of tile 5 is empty', (tile) => ({ empty: tile === 5 })],
  ['P12', 'frame and mask together 8 px lower on odd tiles', (tile) => ({ down: tile % 2 ? 8 : 0 })],
];

const pct = (value) => `${(value * 100).toFixed(1)}`;
for (const [id, what, change] of rows) {
  const frames = readStrip(changed(change), 3);
  const faults = motionFaults(frames, limits);
  const slips = frames.map((frame) => frame.slip);
  const hasSlip = slips.every((slip) => typeof slip === 'number');
  const kinds = { slips: 0, edgeMoves: 0, flicker: 0, other: 0 };
  for (const fault of faults) {
    if (fault.includes('slips over')) kinds.slips += 1;
    else if (fault.includes('the edge moves')) kinds.edgeMoves += 1;
    else if (fault.includes('flicker')) kinds.flicker += 1;
    else kinds.other += 1;
  }
  console.log(`\n${id}: ${what}`);
  console.log(`   edge %: ${frames.map((frame) => pct(frame.edge)).join(' ')}`);
  console.log(`   slip %: ${hasSlip ? slips.map(pct).join(' ') : 'n/a (this kit reads no slip)'}`);
  if (hasSlip) {
    const pairs = slips.slice(1);
    const over = pairs.filter((slip) => slip > limits.slip).length;
    console.log(`   slip over the ${TILES - 1} pairs: ${pct(Math.min(...pairs))} to ${pct(Math.max(...pairs))}; ${over} of ${pairs.length} over the limit ${pct(limits.slip)}`);
  }
  console.log(`   returned ${faults.length} faults: ${kinds.slips} slip, ${kinds.edgeMoves} edge moves, ${kinds.flicker} flicker, ${kinds.other} other`);
  if (faults.length > 0) console.log(`   first: ${faults[0]}`);
}
