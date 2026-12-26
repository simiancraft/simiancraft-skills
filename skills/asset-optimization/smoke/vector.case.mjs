// Vector: the conservative SVGO multipass recipe on the flat icon fixture, with the cookbook's own
// config; then the output must still carry the fixture's viewBox, and both SVGs are rendered by
// resvg and the renders compared pixel for pixel.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MINIFY = 'Minify an SVG (render-preserving)';
const RENDER = 'Render an SVG to PNG for a regression check (no change to SVG)';
/** The comparison the cookbook names as the Validate step: it exits 0 only when no pixel differs. */
const COMPARE = 'compare -metric AE before.png after.png diff.png';

/**
 * The numbers of the root element's `viewBox`, or undefined when it has none. The renders cannot
 * show a lost viewBox: resvg draws each file at its own width and height, where the fixture's
 * viewBox maps one to one.
 * @param {string} file an SVG
 * @returns {string | undefined} the four numbers, separated by single spaces
 */
function viewBoxOf(file) {
  const root = /<svg[\s>][^>]*/.exec(readFileSync(file, 'utf8'))?.[0] ?? '';
  const value = /\sviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(root);
  if (!value) return undefined;
  return (value[1] ?? value[2] ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number)
    .join(' ');
}

/** @type {import('./kit.mjs').SmokeCase} */
export default {
  kind: 'vector',
  source: 'fixtures/flat-icon.svg',
  output: 'flat-icon.min.svg',
  tools: [
    { name: 'svgo', probe: ['--version'], install: '`npm i -g svgo`' },
    {
      name: 'resvg',
      probe: ['--version'],
      install: '`cargo install resvg`, or a release binary from github.com/linebender/resvg',
    },
    {
      name: 'compare',
      probe: ['-version'],
      pick: /ImageMagick [\w.-]+/,
      install: 'ImageMagick (`apt install imagemagick`, `brew install imagemagick`)',
    },
  ],

  run({ recipe, sh, source, output, scratch }) {
    const minify = recipe(MINIFY);
    const [command] = minify.blocks.sh ?? [];
    const [config] = minify.blocks.js ?? [];
    if (!command || !config) throw new Error(`"${MINIFY}" needs an sh block and a js config block`);
    writeFileSync(join(scratch, 'svgo.config.mjs'), config);
    const { stdout, stderr } = sh(command, { 'IN.svg': source, 'OUT.svg': output });
    // SVGO exits 0 on a config it only half understands; an override it ignores is a stale recipe.
    const ignored = /You are trying to configure .*/.exec(`${stdout}\n${stderr}`);
    if (ignored) throw new Error(`svgo ignored part of the cookbook's config: ${ignored[0]}`);
  },

  decode({ recipe, sh, source, output }) {
    const render = recipe(RENDER);
    const [command] = render.blocks.sh ?? [];
    if (!command) throw new Error(`"${RENDER}" needs an sh block`);
    if (!render.text.includes(COMPARE))
      throw new Error(`"${RENDER}" no longer names the comparison this case runs: ${COMPARE}`);
    // procedure.md, "Protect rendering": keep the viewBox. Without it the SVG no longer scales.
    const [kept, wanted] = [viewBoxOf(output), viewBoxOf(source)];
    if (!wanted) throw new Error('the fixture has no viewBox for the output to keep');
    if (kept !== wanted)
      throw new Error(
        `the output ${kept ? `has viewBox "${kept}"` : 'has no viewBox'} and the source has "${wanted}"; ` +
          'the recipe must keep it (svgo 3 needs `removeViewBox: false` in the config)',
      );
    sh(command, { 'IN.svg': source, 'OUT.png': 'before.png' });
    sh(command, { 'IN.svg': output, 'OUT.png': 'after.png' });
    // compare exits 1 when the renders differ and 2 when it cannot read one; AE goes to stderr.
    const compared = sh(COMPARE, {}, { allow: [1] });
    const differing = compared.stderr.trim().split(/\s+/)[0];
    if (compared.status !== 0)
      throw new Error(`the renders differ: ${COMPARE} counted ${differing} differing pixels`);
    return `resvg renders of source and output are pixel-identical (\`compare -metric AE\`: ${differing})`;
  },

  row: ({ measured, decoded }) => ({
    Source:
      'flat icon, hand-written in the shape of an Inkscape export ([`fixtures/flat-icon.svg`](../../fixtures/flat-icon.svg))',
    'Tool + settings':
      '`svgo --multipass --config svgo.config.mjs`, config with `cleanupIds: false`',
    Notes: `${measured}; ${decoded}`,
  }),
};
