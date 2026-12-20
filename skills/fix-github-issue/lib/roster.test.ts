import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSeat, type Seat, seatLabel } from './engines.ts';
import {
  DEFAULT_ROSTER,
  DEFAULT_SEAT,
  expandSpec,
  parseRoster,
  type RoleSpec,
  type RosterEntry,
  resolveSeats,
  seatToEnv,
  tierOf,
} from './roster.ts';

const seat = (spec: string): Seat => parseSeat(spec, 'test');
const everywhere = () => true;
const without =
  (...engines: string[]) =>
  (s: Seat) =>
    !engines.includes(s.engine);

/** The loop's roles, in the order it resolves them, each on the spec given. */
function loopRoles(spec: (role: string) => string): RoleSpec[] {
  return [
    { role: 'appraiser', spec: spec('appraiser'), source: 'seats.appraiser' },
    { role: 'worker', spec: spec('worker'), source: 'seats.worker' },
    { role: 'carver', spec: spec('carver'), source: 'seats.carver' },
    { role: 'callback', spec: spec('callback'), source: 'seats.callback' },
    { role: 'confirmer', spec: spec('confirmer'), source: 'seats.confirmer', checks: ['worker'] },
    {
      role: 'appraisalConfirmer',
      spec: spec('confirmer'),
      source: 'seats.confirmer',
      checks: ['appraiser'],
    },
    { role: 'reviewer', spec: spec('reviewer'), source: 'seats.reviewer', checks: ['worker'] },
    {
      role: 'carveConfirmer',
      spec: spec('carveConfirmer'),
      source: 'seats.carveConfirmer',
      checks: ['carver'],
    },
    { role: 'walker', spec: spec('walker'), source: 'seats.walker', checks: ['worker'] },
  ];
}

const labels = (seats: Record<string, Seat>) =>
  Object.fromEntries(
    Object.entries(seats).map(([role, s]) => [role, s.model ? `${s.engine}:${s.model}` : s.engine]),
  );

describe('parseRoster', () => {
  it('carries the tier, effort, and declared maker of each entry', () => {
    const [agent] = parseRoster(
      [{ seat: 'agy:x', tier: 'premium', effort: 'high', maker: 'acme' }],
      'roster',
    );
    expect(agent).toEqual({
      seat: { engine: 'agy', model: 'x', effort: 'high', maker: 'acme' },
      tier: 'premium',
    });
  });
  it('refuses an entry without a tier or with an unknown engine, naming it', () => {
    expect(() => parseRoster([{ seat: 'claude', tier: '' }], 'roster')).toThrow(
      'roster[0]: every roster agent names its tier',
    );
    expect(() => parseRoster([{ seat: 'nope:x', tier: 't' }], 'roster')).toThrow(
      "roster[0]: unknown engine 'nope'",
    );
  });
  it('reads a tier spec and leaves an explicit seat alone', () => {
    expect(tierOf('tier:premium')).toBe('premium');
    expect(tierOf('codex:gpt-6-astra')).toBeUndefined();
  });
});

describe('resolveSeats', () => {
  const defaults = parseRoster(DEFAULT_ROSTER, 'roster');

  it('seats codex authors and claude checkers from the default roster, as the pinned defaults did', () => {
    const { seats } = resolveSeats(
      loopRoles(() => DEFAULT_SEAT),
      defaults,
      everywhere,
    );
    expect(labels(seats)).toEqual({
      appraiser: 'codex',
      worker: 'codex',
      carver: 'codex',
      callback: 'codex',
      confirmer: 'claude',
      appraisalConfirmer: 'claude',
      reviewer: 'claude',
      carveConfirmer: 'claude',
      walker: 'claude',
    });
  });

  it('runs exactly as before where agy is not installed', () => {
    const { seats } = resolveSeats(
      loopRoles(() => DEFAULT_SEAT),
      defaults,
      without('agy'),
    );
    expect(labels(seats)).toEqual(
      labels(
        resolveSeats(
          loopRoles(() => DEFAULT_SEAT),
          defaults,
          everywhere,
        ).seats,
      ),
    );
  });

  it('seats Gemini where its CLI is installed and another is not', () => {
    const { seats } = resolveSeats(
      loopRoles(() => DEFAULT_SEAT),
      defaults,
      without('codex'),
    );
    expect(seats.worker.engine).toBe('claude');
    expect(seats.reviewer.engine).toBe('agy');
  });

  const tiered = parseRoster(
    [
      { seat: 'codex:gpt-6.3-astra', tier: 'premium' },
      { seat: 'claude:claude-fable-5-2', tier: 'premium' },
      { seat: 'agy:gemini-4-carbon-high', tier: 'premium' },
      { seat: 'claude:claude-opus-5-5', tier: 'workhorse' },
      { seat: 'agy:gemini-4-neon-high', tier: 'workhorse' },
      { seat: 'codex:gpt-6-astra', tier: 'workhorse' },
    ],
    'roster',
  );
  const byRole: Record<string, string> = {
    appraiser: 'workhorse',
    worker: 'premium',
    carver: 'premium',
    callback: 'workhorse',
    confirmer: 'workhorse',
    reviewer: 'premium',
    carveConfirmer: 'premium',
    walker: 'workhorse',
  };

  it('fills each role from its tier and never seats a checker from the maker of the work it checks', () => {
    const { seats } = resolveSeats(
      loopRoles((role) => `tier:${byRole[role]}`),
      tiered,
      everywhere,
    );
    expect(labels(seats)).toEqual({
      appraiser: 'claude:claude-opus-5-5',
      worker: 'codex:gpt-6.3-astra',
      carver: 'codex:gpt-6.3-astra',
      callback: 'claude:claude-opus-5-5',
      // Each confirmation is held to its own author: the worker's closes skip openai, the
      // appraiser's skip anthropic.
      confirmer: 'claude:claude-opus-5-5',
      appraisalConfirmer: 'agy:gemini-4-neon-high',
      reviewer: 'claude:claude-fable-5-2',
      carveConfirmer: 'claude:claude-fable-5-2',
      walker: 'claude:claude-opus-5-5',
    });
  });

  it('seats the same agents every time from the same config', () => {
    const run = () =>
      resolveSeats(
        loopRoles((role) => `tier:${byRole[role]}`),
        tiered,
        everywhere,
      ).picks;
    expect(run()).toEqual(run());
    expect(run()[5]).toBe('appraisalConfirmer agy:gemini-4-neon-high (google, tier workhorse)');
  });

  it('needs only two installed makers for two tiers, since each confirmation skips only its own author', () => {
    const { seats } = resolveSeats(
      loopRoles((role) => `tier:${byRole[role]}`),
      tiered,
      without('agy'),
    );
    expect(labels(seats)).toMatchObject({
      appraiser: 'claude:claude-opus-5-5',
      worker: 'codex:gpt-6.3-astra',
      confirmer: 'claude:claude-opus-5-5',
      appraisalConfirmer: 'codex:gpt-6-astra',
    });
  });

  it('refuses a checking role no installed agent in its tier can fill, naming the role and why', () => {
    const narrow = parseRoster(
      [
        { seat: 'codex:gpt-6.3-astra', tier: 'premium' },
        { seat: 'claude:claude-opus-5-5', tier: 'workhorse' },
        { seat: 'agy:gemini-4-neon-high', tier: 'workhorse' },
      ],
      'roster',
    );
    expect(() =>
      resolveSeats(
        loopRoles((role) => `tier:${byRole[role]}`),
        narrow,
        without('agy'),
      ),
    ).toThrow(
      "seats.confirmer: no agent in tier 'workhorse' can take the appraisalConfirmer seat; it checks appraiser claude:claude-opus-5-5 (anthropic), so it needs a maker other than anthropic; not installed here: agy:gemini-4-neon-high",
    );
  });

  it('refuses a tier the roster does not have, listing the tiers it does', () => {
    expect(() =>
      resolveSeats(
        [{ role: 'worker', spec: 'tier:elite', source: 'seats.worker' }],
        tiered,
        everywhere,
      ),
    ).toThrow(
      "seats.worker: no roster agent is in tier 'elite'; the roster's tiers are premium, workhorse",
    );
  });

  it('takes explicit seats as written and holds them to the same rule', () => {
    const roles: RoleSpec[] = [
      { role: 'worker', spec: 'codex:gpt-6-astra', source: '--worker' },
      {
        role: 'reviewer',
        spec: 'claude:claude-opus-5-5',
        source: '--reviewer',
        checks: ['worker'],
      },
    ];
    expect(labels(resolveSeats(roles, [], everywhere).seats)).toEqual({
      worker: 'codex:gpt-6-astra',
      reviewer: 'claude:claude-opus-5-5',
    });
    const clash: RoleSpec[] = [
      roles[0],
      { role: 'reviewer', spec: 'agy:gpt-6-astra', source: '--reviewer', checks: ['worker'] },
    ];
    expect(() => resolveSeats(clash, [], everywhere)).toThrow(
      'worker and reviewer must come from different makers',
    );
  });

  it('takes a seat another process resolved whole, so its effort and declared maker survive', () => {
    const carver: Seat = {
      engine: 'agy',
      model: 'some-future-model',
      effort: 'high',
      maker: 'acme',
    };
    const { seats } = resolveSeats(
      [
        { role: 'carver', spec: seatToEnv(carver), source: 'LOOP_CARVER' },
        {
          role: 'confirmer',
          spec: seatToEnv({ engine: 'agy', model: 'gemini-4-carbon-high' }),
          source: 'LOOP_CARVE_CONFIRMER',
          checks: ['carver'],
        },
      ],
      [],
      everywhere,
    );
    expect(seats.carver).toEqual(carver);
    // As a bare label its maker would be a guess, so it is refused rather than read as agy's own.
    expect(() =>
      resolveSeats(
        [{ role: 'carver', spec: 'agy:some-future-model', source: 'x' }],
        [],
        everywhere,
      ),
    ).toThrow(/names no model family this registry knows/);
  });

  it('seats a tier checker around an explicit author', () => {
    const { seats } = resolveSeats(
      [
        { role: 'worker', spec: 'claude:claude-fable-5-2', source: '--worker' },
        { role: 'reviewer', spec: 'tier:premium', source: 'seats.reviewer', checks: ['worker'] },
      ],
      tiered,
      everywhere,
    );
    expect(labels(seats).reviewer).toBe('codex:gpt-6.3-astra');
  });
});

describe('a seat named outside its tier', () => {
  const roster = parseRoster(
    [
      { seat: 'agy:alias', tier: 'premium', maker: 'Anthropic' },
      { seat: 'codex', tier: 'premium' },
    ],
    'roster',
  );
  it('keeps the maker its roster entry declares, so naming it directly cannot shed that identity', () => {
    const roles = (reviewer: string): RoleSpec[] => [
      { role: 'worker', spec: 'tier:premium', source: 'seats.worker' },
      { role: 'reviewer', spec: reviewer, source: '--reviewer', checks: ['worker'] },
    ];
    expect(() => resolveSeats(roles('claude:claude-opus-5-5'), roster, everywhere)).toThrow(
      'agy:alias and claude:claude-opus-5-5 are both anthropic',
    );
    expect(() => resolveSeats(roles('agy:alias'), roster, everywhere)).toThrow(
      'worker and reviewer must come from different makers; both are agy:alias',
    );
  });
  it('refuses two entries for one seat that declare different makers, and a maker it would have to guess', () => {
    expect(() =>
      parseRoster(
        [
          { seat: 'agy:alias', tier: 'a', maker: 'acme' },
          { seat: 'agy:alias', tier: 'b', maker: 'other' },
        ],
        'roster',
      ),
    ).toThrow('roster: agy:alias is listed as made by both acme and other');
    expect(() => parseRoster([{ seat: 'agy:alias', tier: 'a' }], 'roster')).toThrow(
      'roster[0]: agy:alias runs through agy',
    );
  });
  it('refuses a serialized seat whose maker contradicts its roster entry, declared or implied', () => {
    const declared = parseRoster(
      [{ seat: 'agy:alias', tier: 'premium', maker: 'anthropic' }],
      'roster',
    );
    expect(() =>
      resolveSeats(
        [
          {
            role: 'worker',
            spec: JSON.stringify({ engine: 'agy', model: 'alias', maker: 'google' }),
            source: 'LOOP_CARVER',
          },
        ],
        declared,
        everywhere,
      ),
    ).toThrow(
      'LOOP_CARVER: agy:alias is listed in the roster as made by anthropic, but this seat says google',
    );
    // The family implies the maker of agy:claude-opus-5-5; the engine implies codex's.
    const implied = parseRoster(
      [
        { seat: 'agy:claude-opus-5-5', tier: 'workhorse' },
        { seat: 'codex', tier: 'premium' },
      ],
      'roster',
    );
    expect(() =>
      resolveSeats(
        [
          {
            role: 'carver',
            spec: JSON.stringify({ engine: 'agy', model: 'claude-opus-5-5', maker: 'google' }),
            source: 'LOOP_CARVER',
          },
        ],
        implied,
        everywhere,
      ),
    ).toThrow(
      'LOOP_CARVER: agy:claude-opus-5-5 is listed in the roster as made by anthropic, but this seat says google',
    );
    expect(() =>
      resolveSeats(
        [
          {
            role: 'carver',
            spec: JSON.stringify({ engine: 'codex', maker: 'acme' }),
            source: 'LOOP_CARVER',
          },
        ],
        implied,
        everywhere,
      ),
    ).toThrow(
      'LOOP_CARVER: codex is listed in the roster as made by openai, but this seat says acme',
    );
  });
  it('keeps the effort a seat was resolved with across the knife boundary, unset included', () => {
    const twoTiers = parseRoster(
      [
        { seat: 'claude:claude-opus-5-5', tier: 'workhorse', effort: 'low' },
        { seat: 'claude:claude-opus-5-5', tier: 'premium' },
        { seat: 'codex', tier: 'premium' },
      ],
      'roster',
    );
    const parent = resolveSeats(
      [{ role: 'carver', spec: 'tier:premium', source: 'seats.carver' }],
      twoTiers,
      everywhere,
    ).seats.carver as Seat;
    expect(parent.effort).toBeUndefined();
    const child = resolveSeats(
      [{ role: 'carver', spec: seatToEnv(parent), source: 'LOOP_CARVER' }],
      twoTiers,
      everywhere,
    ).seats.carver;
    expect(child?.effort).toBeUndefined();
    expect(child && seatLabel(child)).toBe('claude:claude-opus-5-5');
  });
  it('carries the effort of the roster entry an explicit seat names, unless the seat sets its own', () => {
    const tuned = parseRoster(
      [{ seat: 'claude:claude-fable-5-2', tier: 'premium', effort: 'high' }],
      'roster',
    );
    expect(
      resolveSeats(
        [{ role: 'reviewer', spec: 'claude:claude-fable-5-2', source: '--reviewer' }],
        tuned,
        everywhere,
      ).seats.reviewer?.effort,
    ).toBe('high');
    expect(
      resolveSeats(
        [
          {
            role: 'reviewer',
            spec: JSON.stringify({ engine: 'claude', model: 'claude-fable-5-2', effort: 'low' }),
            source: '--reviewer',
          },
        ],
        tuned,
        everywhere,
      ).seats.reviewer?.effort,
    ).toBe('low');
  });
  it('must be installed', () => {
    expect(() =>
      resolveSeats([{ role: 'worker', spec: 'agy', source: '--worker' }], [], without('agy')),
    ).toThrow("--worker: the worker seat agy cannot run here; 'agy' is not installed");
  });
  it("expands a panel spec to its tier's agents in roster order, or to the one explicit seat", () => {
    expect(
      expandSpec('tier:premium', roster, 'panel.seats[0]').map((s) => s.model ?? s.engine),
    ).toEqual(['alias', 'codex']);
    expect(expandSpec('agy:alias', roster, 'panel.seats[1]')).toEqual([
      { engine: 'agy', model: 'alias', maker: 'anthropic' },
    ]);
    expect(() => expandSpec('tier:cheap', roster, 'panel.seats[2]')).toThrow(
      "panel.seats[2]: no roster agent is in tier 'cheap'",
    );
  });
});

describe("the adopting guide's two-tier example", () => {
  const doc = readFileSync(
    join(import.meta.dir, '..', '..', 'burn-down-github-issues', 'references', 'adopting.md'),
    'utf8',
  );
  const example = (key: string): unknown => {
    const match = doc.match(new RegExp(`^\\s*// ${key}: ([[{].*[\\]}]),$`, 'm'));
    if (!match) throw new Error(`adopting.md has no ${key} example`);
    return new Function(`return ${match[1]}`)();
  };
  const roster = parseRoster(example('roster') as RosterEntry[], 'roster');
  const seats = example('seats') as Record<string, string>;
  // The loop's own fallbacks: the carver takes the worker's spec, the carve confirmer the confirmer's.
  const spec = (role: string) =>
    seats[role] ?? (role === 'carver' ? seats.worker : seats.confirmer);
  it('seats every role with every CLI installed', () => {
    expect(labels(resolveSeats(loopRoles(spec), roster, everywhere).seats)).toEqual({
      appraiser: 'agy',
      worker: 'codex:<model>',
      carver: 'codex:<model>',
      callback: 'agy',
      confirmer: 'agy',
      appraisalConfirmer: 'codex:<smaller model>',
      reviewer: 'claude:<model>',
      carveConfirmer: 'claude:<model>',
      walker: 'agy',
    });
  });
  it('still seats every role without agy', () => {
    expect(labels(resolveSeats(loopRoles(spec), roster, without('agy')).seats)).toEqual({
      appraiser: 'codex:<smaller model>',
      worker: 'codex:<model>',
      carver: 'codex:<model>',
      callback: 'codex:<smaller model>',
      confirmer: 'claude:<smaller model>',
      appraisalConfirmer: 'claude:<smaller model>',
      reviewer: 'claude:<model>',
      carveConfirmer: 'claude:<model>',
      walker: 'claude:<smaller model>',
    });
  });
});
