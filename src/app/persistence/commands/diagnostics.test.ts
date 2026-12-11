import { describe, expect, it } from 'vitest';
import { createCommandDiagnostics } from './diagnostics';
import type { ManagementCommandStatus } from './controller';

const status = (): ManagementCommandStatus => ({ ready: true, pendingCount: 1, queueBytes: 500, capacityWarning: false, oldestPendingAgeMs: 100,
  authRequired: false, conflicts: [], operations: [], publicationDelayed: true, publicationStatus: 'pending', revision: 4 });

describe('privacy-safe command diagnostics', () => {
  it('correlates bounded requests without logging identities, response bodies or customer data', async () => {
    let now = 100; const events: Array<Record<string, string | number | boolean>> = [];
    const diagnostics = await createCommandDiagnostics({ accountKey: 'private-tenant-identifier', clientVersion: '0.1.15', emit: (event) => events.push(event), now: () => now });
    const result = { ok: true, playerName: 'Sensitive synthetic name', authorizationCode: 'synthetic-secret' };
    expect(await diagnostics.request('execute', 'private-operation-identifier', 253, async () => { now = 130; return result; })).toBe(result);
    expect(events[0]).toMatchObject({ protocol: 'management-commands-v1', clientVersion: '0.1.15', stage: 'transport-response', commandBytes: 253, requestDurationMs: 30 });
    expect(events[0].operationRef).toMatch(/^[a-f0-9]{24}$/);
    expect(JSON.stringify(events)).not.toMatch(/private-|Sensitive|synthetic-secret|authorizationCode/);
  });

  it('rate-limits unchanged queue reports while reporting auth, capacity and publication transitions immediately', async () => {
    let now = 100; const events: Array<Record<string, string | number | boolean>> = [];
    const diagnostics = await createCommandDiagnostics({ accountKey: 'synthetic', clientVersion: '0.1.15', emit: (event) => events.push(event), now: () => now });
    const value = status(); diagnostics.status(value); diagnostics.status(value); expect(events).toHaveLength(1);
    value.authRequired = true; diagnostics.status(value); expect(events).toHaveLength(2);
    value.capacityWarning = true; diagnostics.status(value); expect(events).toHaveLength(3);
    value.publicationStatus = 'failed'; diagnostics.status(value); expect(events).toHaveLength(4);
    now += 60000; diagnostics.status(value); expect(events).toHaveLength(5);
  });

  it('cannot replace a committed local outcome when diagnostic delivery fails', async () => {
    const diagnostics = await createCommandDiagnostics({ accountKey: 'synthetic', clientVersion: '0.1.15', emit: () => { throw new Error('Synthetic diagnostic failure'); } });
    expect(() => diagnostics.local(0, true)).not.toThrow();
    await expect(diagnostics.request('cancel', 'retained-operation', 0, async () => ({ ok: true }))).resolves.toEqual({ ok: true });
  });
});
