import { describe, expect, it } from 'bun:test';
import { frameOf } from './frames.mjs';
import { ballAngles, checkEvenlySpaced, ORBIT, turns } from './orbit.mjs';

// The fixture at a quarter of its size: a 240 by 135 frame, the ball 10 px in radius.
const [WIDTH, HEIGHT, SCALE] = [240, 135, 0.25];

/**
 * The fixture's frame with the ball `degrees` round its orbit; `radius` and `orbit` are in canvas
 * pixels, and `ball` paints it, so a test can draw a ball the fixture never would.
 */
function frameAt(degrees: number, { radius = 40, orbit = ORBIT, ball = [255, 200, 0] } = {}) {
  const angle = (degrees * Math.PI) / 180;
  const [cx, cy] = [
    (WIDTH - 1) / 2 + orbit * SCALE * Math.cos(angle),
    (HEIGHT - 1) / 2 + orbit * SCALE * Math.sin(angle),
  ];
  const rgb = Buffer.alloc(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++)
      rgb.set(
        Math.hypot(x - cx, y - cy) <= radius * SCALE ? ball : [60, 30, 100],
        (y * WIDTH + x) * 3,
      );
  return frameOf(WIDTH, HEIGHT, rgb);
}

describe('ballAngles', () => {
  it('reads the angle of the ball about the centre of each image', () => {
    const angles = ballAngles([frameAt(0), frameAt(90), frameAt(-135)], 'frame');
    expect(angles[0]).toBeCloseTo(0, 0);
    expect(angles[1]).toBeCloseTo(90, 0);
    expect(angles[2]).toBeCloseTo(-135, 0);
  });

  it('refuses an image with no ball, naming it', () => {
    expect(() =>
      ballAngles([frameAt(0), frameAt(0, { ball: [200, 150, 60] })], 'gif frame'),
    ).toThrow('gif frame 1 holds no ball');
  });

  it('refuses a ball of the wrong size, and one off its orbit', () => {
    expect(() => ballAngles([frameAt(0, { radius: 30 })], 'frame')).toThrow(
      /frame 0: the ball covers \d+ px at 1[78]\d\.\d px from the centre; the fixture draws 5027 px at 180/,
    );
    expect(() => ballAngles([frameAt(0, { orbit: 150 })], 'frame')).toThrow(
      /frame 0: the ball covers \d+ px at 1[45]\d\.\d px from the centre/,
    );
  });
});

describe('turns', () => {
  it('measures each turn the short way round, across the half-turn seam', () => {
    expect(turns([170, -170, -150], false)).toEqual([20, 20]);
    expect(turns([-170, 170], false)).toEqual([-20]);
  });

  it('adds the turn from the last angle back to the first when asked to wrap', () => {
    expect(turns([0, 120, -120], true)).toEqual([120, 120, 120]);
    expect(turns([0, 120, -120], false)).toEqual([120, 120]);
  });
});

describe('checkEvenlySpaced', () => {
  const quarters = [0, 90, 180, 270].map((degrees) => frameAt(degrees));

  it('passes one whole period in equal steps, and notes the turns it measured', () => {
    const notes: string[] = [];
    checkEvenlySpaced(quarters, 'frame', 90, (text) => notes.push(text));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(
      /^frames: 4, the ball turns \d+\.\d\d to \d+\.\d\d degrees between each pair, wrap included \(one step is 90\)$/,
    );
  });

  it('refuses frames dropped unevenly, as a frame rate cut without a recapture leaves them', () => {
    const dropped = [0, 90, 225].map((degrees) => frameAt(degrees));
    expect(() => checkEvenlySpaced(dropped, 'frame', 120, () => {})).toThrow(
      /frames are not evenly spaced: turns of \d+\.\d\d to \d+\.\d\d degrees, expected 120/,
    );
  });

  it('refuses a loop cut short of its period, whose wrap jumps', () => {
    const half = [0, 90, 180].map((degrees) => frameAt(degrees));
    expect(() => checkEvenlySpaced(half, 'frame', 90, () => {})).toThrow(
      'frames are not evenly spaced',
    );
  });
});
