import { describe, expect, it, vi } from 'vitest';
import { runProfileCheckInAction } from './profileCheckInAction';

const result = (confirmed: boolean, foreground = false) => ({ confirmed, foreground, serverCommitted: true, preferredGameId: 'game-one' });
const actions = () => ({ setStatus: vi.fn(), onConfirmed: vi.fn() });

describe('profile command directory response boundary', () => {
  it('distinguishes a durable server result from canonical recovery without reopening a table prompt', async () => {
    const ui = actions();
    await expect(runProfileCheckInAction({ isCurrent: () => true, checkInProfile: async () => result(false) }, 'profile-one', ui)).resolves.toBe(false);
    expect(ui.setStatus).toHaveBeenCalledWith({ state: 'saving', message: 'Server saved; recovering check-in updates' });
    expect(ui.onConfirmed).not.toHaveBeenCalled();
  });

  it('reports a recovered confirmation without a foreground prompt', async () => {
    const ui = actions();
    await expect(runProfileCheckInAction({ isCurrent: () => true, checkInProfile: async () => result(true) }, 'profile-one', ui)).resolves.toBe(true);
    expect(ui.setStatus).toHaveBeenCalledWith({ state: 'saved', message: 'Check-in confirmed by server' });
    expect(ui.onConfirmed).not.toHaveBeenCalled();
  });

  it('does not apply a late success or table prompt to a different account screen', async () => {
    const ui = actions(); let live = true;
    let release: (value: ReturnType<typeof result>) => void = () => undefined;
    const pending = runProfileCheckInAction({ isCurrent: () => live, checkInProfile: () => new Promise((resolve) => { release = resolve; }) }, 'profile-one', ui);
    live = false; release(result(true, true));
    await expect(pending).resolves.toBe(false);
    expect(ui.setStatus).not.toHaveBeenCalled(); expect(ui.onConfirmed).not.toHaveBeenCalled();
  });

  it('does not overwrite a different account screen with a late failure', async () => {
    const ui = actions(); let live = true;
    let reject: (reason: Error) => void = () => undefined;
    const pending = runProfileCheckInAction({ isCurrent: () => live, checkInProfile: () => new Promise((_resolve, fail) => { reject = fail; }) }, 'profile-one', ui);
    live = false; reject(new Error('Synthetic original account failure.'));
    await expect(pending).resolves.toBe(false);
    expect(ui.setStatus).not.toHaveBeenCalled(); expect(ui.onConfirmed).not.toHaveBeenCalled();
  });
});
