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
    // A value is not a label: a filled field with no description or hint is unnamed.
    expect(rules(screen(input({ text: 'Alice' })))).toEqual(['input-unnamed:error']);
    expect(rules(screen(input({ text: 'Alice', hintText: 'Name' })))).toEqual([]);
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

  it('audits an app control whose name merely contains a status bar word', () => {
    const bell = node({
      class: 'android.widget.Button',
      clickable: 'true',
      accessibilityText: 'Notifications',
      bounds: '[0,0][20,20]',
    });
    expect(rules(screen(bell))).toEqual(['target-size-48dp:error']);
  });

  it('leaves out a node the system UI resource id marks, whatever its name', () => {
    const icon = node({
      class: 'android.widget.ImageView',
      clickable: 'true',
      'resource-id': 'com.android.systemui:id/mobile_signal',
      bounds: '[0,0][10,10]',
    });
    expect(rules(screen(icon))).toEqual([]);
  });

  it('takes a name from a descendant in the tree, not from a sibling the overlay covers', () => {
    const label = node({
      class: 'android.widget.TextView',
      text: 'Settings',
      bounds: '[110,110][290,290]',
    });
    const overlay = node({ class: 'android.view.View', clickable: 'true', bounds: big });
    const siblings = screen(
      node({ class: 'android.view.ViewGroup', bounds: big }, [label]),
      node({ class: 'android.view.ViewGroup', bounds: big }, [overlay]),
    );
    expect(rules(siblings)).toEqual(['clickable-unnamed:error']);
  });

  it('trusts an app resource id over a status bar name, and needs the colon for notifications', () => {
    const small = (attrs: Record<string, string>) =>
      node({ class: 'android.widget.Button', clickable: 'true', bounds: '[0,0][20,20]', ...attrs });
    expect(
      rules(
        screen(small({ accessibilityText: 'Battery settings', 'resource-id': 'org.demo:id/x' })),
      ),
    ).toEqual(['target-size-48dp:error']);
    expect(rules(screen(small({ accessibilityText: 'Send notification' })))).toEqual([
      'target-size-48dp:error',
    ]);
  });

  it('keeps a control named like the LogBox badge when it carries an app resource id', () => {
    const day = node({
      class: 'android.widget.Button',
      clickable: 'true',
      accessibilityText: '1, January',
      'resource-id': 'org.demo:id/day',
      bounds: '[0,0][20,20]',
    });
    const report = analyze(screen(day), 'fixture');
    expect(report.findings.map((f) => f.rule)).toEqual(['target-size-48dp']);
    expect(report.jsErrors).toEqual([]);
  });

  it('audits an app control with a resource id that sits beneath the LogBox toast', () => {
    const toast = node({
      class: 'android.view.ViewGroup',
      clickable: 'true',
      accessibilityText: '!, Warning: something',
      bounds: '[0,0][1080,200]',
    });
    const covered = node({
      class: 'android.widget.Button',
      clickable: 'true',
      'resource-id': 'org.demo:id/x',
      bounds: '[10,10][30,30]',
    });
    expect(rules(screen(toast, covered))).toEqual([
      'clickable-unnamed:error',
      'target-size-48dp:error',
    ]);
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
  it('counts the app nodes that speak, and no system UI', () => {
    const root = node({ class: 'android.widget.FrameLayout' }, [
      node({ class: 'android.widget.TextView', text: '12:30' }),
      node({ class: 'android.widget.ImageView', accessibilityText: 'Battery 80 percent.' }),
      node({ class: 'android.widget.TextView', text: 'Home' }),
      node({ class: 'android.widget.ImageView', accessibilityText: 'Back' }),
      node({ class: 'android.view.View' }),
    ]);
    expect(captureStats(root).textNodes).toBe(2);
    expect(analyze(root, 'fixture').textNodes).toBe(2);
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

  it('leaves out everything below a system UI node, named or not', () => {
    const bar = node(
      { class: 'android.widget.FrameLayout', 'resource-id': 'com.android.systemui:id/status_bar' },
      Array.from({ length: 8 }, (_, i) =>
        node({ class: 'android.widget.TextView', text: `Item ${i}` }),
      ),
    );
    expect(captureStats(node({ class: 'android.widget.FrameLayout' }, [bar])).textNodes).toBe(0);
  });

  it('honours a MIN_TEXT_NODES of zero from the environment', () => {
    const read = (value: string) =>
      Bun.spawnSync(
        [
          process.execPath,
          '-e',
          `import('${import.meta.dir}/analyze.ts').then((m) => console.log(m.MIN_TEXT_NODES))`,
        ],
        { env: { ...process.env, MIN_TEXT_NODES: value } },
      )
        .stdout.toString()
        .trim();
    expect(read('0')).toBe('0');
    expect(read('12')).toBe('12');
    expect(read('many')).toBe('8');
  });

  it('ignores a clock that carries its time as a name rather than text', () => {
    const at = (time: string) =>
      node({ class: 'android.widget.FrameLayout' }, [
        node({ class: 'android.widget.TextView', accessibilityText: time }),
        node({ class: 'android.widget.TextView', text: 'Home' }),
      ]);
    expect(captureStats(at('12:30')).fingerprint).toBe(captureStats(at('12:31')).fingerprint);
  });

  it('tells apart two forms that differ only in their fields ids and hints', () => {
    const form = (id: string, hint: string) =>
      node({ class: 'android.widget.FrameLayout' }, [
        node({ class: 'android.widget.EditText', 'resource-id': id, hintText: hint }),
      ]);
    const base = captureStats(form('email', 'Email')).fingerprint;
    expect(captureStats(form('phone', 'Email')).fingerprint).not.toBe(base);
    expect(captureStats(form('email', 'Phone')).fingerprint).not.toBe(base);
  });
});
