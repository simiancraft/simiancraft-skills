/**
 * A break-it pass over `skills/fix-github-issue/lib/staleness.ts`: one text edit at a time, the
 * file's own tests, then the file put back. An edit no test notices is then run through
 * `consumer-probe.ts`, and the scenes whose answers change are listed.
 *
 * Start it from the root of a scratch checkout, never one that is being proved:
 * `bun <this file> <path to consumer-probe.ts>`.
 *
 * Version 2, for the walk that takes each end of the base's change as a tree of its own: m01 to m24
 * keep the first version's numbers and meanings, rewritten where the text they edit moved; m25 on
 * are edits to what the revision added. The tests run without a type check, and a few edits
 * (m21, m22) would not pass one.
 *
 * Version 3, for the walk that follows links git tracks and counts a missing candidate by the
 * order the resolver tries it in: m01 to m35 keep their numbers and meanings, rewritten where the
 * text they edit moved (m02 to m04, m12, m13, m16, m18, m19, m21, m22, m25 to m27, m31, m33, m34);
 * m36 on are edits to what that revision added.
 *
 * Version 4, for the walk that counts a path a link leads to, or a path beneath one the lane
 * changed: m01 to m57 keep their numbers and meanings, rewritten where the text they edit moved
 * (m04, m12, m18, m30, m31, m45, m48, m50, m53, m55, m56, m57); m43's line is gone, and it is
 * restated against the test that now ends the walk; m58 on are edits to what this revision added.
 * `bun <this file> <probe> check` lists the edits whose text is not found exactly once, and runs
 * nothing.
 *
 * Version 5, for the walk that follows a path one name at a time and reads a file by the name an
 * import used: the fourth version's edits whose text is unchanged keep their numbers, meanings, and
 * places; the sixteen whose text the revision replaced (m13, m31, m36, m41, m42, m44, m45, m48, m50,
 * m53, m54, m61, m62, m63, m68, m69) are restated against the new text and listed after m67; m40
 * (both ways of leaving the repository at once) is gone, since m41 and m42 now edit separate
 * lines; m25, whose replacement built a snapshot with the removed `hop`, builds one with `follow`;
 * m70 on are edits to what this revision added. A fourth argument `<from>-<to>` after any
 * third word runs only the edits at those places in the list, counted from 1, so two scratch
 * checkouts can share one pass.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'skills/fix-github-issue/lib/staleness.ts';
const TEST = 'skills/fix-github-issue/lib/staleness.test.ts';
const probe = process.argv[2];
if (!probe) throw new Error('usage: bun mutants.ts <path to consumer-probe.ts>');

type Edit = { id: string; what: string; find: string; replace: string };
const edits: Edit[] = [
  {
    id: 'm01',
    what: 'a walk that could not finish is read as no consumers',
    find: 'if (consumers === null) return changed;',
    replace: 'if (consumers === null) return changed.filter((file) => closure.has(file));',
  },
  {
    id: 'm02',
    what: 'the prior end is not walked',
    find: "for (const snapshot of [snapshotAt(prior, 0, 'A'), snapshotAt(target, 1, 'D')]) {",
    replace: "for (const snapshot of [snapshotAt(target, 1, 'D')]) {",
  },
  {
    id: 'm03',
    what: 'the incoming end is not walked',
    find: "for (const snapshot of [snapshotAt(prior, 0, 'A'), snapshotAt(target, 1, 'D')]) {",
    replace: "for (const snapshot of [snapshotAt(prior, 0, 'A')]) {",
  },
  {
    id: 'm04',
    what: 'a lane-changed candidate the snapshot does not hold is not counted',
    find: '      ...(found < 0 ? candidates : candidates.slice(0, found)).flatMap(meets),\n',
    replace: '',
  },
  {
    id: 'm05',
    what: 'the lane-changed set is listed with rename detection',
    find: "new Set(diffPaths(ctx, cwd, ['--no-renames', `${target}...HEAD`]))",
    replace: 'new Set(diffPaths(ctx, cwd, [`${target}...HEAD`]))',
  },
  {
    id: 'm06',
    what: 'release artifacts are seeds too (changed in place of incoming)',
    find: 'reverseConsumers(ctx, cwd, sinceSha, target, incoming, laneChanged)',
    replace: 'reverseConsumers(ctx, cwd, sinceSha, target, changed, laneChanged)',
  },
  {
    id: 'm07',
    what: 'no cap on the files walked',
    find: '    if (reaches.size > CLOSURE_CAP) return null;\n',
    replace: '',
  },
  {
    id: 'm08',
    what: 'no file a seed imports is walked',
    find: '    for (const next of found) if (!reaches.has(next)) queue.push(next);\n',
    replace: '',
  },
  {
    id: 'm09',
    what: 'the cap is one file lower (>= in place of >)',
    find: 'if (reaches.size > CLOSURE_CAP) return null;',
    replace: 'if (reaches.size >= CLOSURE_CAP) return null;',
  },
  {
    id: 'm10',
    what: 'no cap on the number of seeds',
    find: '  if (seeds.length > CLOSURE_CAP) return null;\n',
    replace: '',
  },
  {
    id: 'm11',
    what: 'a failed read is read as no consumers',
    find: '    return consumers;\n  } catch {\n    return null;\n  }',
    replace: '    return consumers;\n  } catch {\n    return new Set();\n  }',
  },
  {
    id: 'm12',
    what: 'a lane-changed file does not end its path',
    find: 'const found = isLanes(file) ? [] : beyond(file);',
    replace: 'const found = beyond(file);',
  },
  {
    id: 'm14',
    what: 'only lane-changed files are walked beyond a seed (direct consumers only)',
    find: 'for (const next of found) if (!reaches.has(next)) queue.push(next);',
    replace: 'for (const next of found) if (!reaches.has(next) && laneChanged.has(next)) queue.push(next);',
  },
  {
    id: 'm15',
    what: 'the prior end is read at sinceSha, not at the merge base',
    find: "const prior = sh(ctx, ['git', 'merge-base', sinceSha, target], cwd);",
    replace: 'const prior = sinceSha;',
  },
  {
    id: 'm16',
    what: 'a changed file is read as an untouched one is (disk, then HEAD), not from git at its end',
    find: 'specifiers: (file) => (changes.has(file) ? at(rev, file) : untouchedSpecifiers(file)),',
    replace: 'specifiers: (file) => untouchedSpecifiers(file),',
  },
  {
    id: 'm17',
    what: 'the consumers found are left out of the answer',
    find: 'changed.filter((file) => closure.has(file) || consumers.has(file))',
    replace: 'changed.filter((file) => closure.has(file))',
  },
  {
    id: 'm18',
    what: 'a lane-changed candidate counts whether or not the snapshot holds it, wherever the resolver tries it',
    find: '...(found < 0 ? candidates : candidates.slice(0, found)).flatMap(meets),',
    replace: '...candidates.flatMap(meets),',
  },
  {
    id: 'm19',
    what: "the base's statuses are listed with rename detection",
    find: "['git', 'diff', '--raw', '-z', '--no-renames', range]",
    replace: "['git', 'diff', '--raw', '-z', range]",
  },
  {
    id: 'm20',
    what: 'the walk back from the lane stops after one step',
    find: '    frontier.push(...(consumersOf.get(file) ?? []));\n',
    replace: '    if (laneChanged.has(file)) frontier.push(...(consumersOf.get(file) ?? []));\n',
  },
  {
    id: 'm21',
    what: 'the incoming end holds a file the base deleted',
    find: "snapshotAt(target, 1, 'D')]) {",
    replace: "snapshotAt(target, 1, 'X' as 'D')]) {",
  },
  {
    id: 'm22',
    what: 'the prior end holds a file the base added',
    find: "[snapshotAt(prior, 0, 'A'),",
    replace: "[snapshotAt(prior, 0, 'X' as 'A'),",
  },
  {
    id: 'm23',
    what: 'no early answer when the lane changed nothing',
    find: 'if (seeds.length === 0 || laneChanged.size === 0) return new Set();',
    replace: 'if (seeds.length === 0) return new Set();',
  },
  {
    id: 'm24',
    what: 'seeds are every incoming file, with or without a source extension',
    find: 'const seeds = incoming.filter(isSource);',
    replace: 'const seeds = incoming;',
  },
  // From here on: edits to what the revision added.
  {
    id: 'm25',
    what: 'the two ends are joined into one walk (a changed file is held when either end holds it, with the imports of both)',
    find: "    for (const snapshot of [snapshotAt(prior, 0, 'A'), snapshotAt(target, 1, 'D')]) {\n",
    replace:
      "    const ends = [snapshotAt(prior, 0, 'A'), snapshotAt(target, 1, 'D')];\n" +
      '    const joined: Snapshot = {\n' +
      '      holds: (file) => ends.some((end) => end.holds(file)),\n' +
      '      specifiers: (file) =>\n' +
      '        ends.filter((end) => end.holds(file)).flatMap((end) => end.specifiers(file)),\n' +
      '      follow: (file) => {\n' +
      '        const way = ends[1].follow(file);\n' +
      '        return way.links.length > 0 ? way : ends[0].follow(file);\n' +
      '      },\n' +
      '    };\n' +
      '    for (const snapshot of [joined]) {\n',
  },
  {
    id: 'm26',
    what: 'every entry HEAD tracks is a file, a submodule included (no blob filter)',
    find: "if (type === 'blob') tracked.set(",
    replace: 'if (tab > 0) tracked.set(',
  },
  {
    id: 'm27',
    what: 'a file HEAD tracks that is missing from disk is not held',
    find:
      '        return change === undefined\n' +
      '          ? tracked.has(file) || isFileIn(cwd, file)\n' +
      '          : change.status !== absent;\n',
    replace: '        return change === undefined ? isFileIn(cwd, file) : change.status !== absent;\n',
  },
  {
    id: 'm28',
    what: 'a file missing from disk is not read from HEAD (no imports are found in it)',
    find: "const read = isFileIn(cwd, file) ? importSpecifiers(cwd, file) : at('HEAD', file);",
    replace: 'const read = isFileIn(cwd, file) ? importSpecifiers(cwd, file) : [];',
  },
  {
    id: 'm29',
    what: 'an end whose walk could not finish is skipped',
    find: '      if (reaching === null) return null;\n',
    replace: '      if (reaching === null) continue;\n',
  },
  {
    id: 'm30',
    what: 'a seed is walked at an end that does not hold it',
    find: 'const queue = seeds.filter((seed) => snapshot.holds(seed) || meets(seed).length > 0);',
    replace: 'const queue = [...seeds];',
  },
  {
    id: 'm32',
    what: 'an untouched file HEAD tracks is read from HEAD even when it is on disk',
    find: "const read = isFileIn(cwd, file) ? importSpecifiers(cwd, file) : at('HEAD', file);",
    replace: "const read = tracked.has(file) ? at('HEAD', file) : importSpecifiers(cwd, file);",
  },
  {
    id: 'm33',
    what: 'the letter is not asked: a changed file is held at both ends',
    find: '          : change.status !== absent;',
    replace: '          : true;',
  },
  {
    id: 'm34',
    what: 'an untracked file on disk is not held',
    find:
      '        return change === undefined\n' +
      '          ? tracked.has(file) || isFileIn(cwd, file)\n' +
      '          : change.status !== absent;\n',
    replace: '        return change === undefined ? tracked.has(file) : change.status !== absent;\n',
  },
  {
    id: 'm35',
    what: 'the exported resolver finds a file HEAD or disk does not hold (its predicate answers yes)',
    find: 'return resolveOnEveryPlatform(ctx, (file) => isFileIn(cwd, file), fromFile, specifier);',
    replace: 'return resolveOnEveryPlatform(ctx, () => true, fromFile, specifier);',
  },
  // From here on: edits to what the second revision added (links, and the resolver's order).
  {
    id: 'm37',
    what: 'a link HEAD tracks that the base did not change is not known to be a link',
    find: 'const links = new Set(untouchedLinks);',
    replace: 'const links = new Set<string>();',
  },
  {
    id: 'm38',
    what: 'a link the base changed is not known to be a link',
    find: '      for (const [file, change] of changes) if (change.modes[end] === LINK_MODE) links.add(file);\n',
    replace: '',
  },
  {
    id: 'm39',
    what: "a path the base changed is a link by its mode at the other end of the base's change",
    find: 'if (change.modes[end] === LINK_MODE) links.add(file);',
    replace: 'if (change.modes[1 - end] === LINK_MODE) links.add(file);',
  },
  {
    id: 'm43',
    what: 'a path beneath a link the lane changed does not end the walk (only a path the lane changed by name does)',
    find: 'const found = isLanes(file) ? [] : beyond(file);',
    replace: 'const found = laneChanged.has(file) ? [] : beyond(file);',
  },
  {
    id: 'm46',
    what: "every link is read at HEAD, one the base changed included",
    find: "const read = show(changes.has(link) ? rev : 'HEAD', link);",
    replace: "const read = show('HEAD', link);",
  },
  {
    id: 'm47',
    what: "every link is read at the end's commit, one the base did not change included",
    find: "const read = show(changes.has(link) ? rev : 'HEAD', link);",
    replace: 'const read = show(rev, link);',
  },
  {
    id: 'm49',
    what: 'the links read at HEAD include those the base changed',
    find: '(file) => tracked.get(file) === LINK_MODE && !changes.has(file),',
    replace: '(file) => tracked.get(file) === LINK_MODE,',
  },
  {
    id: 'm51',
    what: 'one more link allowed on a path (41)',
    find: 'const MAX_LINK_HOPS = 40;',
    replace: 'const MAX_LINK_HOPS = 41;',
  },
  {
    id: 'm52',
    what: 'one link fewer allowed on a path (39)',
    find: 'const MAX_LINK_HOPS = 40;',
    replace: 'const MAX_LINK_HOPS = 39;',
  },
  {
    id: 'm55',
    what: 'platform variants the lane changed are not counted',
    find: '      ...candidates.flatMap((candidate) => platformVariants(ctx, candidate)).flatMap(meets),\n',
    replace: '',
  },
  {
    id: 'm56',
    what: 'a missing lane-changed candidate counts only when the import finds no file at all',
    find: '...(found < 0 ? candidates : candidates.slice(0, found)).flatMap(meets),',
    replace: '...(found < 0 ? candidates : []).flatMap(meets),',
  },
  {
    id: 'm57',
    what: 'a missing lane-changed candidate counts only when the import finds a file after it',
    find: '...(found < 0 ? candidates : candidates.slice(0, found)).flatMap(meets),',
    replace: '...(found < 0 ? [] : candidates.slice(0, found)).flatMap(meets),',
  },
  // Version 4: what the revision at ec757b4 added.
  {
    id: 'm58',
    what: 'a path is the lane\'s only by its own name (a path above it is not asked)',
    find: '      if (laneChanged.has(file.slice(0, slash))) return true;\n',
    replace: '',
  },
  {
    id: 'm59',
    what: 'a path is the lane\'s where its text starts with a path the lane changed (src/dirx beside src/dir)',
    find: '    return laneChanged.has(file);\n  };\n',
    replace: '    return laneChanged.has(file) || [...laneChanged].some((path) => file.startsWith(path));\n  };\n',
  },
  {
    id: 'm60',
    what: 'only the directory directly above a path is asked (a path two levels beneath a lane-changed path is not the lane\'s)',
    find: "for (let slash = file.indexOf('/'); slash >= 0; slash = file.indexOf('/', slash + 1)) {\n      if (laneChanged.has",
    replace: "for (let slash = file.lastIndexOf('/'); slash >= 0; slash = -1) {\n      if (laneChanged.has",
  },
  {
    id: 'm64',
    what: 'a missing candidate counts by its own name only, as before this revision (a platform variant still counts through a link)',
    find: '...(found < 0 ? candidates : candidates.slice(0, found)).flatMap(meets),',
    replace: '...(found < 0 ? candidates : candidates.slice(0, found)).filter((candidate) => laneChanged.has(candidate)),',
  },
  {
    id: 'm65',
    what: 'a platform variant counts by its own name only, as before this revision (a missing candidate still counts through a link)',
    find: '...candidates.flatMap((candidate) => platformVariants(ctx, candidate)).flatMap(meets),',
    replace: '...candidates.flatMap((candidate) => platformVariants(ctx, candidate)).filter((variant) => laneChanged.has(variant)),',
  },
  {
    id: 'm66',
    what: 'a seed that is no file is never walked, as before this revision',
    find: 'const queue = seeds.filter((seed) => snapshot.holds(seed) || meets(seed).length > 0);',
    replace: 'const queue = seeds.filter(snapshot.holds);',
  },
  {
    id: 'm67',
    what: 'the way back starts only from paths the lane changed by name',
    find: 'const frontier = [...reaches.keys()].filter(isLanes);',
    replace: 'const frontier = [...reaches.keys()].filter((file) => laneChanged.has(file));',
  },
  // Version 5: the fourth version's edits whose text the revision at 205115b replaced, restated; then m70 on.
  {
    id: 'm13',
    what: 'a file without a source extension is read for imports',
    find: 'if (end === file) return isSource(file) ? imported(file) : [];',
    replace: 'if (end === file) return imported(file);',
  },
  {
    id: 'm31',
    what: 'each end holds exactly the files on disk (the letter and HEAD are not asked)',
    find: '        holds: (file) => {\n          const { end } = follow(file);\n          return end !== null && isFile(end);\n        },\n',
    replace: '        holds: (file) => isFileIn(cwd, file),\n',
  },
  {
    id: 'm36',
    what: 'no path is followed through a link (the scan for a link on the way always says none)',
    find: 'if (!meetsLink(file)) return { links: [], end: file };',
    replace: 'if (links.size >= 0) return { links: [], end: file };',
  },
  {
    id: 'm41',
    what: 'a link with an absolute destination is not refused',
    find: '          if (isAbsolute(text)) throw new Error(`the link ${link} leaves the repository`);\n',
    replace: '',
  },
  {
    id: 'm42',
    what: 'a link whose destination climbs out of the repository is not refused',
    find: '            if (name === \'..\' && real.pop() === undefined)\n              throw new Error(`a link on the way to ${file} leaves the repository`);\n',
    replace: '            if (name === \'..\') real.pop();\n',
  },
  {
    id: 'm44',
    what: 'only a whole path can be a link (a link above a path, standing for a directory, is not followed)',
    find: 'if (!links.has(link)) continue;',
    replace: 'if (!links.has(link) || pending.length > 0) continue;',
  },
  {
    id: 'm45',
    what: 'a second link on the way is not followed (a path through two links is no file)',
    find: 'if (passed.length > MAX_LINK_HOPS) return { links: passed, end: null };',
    replace: 'if (passed.length > 1) return { links: passed, end: null };',
  },
  {
    id: 'm48',
    what: 'a path that runs through a link is held without asking whether it ends at a file',
    find: 'return end !== null && isFile(end);',
    replace: 'return end !== null && (end !== file || isFile(end));',
  },
  {
    id: 'm50',
    what: 'a path that is itself a link is read as source, not followed',
    find: 'return isSource(file) && !isSource(end) ? imported(end) : [end];',
    replace: 'return isSource(file) ? imported(file) : [end];',
  },
  {
    id: 'm53',
    what: 'a path whose links never end is taken for the path the bound stopped at',
    find: 'if (passed.length > MAX_LINK_HOPS) return { links: passed, end: null };',
    replace: 'if (passed.length > MAX_LINK_HOPS) return { links: passed, end: real.join(\'/\') };',
  },
  {
    id: 'm54',
    what: 'a link\'s destination is read from the repository root, not from the link\'s own directory',
    find: '          real.pop();\n          pending.push(',
    replace: '          real.length = 0;\n          pending.push(',
  },
  {
    id: 'm61',
    what: 'a candidate meets the lane only by its own name (its links are not followed)',
    find: 'return (end === null ? links : [...links, end]).filter(isLanes);',
    replace: 'return [candidate].filter(isLanes);',
  },
  {
    id: 'm62',
    what: 'a candidate meets the lane only where its links end (a link of the lane on the way is not counted)',
    find: 'return (end === null ? links : [...links, end]).filter(isLanes);',
    replace: 'return (end === null ? [] : [end]).filter(isLanes);',
  },
  {
    id: 'm63',
    what: 'a candidate meets the lane only through a link (its own name is not asked)',
    find: 'return (end === null ? links : [...links, end]).filter(isLanes);',
    replace: 'return (end === null ? links : [...links, end]).filter((path) => path !== candidate && isLanes(path));',
  },
  {
    id: 'm68',
    what: 'the bound is reached one link early in the follower (39 links end, 40 do not)',
    find: 'if (passed.length > MAX_LINK_HOPS) return { links: passed, end: null };',
    replace: 'if (passed.length >= MAX_LINK_HOPS) return { links: passed, end: null };',
  },
  {
    id: 'm69',
    what: 'a path whose links outnumber the bound passes nothing (no link of the lane on its way is counted)',
    find: 'return (end === null ? links : [...links, end]).filter(isLanes);',
    replace: 'return (end === null ? [] : [...links, end]).filter(isLanes);',
  },
  {
    id: 'm70',
    what: 'a `..`, a `.`, or an empty name is applied without asking for a directory',
    find: '            if (!isDirectory(real.join(\'/\')))\n              throw new Error(`no tracked directory at ${real.join(\'/\')} on the way to ${file}`);\n',
    replace: '',
  },
  {
    id: 'm71',
    what: 'only a `..` asks for a directory (a `.` or a closing slash after a file is let through)',
    find: 'if (!isDirectory(real.join(\'/\')))',
    replace: 'if (name === \'..\' && !isDirectory(real.join(\'/\')))',
  },
  {
    id: 'm72',
    what: 'the root of the repository is not a directory',
    find: '        if (dir === \'\') return true; // the root of the repository\n',
    replace: '',
  },
  {
    id: 'm73',
    what: 'every path is a directory',
    find: 'return above.has(dir);',
    replace: 'return true;',
  },
  {
    id: 'm74',
    what: 'a directory is known only by files the base did not change',
    find: '          for (const [file, change] of changes) if (change.status !== absent) add(file);\n',
    replace: '',
  },
  {
    id: 'm75',
    what: 'a file the base changed makes a directory at both ends, present there or not',
    find: 'if (change.status !== absent) add(file);',
    replace: 'add(file);',
  },
  {
    id: 'm76',
    what: 'a file HEAD tracks makes a directory at both ends, whatever the base did to it',
    find: 'for (const file of tracked.keys()) if (!changes.has(file)) add(file);',
    replace: 'for (const file of tracked.keys()) add(file);',
  },
  {
    id: 'm77',
    what: 'a directory is known only by files the base changed',
    find: '          for (const file of tracked.keys()) if (!changes.has(file)) add(file);\n',
    replace: '',
  },
  {
    id: 'm78',
    what: 'only the directory a file stands in is counted, none above it',
    find: 'slash = file.lastIndexOf(\'/\', slash - 1)',
    replace: 'slash = -1',
  },
  {
    id: 'm79',
    what: 'a link\'s destination is tidied as text before its names are read (`bridge/..` is dropped before `bridge` is followed)',
    find: 'pending.push(...text.split(\'/\').reverse());',
    replace: 'pending.push(...join(text).split(\'/\').reverse());',
  },
  {
    id: 'm80',
    what: 'the name an import used does not make the file a link leads to source',
    find: 'return isSource(file) && !isSource(end) ? imported(end) : [end];',
    replace: 'return [end];',
  },
  {
    id: 'm81',
    what: 'a file a link leads to is read as source whatever name the import used',
    find: 'return isSource(file) && !isSource(end) ? imported(end) : [end];',
    replace: 'return !isSource(end) ? imported(end) : [end];',
  },
  {
    id: 'm82',
    what: 'what a file with no source ending imports resolves from the link\'s directory, not its own',
    find: 'return isSource(file) && !isSource(end) ? imported(end) : [end];',
    replace: 'return isSource(file) && !isSource(end)\n      ? snapshot.specifiers(end).flatMap((specifier) => reached(file, specifier))\n      : [end];',
  },
  {
    id: 'm83',
    what: 'a path of the lane\'s on the way through a link does not end the walk there',
    find: '    if (lanes.length > 0) return lanes;\n',
    replace: '',
  },
  {
    id: 'm84',
    what: 'a path that is itself a link is not seen by the scan for links',
    find: 'return links.has(file);',
    replace: 'return false;',
  },
  {
    id: 'm85',
    what: 'a link above a path is not seen by the scan for links',
    find: '          if (links.has(file.slice(0, slash))) return true;\n',
    replace: '',
  },
  {
    id: 'm86',
    what: 'a link followed is left standing in the path (its destination is read from beneath it)',
    find: '          real.pop();\n          pending.push(',
    replace: '          pending.push(',
  },
  {
    id: 'm87',
    what: 'an empty name (a doubled or closing slash) is read as a name',
    find: 'if (name === \'\' || name === \'.\' || name === \'..\') {',
    replace: 'if (name === \'.\' || name === \'..\') {',
  },
  {
    id: 'm88',
    what: 'a `.` is read as a name',
    find: 'if (name === \'\' || name === \'.\' || name === \'..\') {',
    replace: 'if (name === \'\' || name === \'..\') {',
  },
  {
    id: 'm90',
    what: 'a path whose links outnumber the bound is walked on as a file named null',
    find: '    if (end === null) return [];\n',
    replace: '',
  },
  {
    id: 'm91',
    what: 'a link\'s names are read from the end of the path, after the names that follow the link',
    find: 'pending.push(...text.split(\'/\').reverse());',
    replace: 'pending.unshift(...text.split(\'/\').reverse());',
  },
];

const original = readFileSync(FILE, 'utf8');
if (process.argv[3] === 'check') {
  // Which edits still find their text exactly once; nothing is run or written.
  for (const edit of edits) {
    const count = original.split(edit.find).length - 1;
    if (count !== 1) console.log(`${edit.id}: the text to replace occurs ${count} times (${edit.what})`);
  }
  console.log(`edits: ${edits.length}`);
  process.exit(0);
}
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const env = { ...process.env, NO_COLOR: '1' };

function tests(): { failed: string[]; outcome: string } {
  const run = Bun.spawnSync(['timeout', '-s', 'KILL', '180', 'bun', 'test', TEST], {
    stdout: 'pipe',
    stderr: 'pipe',
    env,
  });
  const text = `${run.stdout.toString()}\n${run.stderr.toString()}`;
  const failed = [
    ...new Set(
      text
        .split('\n')
        .filter((line) => line.startsWith('(fail)'))
        .map((line) => line.replace(/ \[[0-9.]+m?s\]$/, '').replace(/^\(fail\) /, '')),
    ),
  ];
  const totals = /(\d+) pass\n\s*(\d+) fail/.exec(text);
  const outcome = totals ? `${totals[1]} pass, ${totals[2]} fail` : `no totals (exit ${run.exitCode})`;
  return { failed, outcome };
}
function probeLines(): string[] {
  const run = Bun.spawnSync(['bun', probe], { stdout: 'pipe', stderr: 'pipe', env });
  return run.stdout.toString().trim().split('\n');
}

console.log(`file: ${FILE}`);
console.log(`sha256 before: ${sha(original)}`);
const clean = tests();
console.log(`unedited: ${clean.outcome}`);
const reference = probeLines();
console.log(`probe scenes on the unedited file: ${reference[0]}`);
console.log('');

const [from, to] = (process.argv[4] ?? '').split('-').map(Number);
const chosen = process.argv[4] ? edits.slice(from - 1, to) : edits;
if (process.argv[4]) console.log(`edits at places ${from} to ${to} of ${edits.length}: ${chosen[0].id} to ${chosen[chosen.length - 1].id}\n`);
let noticed = 0;
const unnoticed: string[] = [];
try {
  for (const edit of chosen) {
    const count = original.split(edit.find).length - 1;
    if (count !== 1) throw new Error(`${edit.id}: the text to replace occurs ${count} times`);
    writeFileSync(FILE, original.replace(edit.find, edit.replace));
    const { failed, outcome } = tests();
    console.log(`${edit.id} ${edit.what}`);
    console.log(`${edit.id}   tests: ${outcome}`);
    for (const name of failed) console.log(`${edit.id}   failed: ${name}`);
    if (failed.length > 0 || !/, 0 fail$/.test(outcome)) {
      noticed++;
    } else {
      unnoticed.push(edit.id);
      const now = probeLines();
      const differing = new Set<string>();
      const length = Math.max(now.length, reference.length);
      for (let at = 0; at < length; at++) {
        if (now[at] !== reference[at]) differing.add(/^\d+/.exec(now[at] ?? reference[at])?.[0] ?? '??');
      }
      console.log(
        `${edit.id}   no test failed; probe scenes whose answer changes: ${differing.size === 0 ? 'none' : [...differing].join(', ')}`,
      );
      for (let at = 0; at < length; at++) {
        if (now[at] !== reference[at]) console.log(`${edit.id}     now: ${now[at] ?? '(no line)'}`);
      }
    }
    writeFileSync(FILE, original);
  }
} finally {
  writeFileSync(FILE, original);
}
console.log('');
console.log(`edits: ${chosen.length}; a test failed for ${noticed}; no test failed for ${unnoticed.length} (${unnoticed.join(', ') || 'none'})`);
console.log(`sha256 after:  ${sha(readFileSync(FILE, 'utf8'))}`);
