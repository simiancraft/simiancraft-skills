import { describe, expect, it } from 'bun:test';
import { deploySignalFaults, resolveFloor, walkPathFaults } from './config.ts';

describe('standing-walk paths', () => {
  it('accept a prefix and a bare suffix', () => {
    expect(walkPathFaults([{ name: 'search', paths: ['src/search/', '.schema.ts'] }])).toEqual([]);
  });
  it('refuse a glob, which the matcher would never match', () => {
    expect(walkPathFaults([{ name: 'ui', paths: ['src/**/*.tsx'] }])).toHaveLength(1);
  });
});

describe('the deploy signal setting', () => {
  const environment = { kind: 'web' as const, baseUrl: 'https://staging.example.com' };
  const resolve = (deploySignal: unknown) =>
    resolveFloor({ environment: { ...environment, deploySignal } as typeof environment });

  it('is optional: a floor block without it resolves as before, with no signal', () => {
    const { floor, faults } = resolveFloor({ environment });
    expect(faults).toEqual([]);
    expect(floor.environment.deploySignal).toBeUndefined();
    expect('deploySignal' in floor.environment).toBe(false);
  });

  it('accepts a workflow file name, kept as written', () => {
    for (const workflow of ['deploy.yml', 'deploy-staging.yaml', 'Deploy_2.yml']) {
      const { floor, faults } = resolve({ workflow });
      expect(faults).toEqual([]);
      expect(floor.environment.deploySignal).toEqual({ workflow });
    }
  });

  it('accepts a check name, kept as written', () => {
    const { floor, faults } = resolve({ check: 'Deploy / staging (web)' });
    expect(faults).toEqual([]);
    expect(floor.environment.deploySignal).toEqual({ check: 'Deploy / staging (web)' });
  });

  it('refuses a workflow that is not a bare file name under .github/workflows/', () => {
    for (const workflow of [
      '.github/workflows/deploy.yml',
      'deploy',
      'Deploy to staging',
      'deploy.yml ',
      '',
      12345,
      null,
    ]) {
      expect(deploySignalFaults({ workflow })).toEqual([
        "floor.environment.deploySignal.workflow must be a workflow file name under .github/workflows/, such as 'deploy.yml', with no directory",
      ]);
    }
  });

  it('refuses a check that is not a name', () => {
    for (const check of ['', '   ', 7, null, ['Deploy']]) {
      expect(deploySignalFaults({ check })).toEqual([
        "floor.environment.deploySignal.check must be the check's name as GitHub shows it on the commit",
      ]);
    }
  });

  it('refuses a selector that names both signals, neither, or something else', () => {
    const shape =
      "floor.environment.deploySignal must be { workflow: 'deploy.yml' } or { check: 'the check name' }";
    expect(deploySignalFaults({ workflow: 'deploy.yml', check: 'Deploy' })).toEqual([
      'floor.environment.deploySignal must name a workflow or a check, not both',
    ]);
    for (const signal of [{}, null, 'deploy.yml', ['deploy.yml'], 3, true])
      expect(deploySignalFaults(signal)).toEqual([shape]);
    expect(deploySignalFaults({ workflw: 'deploy.yml' })).toEqual([
      'floor.environment.deploySignal has unknown key(s): workflw',
      shape,
    ]);
    expect(deploySignalFaults({ check: 'Deploy', branch: 'main' })).toEqual([
      'floor.environment.deploySignal has unknown key(s): branch',
    ]);
  });

  it('reports a malformed selector as a fault of the floor block', () => {
    expect(resolve({ workflow: 'deploy' }).faults).toHaveLength(1);
    expect(resolve('deploy.yml').faults).toHaveLength(1);
    expect(resolve(null).faults).toHaveLength(1);
  });
});
