import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  ANGLE_ARGS,
  classifyRenderer,
  drawProblems,
  FIELD,
  READ_RENDERER,
  RECTANGLE,
  requireRenderer,
  SOFTWARE_MARKERS,
} from './webgl.mjs';

// The two strings one GPU host gave: the default launch, and the documented ANGLE relaunch.
const SWIFTSHADER =
  'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)';
const NVIDIA =
  'ANGLE (NVIDIA Corporation, NVIDIA RTX PRO 6000 Blackwell Workstation Edition/PCIe/SSE2, OpenGL ES 3.2)';

/** A page report of the known draw, clean unless `over` says otherwise. */
function drawn(over: object = {}) {
  return {
    context: true,
    compiled: true,
    linked: true,
    lost: false,
    glErrors: [],
    field: [...FIELD, 255],
    rectangle: [...RECTANGLE, 255],
    ...over,
  };
}

describe('classifyRenderer', () => {
  it('classifies both observed strings, which open the same way', () => {
    expect(SWIFTSHADER.startsWith('ANGLE (')).toBe(true);
    expect(NVIDIA.startsWith('ANGLE (')).toBe(true);
    expect(classifyRenderer(SWIFTSHADER)).toEqual({ kind: 'software', marker: 'SwiftShader' });
    expect(classifyRenderer(NVIDIA)).toEqual({ kind: 'hardware' });
  });

  it('classifies the two examples the skill gives', () => {
    expect(classifyRenderer('ANGLE (Google, Vulkan ... SwiftShader driver)').kind).toBe('software');
    expect(classifyRenderer('ANGLE (Intel..., D3D12 (Intel(R) UHD Graphics 770), ...)').kind).toBe(
      'hardware',
    );
  });

  it('finds llvmpipe, wrapped in ANGLE or not', () => {
    const wrapped = 'ANGLE (Mesa, llvmpipe (LLVM 19.1.1, 256 bits), OpenGL 4.5)';
    expect(classifyRenderer(wrapped)).toEqual({ kind: 'software', marker: 'llvmpipe' });
    expect(classifyRenderer('llvmpipe (LLVM 19.1.1, 256 bits)').kind).toBe('software');
  });

  it('reads the markers in any letter case', () => {
    expect(classifyRenderer('Google SWIFTSHADER')).toEqual({
      kind: 'software',
      marker: 'SwiftShader',
    });
    expect(classifyRenderer('Mesa LLVMpipe')).toEqual({ kind: 'software', marker: 'llvmpipe' });
  });

  it('claims neither path when there is no renderer string', () => {
    for (const none of ['no-debug-renderer-info', '', '   ', null, undefined, 0])
      expect(classifyRenderer(none)).toEqual({ kind: 'unnamed' });
  });
});

describe('requireRenderer', () => {
  it('resolves to the classification when it is the required one', () => {
    expect(requireRenderer(SWIFTSHADER, 'software')).toBe(
      'discriminator: software (marker SwiftShader)',
    );
    expect(requireRenderer(NVIDIA, 'hardware')).toBe('discriminator: hardware');
  });

  it('refuses a software renderer as hardware, quoting the raw string', () => {
    expect(() => requireRenderer(SWIFTSHADER, 'hardware')).toThrow(
      `renderer "${SWIFTSHADER}" classifies as software (marker SwiftShader); expected hardware; a renderer that holds a documented software marker cannot pass the hardware check, ANGLE branding or not`,
    );
  });

  it('refuses a real adapter as software', () => {
    expect(() => requireRenderer(NVIDIA, 'software')).toThrow(
      `renderer "${NVIDIA}" classifies as hardware; expected software`,
    );
  });

  it('refuses a missing renderer string as either', () => {
    expect(() => requireRenderer('no-debug-renderer-info', 'hardware')).toThrow(
      'renderer "no-debug-renderer-info" classifies as unnamed; expected hardware',
    );
    expect(() => requireRenderer(undefined, 'software')).toThrow(
      'renderer undefined classifies as unnamed; expected software',
    );
  });
});

describe('drawProblems', () => {
  it('finds none in a clean report', () => {
    expect(drawProblems(drawn())).toEqual([]);
  });

  it('allows a channel to be 8 away and no further', () => {
    expect(drawProblems(drawn({ rectangle: [8, 120, 0, 255] }))).toEqual([]);
    expect(drawProblems(drawn({ rectangle: [0, 137, 0, 255] }))).toEqual([
      'readPixels in the rectangle is rgba(0, 137, 0, 255); expected rgba(0, 128, 0, 255) within 8',
    ]);
  });

  it('reports a page with no WebGL2 context, and nothing it could not have reached', () => {
    expect(drawProblems({ context: false })).toEqual(["getContext('webgl2') returned no context"]);
  });

  it('reports a canvas that was never drawn', () => {
    const blank = [0, 0, 0, 0];
    expect(drawProblems(drawn({ field: blank, rectangle: blank }))).toEqual([
      'readPixels in the field is rgba(0, 0, 0, 0); expected rgba(0, 0, 128, 255) within 8',
      'readPixels in the rectangle is rgba(0, 0, 0, 0); expected rgba(0, 128, 0, 255) within 8',
    ]);
  });

  it('reports a cleared canvas whose rectangle was not drawn', () => {
    expect(drawProblems(drawn({ rectangle: [...FIELD, 255] }))).toEqual([
      'readPixels in the rectangle is rgba(0, 0, 128, 255); expected rgba(0, 128, 0, 255) within 8',
    ]);
  });

  it('reports a missing read', () => {
    expect(drawProblems(drawn({ field: undefined }))).toEqual([
      'readPixels in the field is rgba(undefined); expected rgba(0, 0, 128, 255) within 8',
    ]);
  });

  it('reports every failed step of the draw', () => {
    const failed = drawn({
      compiled: false,
      linked: false,
      lost: true,
      glErrors: ['INVALID_OPERATION', 'CONTEXT_LOST_WEBGL'],
    });
    expect(drawProblems(failed)).toEqual([
      'a shader did not compile',
      'the program did not link',
      'the context was lost',
      'gl.getError(): INVALID_OPERATION, CONTEXT_LOST_WEBGL',
    ]);
  });
});

describe('the documented recipe', () => {
  // The cases run these as SKILL.md writes them; if the skill's text changes, this says so.
  const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');

  it('is where the launch arguments come from', () => {
    const written = ANGLE_ARGS.map((arg) => `'${arg}'`).join(', ');
    expect(skill).toContain(`chromium.launch({ headless: true, args: [${written}] })`);
  });

  it('is where the renderer read comes from', () => {
    expect(skill).toContain(`await page.evaluate(${READ_RENDERER.replace(/\s+/g, ' ')});`);
  });

  it('names every software marker', () => {
    for (const marker of SOFTWARE_MARKERS) expect(skill).toContain(`\`${marker}\``);
  });
});
