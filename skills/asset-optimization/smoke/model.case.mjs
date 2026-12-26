// Model: the cookbook's `gltf-transform optimize` recipe (Draco geometry, WebP textures) on the
// torus knot fixture. The output is validated, then loaded: its Draco geometry and its WebP texture
// are decoded back into a plain GLB, which is validated in turn and compared with the source.

import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const OPTIMIZE = 'Optimize a GLB, geometry and textures (lossy)';
const VALIDATE = 'Validate a GLB against the glTF spec (no change)';
const LOAD = 'Load test a compressed GLB by decoding it (no change to IN)';
/** What the recipe's `--compress draco --texture-compress webp` must leave in the output. */
const COMPRESSED = ['KHR_draco_mesh_compression', 'EXT_texture_webp'];
/** The plain GLB the load test writes in scratch. */
const LOADED = 'torus-knot.loaded.glb';

/**
 * What gltf_validator reported for a GLB. It writes `<asset>.report.json` beside the asset.
 * @param {string} file a GLB the validator has just been run on
 * @returns {{ issues: string, extensions: string[], vertices: number, triangles: number, images: string[] }}
 *   the error and warning counts, the extensions the file uses, its vertex and triangle counts,
 *   and each image as `<mime type> <width>x<height>`
 */
function reportOf(file) {
  const path = `${file}.report.json`;
  if (!existsSync(path)) throw new Error(`gltf_validator wrote no report for ${basename(file)}`);
  const { issues, info } = JSON.parse(readFileSync(path, 'utf8'));
  return {
    issues: `${issues.numErrors} errors, ${issues.numWarnings} warnings`,
    extensions: info.extensionsUsed ?? [],
    vertices: info.totalVertexCount ?? 0,
    triangles: info.totalTriangleCount ?? 0,
    images: (info.resources ?? [])
      .filter((resource) => resource.image)
      .map(({ mimeType, image }) => `${mimeType} ${image.width}x${image.height}`),
  };
}

/** @type {import('./kit.mjs').SmokeCase} */
export default {
  kind: 'model',
  source: 'fixtures/torus-knot.glb',
  output: 'torus-knot.opt.glb',
  tools: [
    { name: 'gltf-transform', probe: ['--version'], install: '`npm i -g @gltf-transform/cli`' },
    {
      // gltf_validator has no version flag and exits 1 without an input, so a shell reads the
      // version from the first line of its usage; the probe exits 1 when the binary is missing.
      name: 'sh',
      probe: [
        '-c',
        "gltf_validator 2>&1 | sed -n 's/^glTF 2.0 Validator, version /gltf_validator /p' | grep .",
      ],
      pick: /gltf_validator \S+/,
      install: 'the `gltf_validator` release binary from github.com/KhronosGroup/glTF-Validator',
    },
  ],

  run({ recipe, sh, source, output }) {
    const [command] = recipe(OPTIMIZE).blocks.sh ?? [];
    if (!command) throw new Error(`"${OPTIMIZE}" needs an sh block`);
    sh(command, { 'IN.glb': source, 'OUT.glb': output });
  },

  decode({ recipe, sh, source, output, scratch }) {
    const [validate] = recipe(VALIDATE).blocks.sh ?? [];
    const [load] = recipe(LOAD).blocks.sh ?? [];
    if (!validate) throw new Error(`"${VALIDATE}" needs an sh block`);
    if (!load) throw new Error(`"${LOAD}" needs an sh block`);
    /** Runs the validator, which exits non-zero on any error, and reads its report. */
    const validated = (/** @type {string} */ file) => {
      sh(validate, { 'IN.glb': file });
      return reportOf(file);
    };
    const count = (/** @type {number} */ n) => n.toLocaleString('en-US');

    const wanted = validated(source);
    const shipped = validated(output);
    // The validator cannot look inside Draco data, so its verdict on the output says nothing of
    // the geometry. It does say whether the recipe's two settings were applied at all.
    const unused = COMPRESSED.filter((extension) => !shipped.extensions.includes(extension));
    if (unused.length > 0)
      throw new Error(
        `the output does not use ${unused.join(' or ')}; the recipe's compression was not applied`,
      );

    // The load: gltf-transform reads the output through its Draco decoder, decodes each WebP
    // texture to PNG, and writes what it read as a plain GLB. A payload that does not decode
    // fails the command.
    const loaded = join(scratch, LOADED);
    sh(load, { 'IN.glb': output, 'OUT.glb': loaded });
    const decoded = validated(loaded);
    if (decoded.extensions.length > 0)
      throw new Error(`the loaded GLB still needs ${decoded.extensions.join(' and ')} decoded`);
    if (decoded.vertices === 0 || decoded.triangles === 0)
      throw new Error(
        `the output decoded to ${count(decoded.vertices)} vertices and ${count(decoded.triangles)} triangles`,
      );
    if (decoded.triangles > wanted.triangles)
      throw new Error(
        `the output decoded to ${count(decoded.triangles)} triangles and the source has ${count(wanted.triangles)}`,
      );
    if (decoded.images.join(', ') !== wanted.images.join(', '))
      throw new Error(
        `the output's textures decoded to [${decoded.images.join(', ')}] and the source has [${wanted.images.join(', ')}]`,
      );
    const textures = decoded.images.map((image) => image.split(' ')[1]).join(' and ');
    return (
      `yes: the output validates (${shipped.issues}); its Draco geometry and WebP texture decode to a plain GLB ` +
      `that validates (${decoded.issues}), with ${count(decoded.vertices)} vertices, ` +
      `${count(decoded.triangles)} of the source's ${count(wanted.triangles)} triangles, and the ${textures} texture`
    );
  },

  row: ({ measured, decoded }) => ({
    Source:
      'generated torus knot: 1,261 vertices and 2,304 triangles as float32 attributes, one 128x128 PNG base color texture ([`fixtures/torus-knot.glb`](../../fixtures/torus-knot.glb))',
    'Tool + settings': '`gltf-transform optimize --compress draco --texture-compress webp`',
    'Loads?': decoded,
    Notes: `${measured}; lossy: Draco quantizes the geometry and WebP re-encodes the texture`,
  }),
};
