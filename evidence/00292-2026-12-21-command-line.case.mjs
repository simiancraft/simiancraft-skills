// A probe, not a shipped case: it runs one shipped WebGL case unchanged (its own launch, its own
// run) and, while that case's browser is still up, reads the command lines of the browser's
// processes from /proc, so the arguments the browser was really started with sit beside the
// renderer string it reported. Which shipped case: the SHIPPED variable (webgl-angle by default).
//
// usage (from the root of a checkout, Linux):
//   SHIPPED=webgl-angle   node skills/playwright-harness/smoke/run.mjs <install>/node_modules command-line.case.mjs
//   SHIPPED=webgl-default node skills/playwright-harness/smoke/run.mjs <install>/node_modules command-line.case.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const name = process.env.SHIPPED ?? 'webgl-angle';
const { default: shipped } = await import(
  pathToFileURL(resolve(`skills/playwright-harness/smoke/${name}.case.mjs`)).href
);
const GPU_SWITCH = /^--(use-gl|use-angle|ignore-gpu-blocklist|disable-gpu|headless|enable-unsafe-swiftshader|type)\b/;

/** Every process below this one: [pid, parent pid, argv]. */
function descendants() {
  const all = [];
  for (const pid of readdirSync('/proc').filter((entry) => /^\d+$/.test(entry))) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      // Chromium rewrites its children's command lines as one string with spaces between the arguments.
      const argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split(/[\0 ]/).filter(Boolean);
      all.push([Number(pid), parent, argv]);
    } catch {
      // the process ended while it was being read
    }
  }
  const mine = new Set([process.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, parent] of all)
      if (mine.has(parent) && !mine.has(pid)) {
        mine.add(pid);
        grew = true;
      }
  }
  return all.filter(([pid]) => pid !== process.pid && mine.has(pid));
}

export default {
  launch: shipped.launch,

  async run(context) {
    context.note(`shipped case: ${name}; its launch property: ${JSON.stringify(shipped.launch ?? null)}`);
    await shipped.run(context);
    const processes = descendants().filter(([, , argv]) => /chrom/i.test(argv[0] ?? ''));
    for (const [, , argv] of processes) {
      const type = argv.find((arg) => arg.startsWith('--type='))?.slice(7) ?? 'browser';
      if (type !== 'browser' && type !== 'gpu-process') continue;
      const switches = argv.filter((arg) => GPU_SWITCH.test(arg) && !arg.startsWith('--type='));
      context.note(`/proc command line, ${type} (${argv.length} arguments): ${switches.join(' ') || '(none of the GL switches)'}`);
    }
    context.note(`processes read: ${processes.length}`);
  },
};
