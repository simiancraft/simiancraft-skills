/**
 * Resolves floor blocks that carry no deploySignal and prints the result, so the output at two
 * commits can be compared. Run from the root of a checkout:  bun floor-config-compat.ts
 */
const { resolveFloor } = await import(
  `${process.cwd()}/skills/burn-down-github-issues/lib/floor/config.ts`
);

const blocks: Record<string, unknown> = {
  'the smallest block': { environment: { kind: 'web', baseUrl: 'https://staging.example.com' } },
  'the block references/floor.md documents on main': {
    every: 5,
    drainMinutes: 60,
    forge: true,
    environment: {
      kind: 'web',
      baseUrl: 'https://staging.example.com',
      healthPaths: [
        '/',
        {
          path: '/graphql',
          method: 'POST',
          body: '{"query":"{__typename}"}',
          headers: { 'content-type': 'application/json' },
        },
      ],
      probeTimeoutMs: 10000,
      revisionCommand: 'curl -s https://staging.example.com/version',
      logsCommand: 'your-host logs --tail 200',
      login: {
        url: 'https://staging.example.com/login',
        userEnv: 'FLOOR_USER',
        passwordEnv: 'FLOOR_PASSWORD',
      },
      safeEndpoints: [],
      graceMinutes: 15,
      quietWindows: [{ start: '02:00', end: '02:30' }],
    },
    walks: [
      {
        name: 'search returns records',
        paths: ['src/search/'],
        steps: 'Sign in, search for a term you know has results, and confirm a record renders.',
      },
    ],
  },
  'an ios block with a driver skill': {
    environment: { kind: 'ios', baseUrl: 'https://staging.example.com', driverSkill: 'expo-ios-simulator' },
  },
  'a block with faults: no base URL, a bad cadence, a glob walk path': {
    every: -1,
    environment: { kind: 'web', baseUrl: '' },
    walks: [{ name: 'ui', paths: ['src/**/*.tsx'], steps: 'Look.' }],
  },
};

for (const [name, block] of Object.entries(blocks)) {
  const { floor, faults } = resolveFloor(block);
  console.log(`## ${name}`);
  console.log(JSON.stringify({ floor, faults, environmentKeys: Object.keys(floor.environment) }, null, 2));
}
