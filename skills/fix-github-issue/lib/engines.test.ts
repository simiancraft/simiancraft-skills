import { describe, expect, it } from 'bun:test';
import { assertDistinctMakers, ENGINES, parseSeat, type Seat, seatMaker } from './engines.ts';
import { panelSeats } from './panel.ts';

const seat = (spec: string): Seat => parseSeat(spec, 'test');
const everywhere = () => true;

describe('the maker of a seat', () => {
  it("is the engine's maker for an engine on its own default model", () => {
    expect(['claude', 'codex', 'agy'].map((e) => seatMaker(seat(e)))).toEqual(['anthropic', 'openai', 'google']);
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
  it('treats each fixture engine as its own maker whatever its file is called', () => {
    expect(seatMaker(seat('fixture:claude-verdict.json'))).toBe('fixture');
    expect(seatMaker(seat('fixture2:claude-verdict.json'))).toBe('fixture2');
  });
});

describe('the checking rule', () => {
  it('allows a checker from another maker and refuses one from the same maker on any CLI', () => {
    expect(() => assertDistinctMakers(seat('codex'), seat('claude'), 'worker and reviewer')).not.toThrow();
    expect(() => assertDistinctMakers(seat('claude:claude-fable-5-2'), seat('agy:claude-opus-5-5-high'), 'worker and reviewer')).toThrow(
      'worker and reviewer must come from different makers; claude:claude-fable-5-2 and agy:claude-opus-5-5-high are both anthropic',
    );
  });
});

describe('the agy engine', () => {
  it('runs one prompt headless with its permission bypass, passing model and effort only when set', () => {
    expect(ENGINES.agy.command('/w', 'do it', 'gemini-4-neon-high', 'high')).toEqual(['agy', '-p', 'do it', '--model', 'gemini-4-neon-high', '--effort', 'high', '--dangerously-skip-permissions']);
    expect(ENGINES.agy.command('/w', 'do it')).toEqual(['agy', '-p', 'do it', '--dangerously-skip-permissions']);
  });
});

describe('the decision panel', () => {
  it('spreads across makers before CLIs', () => {
    const seated = panelSeats({ seats: [seat('agy:claude-sonnet-5-5-high'), seat('codex'), seat('agy:gemini-4-carbon-high')], maxPanels: 2, effort: 'high' }, seat('claude:claude-fable-5-2'), everywhere);
    expect(seated.ok && seated.seats.map((s) => `${s.engine}:${s.model ?? ''}`)).toEqual(['claude:claude-fable-5-2', 'codex:', 'agy:gemini-4-carbon-high']);
  });
  it('refuses a panel whose seats all come from one maker, even across CLIs', () => {
    const seated = panelSeats({ seats: [seat('agy:claude-sonnet-5-5-high'), seat('claude:claude-opus-5-5')], maxPanels: 2, effort: 'high' }, seat('claude:claude-fable-5-2'), everywhere);
    expect(seated).toEqual({ ok: false, why: 'every reachable panel seat comes from one maker' });
  });
});
