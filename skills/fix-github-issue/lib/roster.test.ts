import { describe, expect, it } from 'bun:test';
import { parseSeat, type Seat } from './engines.ts';
import { DEFAULT_ROSTER, DEFAULT_SEAT, parseRoster, type RoleSpec, resolveSeats, seatToEnv, tierOf } from './roster.ts';

const seat = (spec: string): Seat => parseSeat(spec, 'test');
const everywhere = () => true;
const without = (...engines: string[]) => (s: Seat) => !engines.includes(s.engine);

/** The loop's roles, in the order it resolves them, each on the spec given. */
function loopRoles(spec: (role: string) => string): RoleSpec[] {
  return [
    { role: 'appraiser', spec: spec('appraiser'), source: 'seats.appraiser' },
    { role: 'worker', spec: spec('worker'), source: 'seats.worker' },
    { role: 'carver', spec: spec('carver'), source: 'seats.carver' },
    { role: 'callback', spec: spec('callback'), source: 'seats.callback' },
    { role: 'confirmer', spec: spec('confirmer'), source: 'seats.confirmer', checks: ['appraiser', 'worker'] },
    { role: 'reviewer', spec: spec('reviewer'), source: 'seats.reviewer', checks: ['worker'] },
    { role: 'carveConfirmer', spec: spec('carveConfirmer'), source: 'seats.carveConfirmer', checks: ['carver'] },
    { role: 'walker', spec: spec('walker'), source: 'seats.walker', checks: ['worker'] },
  ];
}

const labels = (seats: Record<string, Seat>) => Object.fromEntries(Object.entries(seats).map(([role, s]) => [role, s.model ? `${s.engine}:${s.model}` : s.engine]));

describe('parseRoster', () => {
  it('carries the tier, effort, and declared maker of each entry', () => {
    const [agent] = parseRoster([{ seat: 'agy:x', tier: 'premium', effort: 'high', maker: 'acme' }], 'roster');
    expect(agent).toEqual({ seat: { engine: 'agy', model: 'x', effort: 'high', maker: 'acme' }, tier: 'premium' });
  });
  it('refuses an entry without a tier or with an unknown engine, naming it', () => {
    expect(() => parseRoster([{ seat: 'claude', tier: '' }], 'roster')).toThrow('roster[0]: every roster agent names its tier');
    expect(() => parseRoster([{ seat: 'nope:x', tier: 't' }], 'roster')).toThrow("roster[0]: unknown engine 'nope'");
  });
  it('reads a tier spec and leaves an explicit seat alone', () => {
    expect(tierOf('tier:premium')).toBe('premium');
    expect(tierOf('codex:gpt-6-astra')).toBeUndefined();
  });
});

describe('resolveSeats', () => {
  const defaults = parseRoster(DEFAULT_ROSTER, 'roster');

  it('seats codex authors and claude checkers from the default roster, as the pinned defaults did', () => {
    const { seats } = resolveSeats(loopRoles(() => DEFAULT_SEAT), defaults, everywhere);
    expect(labels(seats)).toEqual({ appraiser: 'codex', worker: 'codex', carver: 'codex', callback: 'codex', confirmer: 'claude', reviewer: 'claude', carveConfirmer: 'claude', walker: 'claude' });
  });

  it('runs exactly as before where agy is not installed', () => {
    const { seats } = resolveSeats(loopRoles(() => DEFAULT_SEAT), defaults, without('agy'));
    expect(labels(seats)).toEqual(labels(resolveSeats(loopRoles(() => DEFAULT_SEAT), defaults, everywhere).seats));
  });

  it('seats Gemini where its CLI is installed and another is not', () => {
    const { seats } = resolveSeats(loopRoles(() => DEFAULT_SEAT), defaults, without('codex'));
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
  const byRole: Record<string, string> = { appraiser: 'workhorse', worker: 'premium', carver: 'premium', callback: 'workhorse', confirmer: 'workhorse', reviewer: 'premium', carveConfirmer: 'premium', walker: 'workhorse' };

  it('fills each role from its tier and never seats a checker from the maker of the work it checks', () => {
    const { seats } = resolveSeats(loopRoles((role) => `tier:${byRole[role]}`), tiered, everywhere);
    expect(labels(seats)).toEqual({
      appraiser: 'claude:claude-opus-5-5',
      worker: 'codex:gpt-6.3-astra',
      carver: 'codex:gpt-6.3-astra',
      callback: 'claude:claude-opus-5-5',
      // It checks an anthropic appraiser and an openai worker, so only google remains.
      confirmer: 'agy:gemini-4-neon-high',
      reviewer: 'claude:claude-fable-5-2',
      carveConfirmer: 'claude:claude-fable-5-2',
      walker: 'claude:claude-opus-5-5',
    });
  });

  it('seats the same agents every time from the same config', () => {
    const run = () => resolveSeats(loopRoles((role) => `tier:${byRole[role]}`), tiered, everywhere).picks;
    expect(run()).toEqual(run());
    expect(run()[4]).toBe('confirmer agy:gemini-4-neon-high (google, tier workhorse)');
  });

  it('refuses a checking role no installed agent in its tier can fill, naming the role and why', () => {
    expect(() => resolveSeats(loopRoles((role) => `tier:${byRole[role]}`), tiered, without('agy'))).toThrow(
      "seats.confirmer: no agent in tier 'workhorse' can take the confirmer seat; it checks appraiser claude:claude-opus-5-5 (anthropic) and worker codex:gpt-6.3-astra (openai), so it needs a maker other than anthropic and openai; not installed here: agy:gemini-4-neon-high",
    );
  });

  it('refuses a tier the roster does not have, listing the tiers it does', () => {
    expect(() => resolveSeats([{ role: 'worker', spec: 'tier:elite', source: 'seats.worker' }], tiered, everywhere)).toThrow(
      "seats.worker: no roster agent is in tier 'elite'; the roster's tiers are premium, workhorse",
    );
  });

  it('takes explicit seats as written and holds them to the same rule', () => {
    const roles: RoleSpec[] = [
      { role: 'worker', spec: 'codex:gpt-6-astra', source: '--worker' },
      { role: 'reviewer', spec: 'claude:claude-opus-5-5', source: '--reviewer', checks: ['worker'] },
    ];
    expect(labels(resolveSeats(roles, [], everywhere).seats)).toEqual({ worker: 'codex:gpt-6-astra', reviewer: 'claude:claude-opus-5-5' });
    const clash: RoleSpec[] = [roles[0], { role: 'reviewer', spec: 'agy:gpt-6-astra', source: '--reviewer', checks: ['worker'] }];
    expect(() => resolveSeats(clash, [], everywhere)).toThrow('worker and reviewer must come from different makers');
  });

  it('takes a seat another process resolved whole, so its effort and declared maker survive', () => {
    const carver: Seat = { engine: 'agy', model: 'some-future-model', effort: 'high', maker: 'acme' };
    const { seats } = resolveSeats(
      [
        { role: 'carver', spec: seatToEnv(carver), source: 'LOOP_CARVER' },
        { role: 'confirmer', spec: seatToEnv({ engine: 'agy', model: 'gemini-4-carbon-high' }), source: 'LOOP_CARVE_CONFIRMER', checks: ['carver'] },
      ],
      [],
      everywhere,
    );
    expect(seats.carver).toEqual(carver);
    // As a bare label the carver would read as google, the confirmer's maker, and be refused.
    expect(() => resolveSeats([{ role: 'carver', spec: 'agy:some-future-model', source: 'x' }, { role: 'confirmer', spec: 'agy:gemini-4-carbon-high', source: 'y', checks: ['carver'] }], [], everywhere)).toThrow('carver and confirmer must come from different makers');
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
