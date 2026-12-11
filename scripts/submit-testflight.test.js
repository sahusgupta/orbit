import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { pinnedEasCli, run } = require('../player-app/scripts/submit-testflight.cjs');
const easRequire = createRequire(pinnedEasCli);
const { Parser } = easRequire('@oclif/core');
const BuildView = easRequire('../build/commands/build/view').default;
const Submit = easRequire('../build/commands/submit').default;
const sourceSha = 'a'.repeat(40);
const buildId = 'build_12345678';
const projectId = 'bb2059b7-91b3-4a6b-a66e-d5618e794fd3';
const arguments_ = [
  '--build-id', buildId,
  '--source-sha', sourceSha,
  '--confirm', 'UPLOAD_EXACT_TESTFLIGHT_BUILD'
];

function verifiedBuildSpawn(overrides = {}) {
  return vi.fn()
    .mockReturnValueOnce({ status: 0, stdout: `${sourceSha}\n` })
    .mockReturnValueOnce({ status: 0, stdout: JSON.stringify({
      id: buildId, gitCommitHash: sourceSha, platform: 'IOS', status: 'FINISHED', buildProfile: 'production',
      distribution: 'STORE', isForIosSimulator: false, appIdentifier: 'com.caminuslabs.orbit',
      appVersion: '1.0.0', appBuildVersion: '7',
      app: { id: projectId, slug: 'tabletalk-player', ownerAccount: { name: 'saussy' } },
      ...overrides
    }) })
    .mockReturnValueOnce({ status: 0 });
}

describe('exact TestFlight submission guard', () => {
  it('passes build query arguments accepted by the locked EAS CLI parser', async () => {
    const spawn = verifiedBuildSpawn();
    expect(run(arguments_, spawn)).toBe(0);
    const queryArguments = spawn.mock.calls[1][1].slice(2);
    const parsed = await Parser.parse(queryArguments, {
      args: BuildView.args,
      flags: BuildView.flags,
      strict: true
    });
    expect(parsed.args.BUILD_ID).toBe(buildId);
    expect(parsed.flags.json).toBe(true);
  });

  it('uses the repository-locked EAS CLI and submits only the verified build ID', () => {
    const spawn = vi.fn()
      .mockReturnValueOnce({ status: 0, stdout: `${sourceSha}\n` })
      .mockReturnValueOnce({
        status: 0,
        stdout: JSON.stringify({
          id: buildId,
          gitCommitHash: sourceSha,
          platform: 'IOS',
          status: 'FINISHED',
          buildProfile: 'production',
          distribution: 'STORE',
          isForIosSimulator: false,
          appIdentifier: 'com.caminuslabs.orbit',
          appVersion: '1.0.0',
          appBuildVersion: '7',
          app: { id: projectId, slug: 'tabletalk-player', ownerAccount: { name: 'saussy' } }
        })
      })
      .mockReturnValueOnce({ status: 0 });

    expect(run(arguments_, spawn)).toBe(0);
    expect(path.normalize(pinnedEasCli)).toContain(path.normalize('node_modules/eas-cli/bin/run'));
    expect(spawn).toHaveBeenNthCalledWith(
      2,
      process.execPath,
      [pinnedEasCli, 'build:view', buildId, '--json'],
      { cwd: expect.stringMatching(/[\\/]player-app$/), encoding: 'utf8', shell: false }
    );
    expect(spawn).toHaveBeenNthCalledWith(
      3,
      process.execPath,
      [pinnedEasCli, 'submit', '--platform', 'ios', '--profile', 'production', '--id', buildId],
      { cwd: expect.stringMatching(/[\\/]player-app$/), stdio: 'inherit', shell: false }
    );
  });

  it('stops before submission when EAS reports a different source commit', () => {
    const spawn = vi.fn()
      .mockReturnValueOnce({ status: 0, stdout: `${sourceSha}\n` })
      .mockReturnValueOnce({
        status: 0,
        stdout: JSON.stringify({
          id: buildId,
          gitCommitHash: 'b'.repeat(40),
          platform: 'IOS',
          status: 'FINISHED',
          buildProfile: 'production',
          distribution: 'STORE',
          isForIosSimulator: false,
          appIdentifier: 'com.caminuslabs.orbit',
          appVersion: '1.0.0',
          appBuildVersion: '7',
          app: { id: projectId, slug: 'tabletalk-player', ownerAccount: { name: 'saussy' } }
        })
      });

    expect(() => run(arguments_, spawn)).toThrow('does not match --source-sha');
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('rejects a finished iOS build from a different EAS project before submission', () => {
    const spawn = vi.fn()
      .mockReturnValueOnce({ status: 0, stdout: `${sourceSha}\n` })
      .mockReturnValueOnce({
        status: 0,
        stdout: JSON.stringify({
          id: buildId,
          gitCommitHash: sourceSha,
          platform: 'IOS',
          status: 'FINISHED',
          buildProfile: 'production',
          distribution: 'STORE',
          isForIosSimulator: false,
          appIdentifier: 'com.caminuslabs.orbit',
          appVersion: '1.0.0',
          appBuildVersion: '7',
          app: { id: 'different-project', slug: 'tabletalk-player', ownerAccount: { name: 'saussy' } }
        })
      });

    expect(() => run(arguments_, spawn)).toThrow('does not belong to the configured Orbit Player project identity');
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('rejects a historical bundle candidate before any TestFlight submission', () => {
    const spawn = vi.fn()
      .mockReturnValueOnce({ status: 0, stdout: `${sourceSha}\n` })
      .mockReturnValueOnce({ status: 0, stdout: JSON.stringify({
        id: buildId, gitCommitHash: sourceSha, platform: 'IOS', status: 'FINISHED', buildProfile: 'production',
        distribution: 'STORE', isForIosSimulator: false, appIdentifier: 'com.orbit.player', appVersion: '1.0.0', appBuildVersion: '7',
        app: { id: projectId, slug: 'tabletalk-player', ownerAccount: { name: 'saussy' } }
      }) });
    expect(() => run(arguments_, spawn)).toThrow('identity or marketing version does not match');
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('selects only named groups and disables automatic group setup when requested', () => {
    const spawn = verifiedBuildSpawn();
    expect(run([
      ...arguments_, '--groups', 'Orbit Wallet Preview', '--groups', 'Release QA', '--no-auto-testflight-setup'
    ], spawn)).toBe(0);
    expect(spawn).toHaveBeenNthCalledWith(
      3,
      process.execPath,
      [
        pinnedEasCli, 'submit', '--platform', 'ios', '--profile', 'production', '--id', buildId,
        '--groups', 'Orbit Wallet Preview', '--groups', 'Release QA', '--no-auto-testflight-setup'
      ],
      { cwd: expect.stringMatching(/[\\/]player-app$/), stdio: 'inherit', shell: false }
    );
  });

  it('forwards non-interactive exact-build submission options accepted by the locked EAS parser', async () => {
    const spawn = verifiedBuildSpawn();
    expect(run([
      ...arguments_, '--groups', 'Orbit Wallet Preview', '--no-auto-testflight-setup', '--non-interactive'
    ], spawn)).toBe(0);
    expect(spawn).toHaveBeenNthCalledWith(
      3,
      process.execPath,
      [
        pinnedEasCli, 'submit', '--platform', 'ios', '--profile', 'production', '--id', buildId,
        '--groups', 'Orbit Wallet Preview', '--no-auto-testflight-setup', '--non-interactive'
      ],
      { cwd: expect.stringMatching(/[\\/]player-app$/), stdio: 'inherit', shell: false }
    );
    const parsed = await Parser.parse(spawn.mock.calls[2][1].slice(2), {
      args: Submit.args, flags: Submit.flags, strict: true
    });
    expect(parsed.flags).toMatchObject({
      platform: 'ios', profile: 'production', id: buildId, groups: ['Orbit Wallet Preview'],
      'auto-testflight-setup': false, 'non-interactive': true
    });
  });

  it('retains source verification before non-interactive submission', () => {
    const spawn = verifiedBuildSpawn({ gitCommitHash: 'b'.repeat(40) });
    expect(() => run([
      ...arguments_, '--groups', 'Orbit Wallet Preview', '--no-auto-testflight-setup', '--non-interactive'
    ], spawn)).toThrow('does not match --source-sha');
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, '', '   ', '--latest', '  --latest', 'Group\nName', 'Group\0Name', 'Group\tName'])(
    'rejects invalid group name %j before invoking external tools',
    (group) => {
      const spawn = vi.fn();
      const options = group === undefined ? ['--groups'] : ['--groups', group];
      expect(() => run([...arguments_, ...options], spawn)).toThrow('non-empty internal TestFlight group name');
      expect(spawn).not.toHaveBeenCalled();
    }
  );

  it('retains exact-source protection when a group is selected', () => {
    const spawn = verifiedBuildSpawn({ gitCommitHash: 'b'.repeat(40) });
    expect(() => run([
      ...arguments_, '--groups', 'Orbit Wallet Preview', '--no-auto-testflight-setup'
    ], spawn)).toThrow('does not match --source-sha');
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});
