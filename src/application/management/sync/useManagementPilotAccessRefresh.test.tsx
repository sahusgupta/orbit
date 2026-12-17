/**
 * @vitest-environment jsdom
 */
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedState } from '../../../domain/state';
import type { AppState } from '../../../domain/types';
import type { PilotAccessValidationResult } from '../../../app/persistence/managementPersistence';
import { useManagementPilotAccessRefresh } from './useManagementPilotAccessRefresh';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const persistence = vi.hoisted(() => ({
  saveBrowserState: vi.fn(),
  saveDesktopState: vi.fn(),
  validate: vi.fn()
}));

vi.mock('../../../app/persistence/browserStateRepository', () => ({
  saveBrowserManagementState: persistence.saveBrowserState
}));

vi.mock('../../../app/persistence/managementPersistence', () => ({
  getManagementPilotAccessValidator: () => persistence.validate,
  saveDesktopManagementState: persistence.saveDesktopState
}));

const access = {
  authorized: true,
  authorizationCode: 'pilot-code',
  expiresAt: '2099-12-31T23:59:59.000Z',
  activatedAt: '2026-08-25T12:00:00.000Z',
  licenseId: 'club-one'
};

const buildState = (): AppState => ({
  ...structuredClone(seedState),
  settings: {
    ...structuredClone(seedState.settings),
    pilotAccess: access
  }
});

const RefreshHarness = ({
  getCurrentState,
  state,
  canMirrorState
}: {
  getCurrentState: () => AppState;
  state: AppState;
  canMirrorState?: () => boolean;
}) => {
  const [, setState] = useState(state);
  useManagementPilotAccessRefresh({ getCurrentState, setState, state, canMirrorState });
  return null;
};

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe('management pilot access refresh', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    persistence.saveBrowserState.mockReset();
    persistence.saveDesktopState.mockReset();
    persistence.saveDesktopState.mockResolvedValue({ ok: true });
    persistence.validate.mockReset();
    container = document.createElement('div');
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
  });

  it('publishes the latest state after deferred migration validation', async () => {
    let resolveValidation!: (result: PilotAccessValidationResult) => void;
    const deferredValidation = new Promise<PilotAccessValidationResult>((resolve) => {
      resolveValidation = resolve;
    });
    persistence.validate
      .mockReturnValueOnce(deferredValidation)
      .mockResolvedValueOnce({ ok: true, managed: true, active: true });
    const renderedState = buildState();
    let latestState = renderedState;

    await act(async () => {
      root.render(<RefreshHarness state={renderedState} getCurrentState={() => latestState} />);
      await flush();
    });
    latestState = {
      ...renderedState,
      settings: {
        ...renderedState.settings,
        staffAccounts: [{
          id: 'staff-latest',
          name: 'Latest Staff',
          role: 'Floor',
          pinSalt: 'salt',
          pinHash: 'hash',
          active: true,
          createdAt: '2026-08-25T12:01:00.000Z'
        }]
      }
    };

    await act(async () => {
      resolveValidation({ ok: true, managed: false, active: true });
      await flush();
    });

    expect(persistence.saveDesktopState).toHaveBeenCalledTimes(1);
    expect(persistence.saveDesktopState).toHaveBeenCalledWith(latestState);
    expect(persistence.validate).toHaveBeenCalledTimes(2);
  });

  it('does not publish a migration after the active account changes', async () => {
    let resolveValidation!: (result: PilotAccessValidationResult) => void;
    const deferredValidation = new Promise<PilotAccessValidationResult>((resolve) => {
      resolveValidation = resolve;
    });
    persistence.validate.mockReturnValueOnce(deferredValidation);
    const renderedState = buildState();
    const latestState: AppState = {
      ...renderedState,
      settings: {
        ...renderedState.settings,
        pilotAccess: { ...access, authorizationCode: 'other-pilot-code', licenseId: 'club-two' }
      }
    };

    await act(async () => {
      root.render(<RefreshHarness state={renderedState} getCurrentState={() => latestState} />);
      await flush();
    });
    await act(async () => {
      resolveValidation({ ok: true, managed: false, active: true });
      await flush();
    });

    expect(persistence.saveDesktopState).not.toHaveBeenCalled();
    expect(persistence.validate).toHaveBeenCalledTimes(1);
  });

  it('does not mirror unmanaged access when command mode becomes active during validation', async () => {
    let finish: (value: PilotAccessValidationResult) => void = () => { throw new Error('Validation did not begin.'); };
    persistence.validate.mockImplementation(() => new Promise<PilotAccessValidationResult>((resolve) => { finish = resolve; }));
    const state = buildState();
    await act(async () => root.render(<RefreshHarness state={state} getCurrentState={() => state} canMirrorState={() => true} />));
    await act(async () => root.render(<RefreshHarness state={state} getCurrentState={() => state} canMirrorState={() => false} />));
    await act(async () => { finish({ ok: true, managed: false, active: true }); await flush(); });
    expect(persistence.saveDesktopState).not.toHaveBeenCalled();
    expect(persistence.saveBrowserState).not.toHaveBeenCalled();
    expect(persistence.validate).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['unavailable', 'Unable to validate pilot access.'],
    ['timeout', 'The operation was aborted.'],
    ['401', 'Orbit API returned 401'],
    ['403', 'Orbit API returned 403']
  ])('does not start migration after a deferred %s advisory failure', async (_case, error) => {
    let finish: (value: PilotAccessValidationResult) => void = () => { throw new Error('Validation did not begin.'); };
    const failure: PilotAccessValidationResult = { ok: false, managed: false, active: false, error };
    persistence.validate.mockReturnValueOnce(new Promise<PilotAccessValidationResult>((resolve) => { finish = resolve; }))
      .mockResolvedValue(failure);
    const state = buildState();
    await act(async () => root.render(<RefreshHarness state={state} getCurrentState={() => state} canMirrorState={() => true} />));
    await act(async () => { finish(failure); await flush(); });

    expect(persistence.saveDesktopState).not.toHaveBeenCalled();
    expect(persistence.saveBrowserState).not.toHaveBeenCalled();
    expect(persistence.validate).toHaveBeenCalledTimes(1);
  });

  it('does not migrate an explicitly inactive unmanaged license after a deferred advisory result', async () => {
    let finish: (value: PilotAccessValidationResult) => void = () => { throw new Error('Validation did not begin.'); };
    const inactive: PilotAccessValidationResult = { ok: true, managed: false, active: false };
    persistence.validate.mockReturnValueOnce(new Promise<PilotAccessValidationResult>((resolve) => { finish = resolve; }))
      .mockResolvedValue(inactive);
    const state = buildState();
    await act(async () => root.render(<RefreshHarness state={state} getCurrentState={() => state} canMirrorState={() => true} />));
    expect(persistence.saveDesktopState).not.toHaveBeenCalled();
    await act(async () => { finish(inactive); await flush(); });
    expect(persistence.saveDesktopState).not.toHaveBeenCalled();
    expect(persistence.saveBrowserState).not.toHaveBeenCalled();
    expect(persistence.validate).toHaveBeenCalledTimes(1);
  });

  it('merges valid renewal metadata with operator edits without submitting a full-state save', async () => {
    let finishValidation: (value: PilotAccessValidationResult) => void = () => { throw new Error('Validation did not begin.'); };
    let edit: (value: string) => void = () => { throw new Error('Operator state was not mounted.'); };
    const initial = buildState();
    let current = initial;
    persistence.validate.mockReturnValueOnce(new Promise<PilotAccessValidationResult>((resolve) => { finishValidation = resolve; }));
    function LiveRefreshHarness() {
      const [value, setValue] = useState(initial);
      current = value;
      edit = (script) => setValue((previous) => ({ ...previous, scriptTemplates: [script] }));
      useManagementPilotAccessRefresh({ getCurrentState: () => current, setState: setValue, state: value, canMirrorState: () => true });
      return null;
    }
    await act(async () => root.render(<LiveRefreshHarness />));
    await act(async () => edit('Operator edit before renewal'));
    await act(async () => {
      finishValidation({ ok: true, managed: true, active: true, license: {
        accountKey: 'club-one', licenseId: 'club-one', status: 'active', expiresAt: '2099-12-31T23:59:59.999Z'
      } });
      await flush();
    });
    expect(persistence.saveBrowserState).toHaveBeenCalledWith(expect.objectContaining({ scriptTemplates: ['Operator edit before renewal'] }));
    expect(persistence.saveDesktopState).not.toHaveBeenCalled();
    await act(async () => edit('Operator edit after renewal'));

    expect(current.scriptTemplates).toEqual(['Operator edit after renewal']);
    expect(current.settings.pilotAccess).toMatchObject({ serverManaged: true, expiresAt: '2099-12-31T23:59:59.999Z' });
    expect(persistence.saveDesktopState).not.toHaveBeenCalled();
    expect(persistence.validate).toHaveBeenCalledTimes(1);
  });

  it('adopts a matching renewal without mirroring an optimistic command snapshot', async () => {
    const state = buildState();
    persistence.validate.mockResolvedValue({ ok: true, managed: true, active: true, license: {
      accountKey: 'club-one', licenseId: 'club-one', status: 'active', expiresAt: '2099-12-31T23:59:59.999Z'
    } });
    await act(async () => { root.render(<RefreshHarness state={state} getCurrentState={() => state} canMirrorState={() => false} />); await flush(); });
    expect(persistence.validate).toHaveBeenCalledTimes(1);
    expect(persistence.saveDesktopState).not.toHaveBeenCalled();
    expect(persistence.saveBrowserState).not.toHaveBeenCalled();
  });

  it('adopts a matching active server-managed renewal into browser metadata without a full-state save', async () => {
    const renderedState = buildState();
    renderedState.settings.pilotAccess = {
      ...access,
      expiresAt: '2026-08-22'
    };
    persistence.validate.mockResolvedValue({
      ok: true,
      managed: true,
      active: true,
      license: {
        accountKey: 'club-one',
        licenseId: 'club-one',
        issuedTo: 'Fixture Club',
        status: 'active',
        expiresAt: '2099-12-31T23:59:59.999Z'
      }
    });

    await act(async () => {
      root.render(<RefreshHarness state={renderedState} getCurrentState={() => renderedState} />);
      await flush();
    });

    const expectedAccess = expect.objectContaining({
      authorizationCode: 'pilot-code',
      licenseId: 'club-one',
      expiresAt: '2099-12-31T23:59:59.999Z',
      serverManaged: true
    });
    expect(persistence.saveBrowserState).toHaveBeenCalledWith(expect.objectContaining({
      settings: expect.objectContaining({ pilotAccess: expectedAccess })
    }));
    expect(persistence.saveDesktopState).not.toHaveBeenCalled();
  });

  it.each([
    ['inactive', {
      ok: true,
      managed: true,
      active: false,
      license: {
        accountKey: 'club-one',
        licenseId: 'club-one',
        status: 'revoked',
        expiresAt: '2099-12-31T23:59:59.999Z'
      }
    }],
    ['wrong account', {
      ok: true,
      managed: true,
      active: true,
      license: {
        accountKey: 'club-two',
        licenseId: 'club-two',
        status: 'active',
        expiresAt: '2099-12-31T23:59:59.999Z'
      }
    }],
    ['wrong license identity', {
      ok: true,
      managed: true,
      active: true,
      license: {
        accountKey: 'club-one',
        licenseId: 'different-license',
        status: 'active',
        expiresAt: '2099-12-31T23:59:59.999Z'
      }
    }],
    ['missing status', {
      ok: true,
      managed: true,
      active: true,
      license: {
        accountKey: 'club-one',
        licenseId: 'club-one',
        expiresAt: '2099-12-31T23:59:59.999Z'
      }
    }]
  ])('does not adopt an %s server response', async (_case, result) => {
    persistence.validate.mockResolvedValue(result);
    const renderedState = buildState();

    await act(async () => {
      root.render(<RefreshHarness state={renderedState} getCurrentState={() => renderedState} />);
      await flush();
    });

    expect(persistence.saveBrowserState).not.toHaveBeenCalled();
    expect(persistence.saveDesktopState).not.toHaveBeenCalled();
  });
});
