// The shipped discriminator applied to a table of renderer strings: the ones browsers on this
// host returned (each is in a stored transcript), the two examples SKILL.md gives, strings with no
// renderer name, and software renderers that go by a name other than the two documented markers.
// For each it prints classifyRenderer's answer and whether requireRenderer(..., 'hardware')
// accepts it. Nothing is launched. usage (from the root of a checkout): node classifier-table.mjs
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { classifyRenderer, requireRenderer, SOFTWARE_MARKERS } = await import(
  pathToFileURL(resolve('skills/playwright-harness/smoke/webgl.mjs')).href
);
// [where the string is from, the string]
const rows = [
  ['observed: default launch', 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)'],
  ['observed: ANGLE arguments, GPU reached', 'ANGLE (NVIDIA Corporation, NVIDIA RTX PRO 6000 Blackwell Workstation Edition/PCIe/SSE2, OpenGL ES 3.2)'],
  ['observed: ANGLE arguments, EGL pointed at Mesa', 'ANGLE (Mesa, llvmpipe (LLVM 22.1.2 256 bits), OpenGL ES 3.2)'],
  ['observed: --use-angle=vulkan with the lavapipe driver', 'ANGLE (Mesa, Vulkan 1.4.354 (llvmpipe (LLVM 22.1.2 256 bits) (0x00000000)), llvmpipe)'],
  ['SKILL.md example, software', 'ANGLE (Google, Vulkan ... SwiftShader driver)'],
  ['SKILL.md example, hardware', 'ANGLE (Intel..., D3D12 (Intel(R) UHD Graphics 770), ...)'],
  ['no string: what the documented read returns without the extension', 'no-debug-renderer-info'],
  ['no string: empty', ''],
  ['no string: not a string', null],
  ['software under another name (not observed here): Mesa softpipe', 'ANGLE (Mesa, softpipe, OpenGL 4.5)'],
  ['software under another name (not observed here): Windows WARP', 'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['software under another name (not observed here): Apple', 'Apple Software Renderer'],
  ['a string that only says ANGLE', 'ANGLE (Unknown, Unknown, OpenGL ES 3.0)'],
];
console.log(`head: ${execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim()}; node ${process.version}`);
console.log(`markers: ${JSON.stringify(SOFTWARE_MARKERS)}\n`);
for (const [from, renderer] of rows) {
  const verdict = classifyRenderer(renderer);
  let asHardware;
  try {
    asHardware = `accepted ("${requireRenderer(renderer, 'hardware')}")`;
  } catch (error) {
    asHardware = `refused (${error.message.split('; ').slice(1).join('; ')})`;
  }
  console.log(`${from}\n   string: ${JSON.stringify(renderer)}`);
  console.log(`   opens "ANGLE (": ${typeof renderer === 'string' && renderer.startsWith('ANGLE (')}`);
  console.log(`   classifyRenderer: ${JSON.stringify(verdict)}\n   requireRenderer(string, 'hardware'): ${asHardware}\n`);
}
