// What the WebGL cases share: the ANGLE launch arguments and the renderer read, both as SKILL.md
// documents them ("WebGL / GPU caveat"), the discriminator that section describes, and one small
// known draw whose pixels are read back twice (by the page, and from a screenshot).

/** The documented relaunch that reaches the real GPU under WSLg. */
export const ANGLE_ARGS = ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist'];

/** The documented renderer read, as source, so the page runs the recipe's own text. */
export const READ_RENDERER = `() => { const g = document.createElement('canvas').getContext('webgl2');
  const x = g.getExtension('WEBGL_debug_renderer_info');
  return x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'no-debug-renderer-info'; }`;

/** The documented software markers; either one, in any letter case, means the software path. */
export const SOFTWARE_MARKERS = ['SwiftShader', 'llvmpipe'];

/** What the documented read returns when the browser withholds the renderer string. */
const NO_RENDERER_INFO = 'no-debug-renderer-info';

/**
 * The documented discriminator, applied to one renderer string. `software`: a software marker is
 * present, whatever else the string says; a leading `ANGLE (` does not change that. `hardware`:
 * the string names a renderer and holds neither marker, which the skill reads as a real adapter.
 * `unnamed`: there is no renderer string to read, so neither of the other two can be claimed.
 * @param {unknown} renderer
 * @returns {{ kind: 'software', marker: string } | { kind: 'hardware' } | { kind: 'unnamed' }}
 */
export function classifyRenderer(renderer) {
  if (typeof renderer !== 'string') return { kind: 'unnamed' };
  const named = renderer.trim();
  if (named === '' || named === NO_RENDERER_INFO) return { kind: 'unnamed' };
  const marker = SOFTWARE_MARKERS.find((each) => named.toLowerCase().includes(each.toLowerCase()));
  return marker ? { kind: 'software', marker } : { kind: 'hardware' };
}

/**
 * Requires `renderer` to classify as `kind`; resolves to the line a case notes when it does. The
 * failure quotes the raw string, so a software path dressed as `ANGLE (...)` is seen for what it is.
 * @param {unknown} renderer
 * @param {'software' | 'hardware'} kind
 * @returns {string}
 */
export function requireRenderer(renderer, kind) {
  const verdict = classifyRenderer(renderer);
  const found = verdict.kind === 'software' ? `software (marker ${verdict.marker})` : verdict.kind;
  if (verdict.kind === kind) return `discriminator: ${found}`;
  const why =
    kind === 'hardware' && verdict.kind === 'software'
      ? '; a renderer that holds a documented software marker cannot pass the hardware check, ANGLE branding or not'
      : '';
  throw new Error(
    `renderer ${JSON.stringify(renderer)} classifies as ${found}; expected ${kind}${why}`,
  );
}

/** The draw's canvas, and the two colours it leaves: the cleared field and the rectangle on it. */
export const CANVAS = { width: 200, height: 120 };
export const [FIELD, RECTANGLE] = [
  [0, 0, 128],
  [0, 128, 0],
];
/**
 * Where each colour is read, in canvas pixels: the rectangle covers x 50 to 150, y 30 to 90. The
 * draw is symmetric top to bottom, so `readPixels` (origin bottom left) and a screenshot (origin
 * top left) read the same colour at the same coordinates.
 */
export const [IN_FIELD, IN_RECTANGLE] = [
  [10, 10],
  [100, 60],
];
/** How far a channel may be from the expected colour, as in the run's own `expectPixel`. */
const TOLERANCE = 8;

// The page background is magenta, so a canvas that was never drawn (transparent) cannot be taken
// for either colour. The page reports what it saw as `window.drawn`, two frames after the draw.
const PAGE = `data:text/html,${encodeURIComponent(`<!doctype html>
<title>WebGL draw</title>
<style>body { margin: 0; background: rgb(255, 0, 255) } canvas { display: block }</style>
<canvas id="gl" width="${CANVAS.width}" height="${CANVAS.height}"></canvas>
<script>
  const gl = document.getElementById('gl').getContext('webgl2');
  const report = (drawn) =>
    requestAnimationFrame(() => requestAnimationFrame(() => { window.drawn = drawn; }));
  if (!gl) report({ context: false });
  else {
    const shader = (type, source) => {
      const made = gl.createShader(type);
      gl.shaderSource(made, source);
      gl.compileShader(made);
      return made;
    };
    const vertex = shader(gl.VERTEX_SHADER,
      '#version 300 es\\nin vec2 at; void main() { gl_Position = vec4(at, 0.0, 1.0); }');
    const fragment = shader(gl.FRAGMENT_SHADER,
      '#version 300 es\\nprecision mediump float; out vec4 colour;' +
      ' void main() { colour = vec4(${RECTANGLE.map((value) => `${value}.0 / 255.0`).join(', ')}, 1.0); }');
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.useProgram(program);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER,
      new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, 'at');
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);

    gl.clearColor(${FIELD.map((value) => `${value} / 255`).join(', ')}, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    const pixel = ([x, y]) => {
      const rgba = new Uint8Array(4);
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      return [...rgba];
    };
    const [field, rectangle] = [pixel(${JSON.stringify(IN_FIELD)}), pixel(${JSON.stringify(IN_RECTANGLE)})];
    const names = ['INVALID_ENUM', 'INVALID_VALUE', 'INVALID_OPERATION',
      'INVALID_FRAMEBUFFER_OPERATION', 'OUT_OF_MEMORY', 'CONTEXT_LOST_WEBGL'];
    const glErrors = [];
    for (let code = gl.getError(); code !== gl.NO_ERROR && glErrors.length < 8; code = gl.getError())
      glErrors.push(names.find((name) => gl[name] === code) ?? String(code));
    report({
      context: true,
      compiled: gl.getShaderParameter(vertex, gl.COMPILE_STATUS) &&
        gl.getShaderParameter(fragment, gl.COMPILE_STATUS),
      linked: gl.getProgramParameter(program, gl.LINK_STATUS),
      lost: gl.isContextLost(),
      glErrors,
      field,
      rectangle,
    });
  }
</script>`)}`;

/**
 * @typedef {object} Drawn what the page reports about its own draw
 * @property {boolean} context whether `getContext('webgl2')` returned a context
 * @property {boolean} [compiled] both shaders compiled
 * @property {boolean} [linked] the program linked
 * @property {boolean} [lost] the context was lost by the end of the draw
 * @property {string[]} [glErrors] every `gl.getError()` the draw left, by name
 * @property {number[]} [field] `readPixels` at `IN_FIELD`, as `[r, g, b, a]`
 * @property {number[]} [rectangle] `readPixels` at `IN_RECTANGLE`, as `[r, g, b, a]`
 */

/**
 * The reasons the page's own report is not the known draw; an empty list means the page compiled,
 * linked, drew without a GL error on a live context, and read both colours back opaque. The
 * run's error gate sees none of this: the browser reports a GL error as a console warning.
 * @param {Drawn} drawn
 * @returns {string[]}
 */
export function drawProblems(drawn) {
  if (!drawn.context) return ["getContext('webgl2') returned no context"];
  const problems = [];
  if (!drawn.compiled) problems.push('a shader did not compile');
  if (!drawn.linked) problems.push('the program did not link');
  if (drawn.lost) problems.push('the context was lost');
  if (drawn.glErrors?.length) problems.push(`gl.getError(): ${drawn.glErrors.join(', ')}`);
  /** @param {string} label @param {number[] | undefined} read @param {number[]} rgb */
  const requireColour = (label, read, rgb) => {
    // A channel that is missing compares as NaN, which is never within the tolerance.
    const near = [...rgb, 255].every(
      (value, channel) => Math.abs((read?.[channel] ?? Number.NaN) - value) <= TOLERANCE,
    );
    if (!near)
      problems.push(
        `readPixels in the ${label} is rgba(${read?.join(', ')}); expected rgba(${rgb.join(', ')}, 255) within ${TOLERANCE}`,
      );
  };
  requireColour('field', drawn.field, FIELD);
  requireColour('rectangle', drawn.rectangle, RECTANGLE);
  return problems;
}

/**
 * Runs the known draw on the case's page and reads it back: the page's own report must be clean,
 * and a screenshot of the canvas must show both colours where the draw puts them. Then reads the
 * renderer string with the documented snippet. Every value read is noted, so the run output
 * carries the raw string and the pixels, not only `ok`.
 * @param {{ page: any, screenshot: (target: any, name: string) => Promise<{ width: number, height: number, expectPixel: (x: number, y: number, rgb: number[]) => void }>, note: (text: string) => void }} run
 * @returns {Promise<string>} the renderer string, exactly as the browser gave it
 */
export async function drawAndReadRenderer({ page, screenshot, note }) {
  await page.goto(PAGE, { waitUntil: 'load' });
  const drawn = /** @type {Drawn} */ (
    await (await page.waitForFunction('window.drawn')).jsonValue()
  );
  const problems = drawProblems(drawn);
  if (problems.length > 0) throw new Error(`the WebGL draw failed: ${problems.join('; ')}`);
  note(
    `page: shaders compiled, program linked, no gl.getError(), context live; readPixels field rgba(${drawn.field?.join(', ')}), rectangle rgba(${drawn.rectangle?.join(', ')})`,
  );

  const shot = await screenshot(page.locator('#gl'), 'canvas');
  if (shot.width !== CANVAS.width || shot.height !== CANVAS.height)
    throw new Error(
      `the canvas screenshot is ${shot.width}x${shot.height}; the page sizes it ${CANVAS.width}x${CANVAS.height}`,
    );
  shot.expectPixel(IN_FIELD[0], IN_FIELD[1], FIELD);
  shot.expectPixel(IN_RECTANGLE[0], IN_RECTANGLE[1], RECTANGLE);

  const renderer = await page.evaluate(`(${READ_RENDERER})()`);
  note(`UNMASKED_RENDERER_WEBGL: ${JSON.stringify(renderer)}`);
  return renderer;
}
