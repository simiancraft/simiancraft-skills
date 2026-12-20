import { describe, expect, it } from 'bun:test';
import {
  assertDistinctMakers,
  assertKnownMaker,
  ENGINES,
  normalizeMaker,
  parseSeat,
  type Seat,
  sameModel,
  seatLabel,
  seatMaker,
} from './engines.ts';
import { panelSeats } from './panel.ts';

const seat = (spec: string): Seat => parseSeat(spec, 'test');
const everywhere = () => true;

describe('the maker of a seat', () => {
  it("is the engine's maker for an engine on its own default model", () => {
    expect(['claude', 'codex', 'agy'].map((e) => seatMaker(seat(e)))).toEqual([
      'anthropic',
      'openai',
      'google',
    ]);
  });
  it("is read from the model's family when a CLI runs another maker's model", () => {
    expect(seatMaker(seat('agy:claude-opus-5-5-high'))).toBe('anthropic');
    expect(seatMaker(seat('agy:gemini-4-carbon-high'))).toBe('google');
    expect(seatMaker(seat('codex:gpt-6.3-astra'))).toBe('openai');
  });
  it("falls back to the engine's maker for a model of no known family, and a declared maker wins", () => {
    expect(seatMaker(seat('agy:some-future-model'))).toBe('google');
    expect(seatMaker({ ...seat('agy:some-future-model'), maker: 'acme' })).toBe('acme');
  });
  it('refuses to guess the maker of an unknown model on a CLI that runs several makers', () => {
    expect(() => assertKnownMaker(seat('agy:some-future-model'), 'roster[0]')).toThrow(
      "roster[0]: agy:some-future-model runs through agy, which runs several makers' models",
    );
    for (const known of [
      'agy',
      'agy:gemini-5-pro',
      'agy:claude-opus-6',
      'codex:some-future-model',
      'claude:some-future-model',
    ])
      expect(() => assertKnownMaker(seat(known), 'x')).not.toThrow();
    expect(() =>
      assertKnownMaker({ ...seat('agy:some-future-model'), maker: 'acme' }, 'x'),
    ).not.toThrow();
  });
  it('spells a declared maker one way and refuses one that is not a word', () => {
    expect(normalizeMaker(' Anthropic ', 'x')).toBe('anthropic');
    expect(() => normalizeMaker('open ai', 'roster[1]')).toThrow('roster[1]: a maker is one word');
  });
  it('treats each fixture engine as its own maker whatever its file is called', () => {
    expect(seatMaker(seat('fixture:claude-verdict.json'))).toBe('fixture');
    expect(seatMaker(seat('fixture2:claude-verdict.json'))).toBe('fixture2');
  });
});

describe('the checking rule', () => {
  it('allows a checker from another maker and refuses one from the same maker on any CLI', () => {
    expect(() =>
      assertDistinctMakers(seat('codex'), seat('claude'), 'worker and reviewer'),
    ).not.toThrow();
    expect(() =>
      assertDistinctMakers(
        seat('claude:claude-fable-5-2'),
        seat('agy:claude-opus-5-5-high'),
        'worker and reviewer',
      ),
    ).toThrow(
      'worker and reviewer must come from different makers; claude:claude-fable-5-2 and agy:claude-opus-5-5-high are both anthropic',
    );
  });
  it('refuses a seat checking itself, whatever maker it declares', () => {
    expect(() =>
      assertDistinctMakers(
        { ...seat('agy:alias'), maker: 'acme' },
        seat('agy:alias'),
        'worker and reviewer',
      ),
    ).toThrow('worker and reviewer must come from different makers; both are agy:alias');
  });
});

describe('one model or two', () => {
  it("is one model when one id runs through two CLIs, or when a CLI default sits beside its maker's pinned model", () => {
    expect(sameModel(seat('claude:claude-opus-5-5'), seat('agy:claude-opus-5-5'))).toBe(true);
    expect(sameModel(seat('codex'), seat('codex:gpt-6.3-astra'))).toBe(true);
    expect(sameModel(seat('claude'), seat('agy:claude-opus-5-5'))).toBe(true);
  });
  it('is two models across makers, or for two different ids from one maker', () => {
    expect(sameModel(seat('agy'), seat('claude'))).toBe(false);
    expect(sameModel(seat('claude:claude-fable-5-2'), seat('agy:claude-opus-5-5'))).toBe(false);
  });
});

describe('the agy engine', () => {
  it('runs one prompt headless with its permission bypass, passing model and effort only when set', () => {
    expect(ENGINES.agy.command('/w', 'do it', 'gemini-4-neon-high', 'high')).toEqual([
      'agy',
      '-p',
      'do it',
      '--model',
      'gemini-4-neon-high',
      '--effort',
      'high',
      '--dangerously-skip-permissions',
    ]);
    expect(ENGINES.agy.command('/w', 'do it')).toEqual([
      'agy',
      '-p',
      'do it',
      '--dangerously-skip-permissions',
    ]);
  });
});

describe('the decision panel', () => {
  it('spreads across makers before CLIs', () => {
    const seated = panelSeats(
      {
        seats: [
          seat('agy:claude-sonnet-5-5-high'),
          seat('codex'),
          seat('agy:gemini-4-carbon-high'),
        ],
        maxPanels: 2,
        effort: 'high',
      },
      seat('claude:claude-fable-5-2'),
      everywhere,
    );
    expect(seated.ok && seated.seats.map((s) => `${s.engine}:${s.model ?? ''}`)).toEqual([
      'claude:claude-fable-5-2',
      'codex:',
      'agy:gemini-4-carbon-high',
    ]);
  });
  it('counts one model once, so a CLI default or a second CLI for a seated model is no third opinion', () => {
    const pinned = panelSeats(
      {
        seats: [seat('claude:claude-opus-5'), seat('codex'), seat('claude')],
        maxPanels: 2,
        effort: 'high',
      },
      seat('codex:gpt-5.6-sol'),
      everywhere,
    );
    expect(pinned).toEqual({
      ok: false,
      why: 'only 2 distinct models are reachable for a panel of 3',
    });
    const twice = panelSeats(
      {
        seats: [seat('claude:claude-opus-5-5'), seat('agy:claude-opus-5-5'), seat('agy')],
        maxPanels: 2,
        effort: 'high',
      },
      seat('codex'),
      everywhere,
    );
    expect(twice.ok && twice.seats.map((s) => `${s.engine}:${s.model ?? ''}`)).toEqual([
      'codex:',
      'claude:claude-opus-5-5',
      'agy:',
    ]);
  });
  it('weighs candidate pairs whole, so a CLI default listed first cannot block two pinned models', () => {
    const pool: Seat[] = [
      seat('claude'),
      seat('claude:claude-opus-5-5'),
      seat('claude:claude-fable-5-2'),
    ];
    const seated = panelSeats(
      { seats: pool, maxPanels: 2, effort: 'high' },
      seat('codex:gpt-6.3-astra'),
      everywhere,
    );
    expect(seated.ok && seated.seats.map(seatLabel)).toEqual([
      'codex:gpt-6.3-astra',
      'claude:claude-opus-5-5',
      'claude:claude-fable-5-2',
    ]);
  });
  it('never seats one seat twice, whatever makers its copies claim', () => {
    const pool: Seat[] = [
      { engine: 'agy', model: 'alias', maker: 'google' },
      { engine: 'agy', model: 'alias', maker: 'anthropic' },
    ];
    const seated = panelSeats(
      { seats: pool, maxPanels: 2, effort: 'high' },
      seat('codex:gpt-6.3-astra'),
      everywhere,
    );
    expect(seated).toEqual({
      ok: false,
      why: 'only 2 distinct models are reachable for a panel of 3',
    });
  });
  it("prefers candidates in the raiser's tier once makers are spread", () => {
    const pool: Seat[] = [
      { ...seat('claude:claude-opus-5-5'), tier: 'workhorse' },
      { ...seat('agy:gemini-4-neon-high'), tier: 'workhorse' },
      { ...seat('claude:claude-fable-5-2'), tier: 'premium' },
      { ...seat('agy:gemini-4-carbon-high'), tier: 'premium' },
    ];
    const premium = panelSeats(
      { seats: pool, maxPanels: 2, effort: 'high' },
      { ...seat('codex:gpt-6.3-astra'), tier: 'premium' },
      everywhere,
    );
    expect(premium.ok && premium.seats.map((s) => s.model)).toEqual([
      'gpt-6.3-astra',
      'claude-fable-5-2',
      'gemini-4-carbon-high',
    ]);
    const workhorse = panelSeats(
      { seats: pool, maxPanels: 2, effort: 'high' },
      { ...seat('codex:gpt-6-astra'), tier: 'workhorse' },
      everywhere,
    );
    expect(workhorse.ok && workhorse.seats.map((s) => s.model)).toEqual([
      'gpt-6-astra',
      'claude-opus-5-5',
      'gemini-4-neon-high',
    ]);
    // An explicit raiser has no tier, so the adopter's order stands.
    const untiered = panelSeats(
      { seats: pool, maxPanels: 2, effort: 'high' },
      seat('codex:gpt-6.3-astra'),
      everywhere,
    );
    expect(untiered.ok && untiered.seats.map((s) => s.model)).toEqual([
      'gpt-6.3-astra',
      'claude-opus-5-5',
      'gemini-4-neon-high',
    ]);
  });
  it('refuses a panel whose seats all come from one maker, even across CLIs', () => {
    const seated = panelSeats(
      {
        seats: [seat('agy:claude-sonnet-5-5-high'), seat('claude:claude-opus-5-5')],
        maxPanels: 2,
        effort: 'high',
      },
      seat('claude:claude-fable-5-2'),
      everywhere,
    );
    expect(seated).toEqual({ ok: false, why: 'every reachable panel seat comes from one maker' });
  });
});
