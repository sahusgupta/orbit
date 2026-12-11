import { describe, expect, it, vi } from 'vitest';
import { createBrowserCommandTransport, readBoundedJsonResponse } from './browserCommandTransport';
import { managementCommandProtocol, type ProfileCheckInCommand, type WaitlistArrivalCommand } from '../../../domain/managementCommands';
import type { PilotAccess } from '../../../domain/types';

const command: WaitlistArrivalCommand = { protocol: managementCommandProtocol, accountKey: 'synthetic-venue', operationId: 'arrival:one',
  type: 'waitlist.arrive', interestId: 'interest-one', precondition: { status: 'Interested', gameId: 'game-one', timestamp: '2026-11-03T12:00:00.000Z' } };
const access = (code: string): PilotAccess => ({ authorized: true, authorizationCode: code, licenseId: 'synthetic-venue', expiresAt: '2099-12-31', activatedAt: '2026-11-03T12:00:00.000Z' });

describe('browser management command transport', () => {
  it('sends only bounded domain intent and obtains current credentials for each retry', async () => {
    let current = access('local-test-one');
    const fetchRequest = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ok: true })));
    const { transport } = createBrowserCommandTransport({ baseUrl: 'http://127.0.0.1:4629/', getAccess: () => current, fetch: fetchRequest });
    await transport.execute(command); current = access('local-test-refreshed'); await transport.execute(command);
    expect(fetchRequest).toHaveBeenCalledTimes(2);
    expect(fetchRequest.mock.calls[0][0]).toBe('http://127.0.0.1:4629/management/commands');
    expect(fetchRequest.mock.calls.map((call) => new Headers(call[1]?.headers).get('x-orbit-api-key'))).toEqual(['local-test-one', 'local-test-refreshed']);
    expect(fetchRequest.mock.calls.every((call) => new Headers(call[1]?.headers).get('x-orbit-management-protocol') === managementCommandProtocol)).toBe(true);
    expect(JSON.parse(String(fetchRequest.mock.calls[0][1]?.body))).toEqual(command);
    expect(new TextEncoder().encode(String(fetchRequest.mock.calls[0][1]?.body)).length).toBeLessThan(512);
  });

  it('does not send a credentialless request or an oversized multibyte command', async () => {
    let current: PilotAccess | undefined;
    const fetchRequest = vi.fn<typeof fetch>();
    const { transport } = createBrowserCommandTransport({ baseUrl: 'http://127.0.0.1:4629', getAccess: () => current, fetch: fetchRequest });
    expect(await transport.execute(command)).toMatchObject({ ok: false, httpStatus: 401 });
    current = access('local-test');
    expect(await transport.execute({ ...command, interestId: '♠'.repeat(6000) })).toMatchObject({ ok: false, httpStatus: 413 });
    expect(fetchRequest).not.toHaveBeenCalled();
  });

  it('preserves server retry guidance and privacy reconciliation without accepting an HTTP error as a commit', async () => {
    const fetchRequest = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ok: true, checkpointRequired: true, operationStatus: 'committed', operationId: command.operationId, revision: 8 }), { status: 409, headers: { 'retry-after': '12' } }));
    const { transport } = createBrowserCommandTransport({ baseUrl: 'http://127.0.0.1:4629', getAccess: () => access('local-test'), fetch: fetchRequest });
    expect(await transport.lookup(command.operationId)).toMatchObject({ ok: false, httpStatus: 409, checkpointRequired: true, operationStatus: 'committed', revision: 8, retryAfterMs: 12000 });
    expect(fetchRequest.mock.calls[0][0]).toBe('http://127.0.0.1:4629/management/commands/arrival%3Aone/receipt');
  });

  it('cancels an oversized streaming response before reading the rest and rejects malformed UTF-8', async () => {
    const cancel = vi.fn();
    let pulls = 0;
    const response = new Response(new ReadableStream<Uint8Array>({ pull(controller) { pulls += 1; controller.enqueue(new Uint8Array(4096)); }, cancel }));
    await expect(readBoundedJsonResponse(response, 1000)).rejects.toThrow('byte limit');
    expect(cancel).toHaveBeenCalledOnce(); expect(pulls).toBeLessThanOrEqual(2);
    await expect(readBoundedJsonResponse(new Response(new Uint8Array([0xff])), 1000)).rejects.toThrow();
  });

  it('transports the exact profile envelope and explicitly negotiates both supported bounded feed kinds', async () => {
    const checkIn: ProfileCheckInCommand = { protocol: managementCommandProtocol, accountKey: command.accountKey, operationId: 'checkin:one',
      type: 'profile.checkIn', profileId: 'profile-one', precondition: { activeSessionId: null, activeInterest: null } };
    const fetchRequest = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ok: true })));
    const { transport } = createBrowserCommandTransport({ baseUrl: 'http://127.0.0.1:4629', getAccess: () => access('local-test'), fetch: fetchRequest });
    await transport.execute(checkIn); await transport.changes(7, 50); await transport.cancel(checkIn);
    expect(JSON.parse(String(fetchRequest.mock.calls[0][1]?.body))).toEqual(checkIn);
    expect(fetchRequest.mock.calls[1][0]).toBe('http://127.0.0.1:4629/management/changes?afterRevision=7&limit=50&supportedTypes=waitlist.arrive,profile.checkIn');
    expect(fetchRequest.mock.calls[2][0]).toBe('http://127.0.0.1:4629/management/commands/checkin%3Aone/cancel');
    expect(JSON.parse(String(fetchRequest.mock.calls[2][1]?.body))).toEqual(checkIn);
  });
});
