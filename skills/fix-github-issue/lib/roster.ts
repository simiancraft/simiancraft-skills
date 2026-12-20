/**
 * The roster: the pool of agents a repository can seat, each in a tier, and the resolution of
 * every role's seat against it.
 *
 * A tier is the adopter's label for a class of capability (a workhorse tier for triage, a premium
 * tier for authoring and review); nothing here names a tier or a model, so a new release is a
 * config edit. A role names a tier as `tier:<name>`, or pins an explicit `engine[:model]` as it
 * always could. Either way a role that checks another role's work never shares its maker.
 */

import {
  assertDistinctMakers,
  assertKnownMaker,
  ENGINES,
  isInstalled,
  normalizeMaker,
  parseSeat,
  type Seat,
  seatLabel,
  seatMaker,
} from './engines.ts';

/** One agent as config writes it: its seat spec, its tier, and, when its model's family does not say, its maker. */
export type RosterEntry = { seat: string; tier: string; effort?: string; maker?: string };

export type Agent = { seat: Seat; tier: string };

/**
 * One role to seat: its spec, where the spec came from (for errors), and the roles whose work it
 * checks. A spec is `tier:<name>`, an explicit `engine[:model]`, or a seat another process already
 * resolved (serialized by `seatToEnv`), taken whole so its effort and declared maker survive.
 * A command lists only the roles it runs.
 */
export type RoleSpec = { role: string; spec: string; source: string; checks?: string[] };

/** A resolved seat as one environment value, for a child process to take whole. */
export function seatToEnv(seat: Seat): string {
  return JSON.stringify(seat);
}

/**
 * A seat from `seatToEnv`, or a plain `engine[:model]` spec, as an explicit seat. A seat the roster
 * also lists takes the maker its entry declares, so naming it directly cannot shed that identity.
 */
function explicitSeat(spec: string, source: string, roster: readonly Agent[]): Seat {
  let seat: Seat;
  if (spec.startsWith('{')) {
    const raw = JSON.parse(spec) as Partial<Seat>;
    seat = parseSeat(raw.engine ?? '', source);
    seat = {
      ...seat,
      ...(raw.model ? { model: raw.model } : {}),
      ...(raw.effort ? { effort: raw.effort } : {}),
      ...(raw.maker ? { maker: normalizeMaker(raw.maker, source) } : {}),
    };
  } else {
    seat = parseSeat(spec, source);
  }
  // A seat the roster lists is that agent: it keeps the maker its entries declare (a seat another
  // process resolved may not contradict the maker its entry declares or implies) and, when written
  // as plain `engine[:model]`, the effort of its first entry. A resolved seat keeps its own effort,
  // unset included, since its tier, not the first entry, chose it.
  const entries = roster.filter((agent) => seatLabel(agent.seat) === seatLabel(seat));
  const declared = entries.find((agent) => agent.seat.maker)?.seat.maker;
  const listed = declared ?? (entries[0] ? seatMaker(entries[0].seat) : undefined);
  if (listed && seat.maker && listed !== seat.maker)
    throw new Error(
      `${source}: ${seatLabel(seat)} is listed in the roster as made by ${listed}, but this seat says ${seat.maker}`,
    );
  const effort = spec.startsWith('{') ? undefined : entries[0]?.seat.effort;
  seat = {
    ...seat,
    ...(declared && !seat.maker ? { maker: declared } : {}),
    ...(effort && !seat.effort ? { effort } : {}),
  };
  assertKnownMaker(seat, source);
  return seat;
}

const TIER_PREFIX = 'tier:';

/**
 * The roster a repository gets when its config names none: each CLI on its own default model, in
 * one tier, so no model id goes stale here. In this order a run seats codex as the author and claude
 * as the checker, as the pinned defaults did; Gemini takes a seat where `agy` is installed and one
 * of the others is not, and joins the decision panel's pool.
 */
export const DEFAULT_ROSTER: readonly RosterEntry[] = [
  { seat: 'codex', tier: 'default' },
  { seat: 'claude', tier: 'default' },
  { seat: 'agy', tier: 'default' },
];

/** A role's default seat: the default roster's one tier. */
export const DEFAULT_SEAT = 'tier:default';

/** The tier a role spec names, or undefined for an explicit `engine[:model]`. */
export function tierOf(spec: string): string | undefined {
  return spec.startsWith(TIER_PREFIX) ? spec.slice(TIER_PREFIX.length) : undefined;
}

/**
 * Parses the roster, refusing an entry without a tier, with an engine the registry does not know,
 * or whose maker would be a guess, and two entries for one seat that declare different makers.
 */
export function parseRoster(entries: readonly RosterEntry[], source: string): Agent[] {
  const agents = entries.map((entry, i) => {
    const where = `${source}[${i}]`;
    if (!entry.tier) throw new Error(`${where}: every roster agent names its tier`);
    const parsed = parseSeat(entry.seat, where);
    const seat = {
      ...parsed,
      ...(entry.effort ? { effort: entry.effort } : {}),
      ...(entry.maker ? { maker: normalizeMaker(entry.maker, where) } : {}),
    };
    assertKnownMaker(seat, where);
    return { seat, tier: entry.tier };
  });
  for (const agent of agents) {
    const conflict = agents.find(
      (other) =>
        seatLabel(other.seat) === seatLabel(agent.seat) &&
        seatMaker(other.seat) !== seatMaker(agent.seat),
    );
    if (conflict)
      throw new Error(
        `${source}: ${seatLabel(agent.seat)} is listed as made by both ${seatMaker(agent.seat)} and ${seatMaker(conflict.seat)}`,
      );
  }
  return agents;
}

/** The agents in a tier, in roster order; throws, naming the roster's tiers, when none is. */
function agentsIn(tier: string, roster: readonly Agent[], source: string): Agent[] {
  const inTier = roster.filter((agent) => agent.tier === tier);
  if (inTier.length === 0) {
    const tiers = [...new Set(roster.map((agent) => agent.tier))];
    throw new Error(
      `${source}: no roster agent is in tier '${tier}'; the roster's tiers are ${tiers.length > 0 ? tiers.join(', ') : 'none (it is empty)'}`,
    );
  }
  return inTier;
}

/** Every seat a spec can stand for, in preference order: a tier's agents, or the one explicit seat. */
export function expandSpec(spec: string, roster: readonly Agent[], source: string): Seat[] {
  const tier = tierOf(spec);
  return tier === undefined
    ? [explicitSeat(spec, source, roster)]
    : agentsIn(tier, roster, source).map((agent) => ({ ...agent.seat, tier }));
}

function describe(seat: Seat, tier?: string): string {
  return `${seatLabel(seat)} (${seatMaker(seat)}${tier ? `, tier ${tier}` : ''})`;
}

/**
 * Seats every role, in the order given, so a checking role comes after the roles it checks.
 *
 * A tier spec takes the first agent in roster order that is in the tier, is installed, and comes
 * from none of the makers of the work it checks; roster order is the adopter's preference, so the
 * same config always seats the same agents. An explicit spec is taken as written and must obey the
 * same rule, and its CLI must be installed. Throws, naming the role, when a role cannot be filled.
 * `picks` is one line per role that runs, for the run log.
 */
export function resolveSeats(
  roles: readonly RoleSpec[],
  roster: readonly Agent[],
  installed: (seat: Seat) => boolean = isInstalled,
): { seats: Record<string, Seat>; picks: string[] } {
  const seats: Record<string, Seat> = {};
  const picks: string[] = [];
  for (const { role, spec, source, checks = [] } of roles) {
    const authors = checks.flatMap((name) => {
      const seat = seats[name];
      return seat ? [{ name, seat }] : [];
    });
    const tier = tierOf(spec);
    let seat: Seat;
    if (tier === undefined) {
      seat = explicitSeat(spec, source, roster);
      if (!installed(seat))
        throw new Error(
          `${source}: the ${role} seat ${seatLabel(seat)} cannot run here; '${ENGINES[seat.engine].command('.', '', seat.model)[0]}' is not installed`,
        );
      for (const author of authors)
        assertDistinctMakers(author.seat, seat, `${author.name} and ${role}`);
    } else {
      const inTier = agentsIn(tier, roster, source);
      const excluded = new Set(authors.map((author) => seatMaker(author.seat)));
      const pick = inTier.find(
        (agent) => installed(agent.seat) && !excluded.has(seatMaker(agent.seat)),
      );
      if (!pick) {
        const notInstalled = inTier
          .filter((agent) => !installed(agent.seat))
          .map((agent) => seatLabel(agent.seat));
        const checked = authors
          .map((author) => `${author.name} ${describe(author.seat)}`)
          .join(' and ');
        throw new Error(
          [
            `${source}: no agent in tier '${tier}' can take the ${role} seat`,
            excluded.size > 0
              ? `; it checks ${checked}, so it needs a maker other than ${[...excluded].join(' and ')}`
              : '',
            notInstalled.length > 0 ? `; not installed here: ${notInstalled.join(', ')}` : '',
          ].join(''),
        );
      }
      seat = { ...pick.seat, tier };
    }
    seats[role] = seat;
    picks.push(`${role} ${describe(seat, tier)}`);
  }
  return { seats, picks };
}
