import { describe, expect, it } from 'bun:test';
import { analyze, captureStats, MIN_TEXT_NODES, type RawNode } from './analyze.ts';

const node = (attributes: Record<string, string>, children: RawNode[] = []): RawNode => ({
  attributes,
  children,
});

/** Enough labelled text for a settled capture, so only the nodes under test raise findings. */
const filler = (): RawNode[] =>
  Array.from({ length: MIN_TEXT_NODES }, (_, i) =>
    node({
      class: 'android.widget.TextView',
      text: `Line ${i}`,
      bounds: `[0,${i * 10}][10,${i * 10 + 10}]`,
    }),
  );

const screen = (...nodes: RawNode[]): RawNode =>
  node({ class: 'android.widget.FrameLayout', bounds: '[0,0][1080,2400]' }, [
    ...filler(),
    ...nodes,
  ]);

/** A 200x200 px control: 72.7dp at the default density, so target size stays quiet. */
const big = '[100,100][300,300]';

const rules = (root: RawNode, density?: number) =>
  analyze(root, 'fixture', density).findings.map((f) => `${f.rule}:${f.severity}`);

describe('analyze', () => {
  it('reports an unnamed clickable as an error', () => {
    expect(
      rules(screen(node({ class: 'android.view.ViewGroup', clickable: 'true', bounds: big }))),
    ).toEqual(['clickable-unnamed:error']);
  });

  it('downgrades an unnamed clickable to a warning when a descendant supplies text', () => {
    const row = node({ class: 'android.view.ViewGroup', clickable: 'true', bounds: big }, [
      node({ class: 'android.widget.TextView', text: 'Settings', bounds: '[110,110][290,290]' }),
    ]);
    expect(rules(screen(row))).toEqual(['clickable-unnamed:warn']);
  });

  it('does not accept a hint as a clickable name', () => {
    const hinted = node({
      class: 'android.widget.Button',
      clickable: 'true',
      hintText: 'Opens settings',
      bounds: big,
    });
    expect(rules(screen(hinted))).toEqual(['clickable-unnamed:error']);
  });

  it('skips a disabled control in the naming and target-size rules', () => {
    const disabled = node({
      class: 'android.widget.Button',
      clickable: 'true',
      enabled: 'false',
      bounds: '[0,0][20,20]',
    });
    expect(rules(screen(disabled))).toEqual([]);
  });

  it('grades a small target by its size in dp at the given density', () => {
    const at = (px: number) =>
      screen(
        node({
          class: 'android.widget.Button',
          clickable: 'true',
          text: 'Go',
          bounds: `[0,0][${px},${px}]`,
        }),
      );
    expect(rules(at(150), 2.75)).toEqual([]); // 54.5dp
    expect(rules(at(100), 2.75)).toEqual(['target-size-48dp:warn']); // 36.4dp
    expect(rules(at(60), 2.75)).toEqual(['target-size-48dp:error']); // 21.8dp
    expect(rules(at(100), 2)).toEqual([]); // 50dp on a denser assumption
  });

  it('warns on a clickable nested inside another', () => {
    const outer = node(
      {
        class: 'android.view.ViewGroup',
        clickable: 'true',
        text: 'Row',
        bounds: '[0,0][1000,400]',
      },
      [node({ class: 'android.widget.Button', clickable: 'true', text: 'Delete', bounds: big })],
    );
    expect(rules(screen(outer))).toEqual(['nested-touchable:warn']);
  });

  it('names inputs that announce nothing, a mask, or a placeholder', () => {
    const input = (attrs: Record<string, string>) =>
      node({ class: 'android.widget.EditText', bounds: big, ...attrs });
    expect(rules(screen(input({})))).toEqual(['input-unnamed:error']);
    expect(rules(screen(input({ text: '****' })))).toEqual(['input-name-is-mask:error']);
    expect(rules(screen(input({ hintText: 'you@example.com' })))).toEqual([
      'input-name-is-placeholder:warn',
    ]);
    expect(
      rules(screen(input({ hintText: 'you@example.com', accessibilityText: 'Email' }))),
    ).toEqual([]);
  });

  it('reports a clickable hidden from accessibility', () => {
    const hidden = node({
      class: 'android.widget.Button',
      clickable: 'true',
      text: 'Pay',
      'important-for-accessibility': 'false',
      bounds: big,
    });
    expect(rules(screen(hidden))).toEqual(['clickable-hidden:error']);
  });

  it('leaves system UI and the LogBox toast out, and records the toast as a JS error', () => {
    const clock = node({
      class: 'android.widget.TextView',
      clickable: 'true',
      text: '12:30',
      bounds: '[0,0][10,10]',
    });
    const toast = node(
      {
        class: 'android.view.ViewGroup',
        clickable: 'true',
        accessibilityText: '!, Cannot read property x',
        bounds: '[0,2000][1080,2200]',
      },
      [node({ class: 'android.view.ViewGroup', clickable: 'true', bounds: '[10,2010][40,2040]' })],
    );
    const report = analyze(screen(clock, toast), 'fixture');
    expect(report.findings).toEqual([]);
    expect(report.jsErrors).toEqual(['Cannot read property x']);
  });

  it('marks a capture with too little text as suspect', () => {
    const sparse = node({ class: 'android.widget.FrameLayout', bounds: '[0,0][1080,2400]' }, [
      node({ class: 'android.widget.TextView', text: 'Loading', bounds: big }),
    ]);
    expect(analyze(sparse, 'fixture').suspectCapture).toBe(true);
    expect(analyze(screen(), 'fixture').suspectCapture).toBe(false);
  });
});

describe('captureStats', () => {
  it('counts text and names anywhere in the tree, system UI included', () => {
    const root = node({ class: 'android.widget.FrameLayout' }, [
      node({ class: 'android.widget.TextView', text: '12:30' }),
      node({ class: 'android.widget.ImageView', accessibilityText: 'Back' }),
      node({ class: 'android.view.View' }),
    ]);
    expect(captureStats(root).textNodes).toBe(2);
  });

  it('gives the same screen the same fingerprint when only the clock moved', () => {
    const at = (time: string, title: string) =>
      node({ class: 'android.widget.FrameLayout' }, [
        node({ class: 'android.widget.TextView', text: time }),
        node({ class: 'android.widget.TextView', text: title }),
      ]);
    expect(captureStats(at('12:30', 'Home')).fingerprint).toBe(
      captureStats(at('12:31', 'Home')).fingerprint,
    );
    expect(captureStats(at('12:30', 'Home')).fingerprint).not.toBe(
      captureStats(at('12:30', 'Profile')).fingerprint,
    );
  });
});
