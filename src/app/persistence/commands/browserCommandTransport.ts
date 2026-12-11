import { managementCommandProtocol, maximumManagementCommandBytes, type ManagementCommand, type ManagementCommandTransport } from '../../../domain/managementCommands';
import type { PilotAccess } from '../../../domain/types';

const responseLimit = 256 * 1024;

export async function readBoundedJsonResponse(response: Response, maximumBytes: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The response body is unavailable.');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0; let source = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maximumBytes) { await reader.cancel(); throw new Error('The response exceeded its byte limit.'); }
      source += decoder.decode(chunk.value, { stream: true });
    }
    source += decoder.decode();
  } finally { reader.releaseLock(); }
  return JSON.parse(source) as unknown;
}

/** Browser HTTP boundary; credentials are obtained afresh and never enter the journal. */
export function createBrowserCommandTransport(options: {
  baseUrl: string; getAccess: () => PilotAccess | undefined; fetch?: typeof fetch; getSupportedTypes?: () => readonly ManagementCommand['type'][];
}) {
  const fetchRequest = options.fetch ?? fetch;
  const request = async (path: string, body?: unknown): Promise<unknown> => {
    const access = options.getAccess();
    if (!access?.authorizationCode) return { ok: false, httpStatus: 401 };
    const serialized = body === undefined ? undefined : JSON.stringify(body);
    if (serialized && new TextEncoder().encode(serialized).length > maximumManagementCommandBytes) {
      return { ok: false, httpStatus: 413, code: 'COMMAND_TOO_LARGE' };
    }
    try {
      const response = await fetchRequest(`${options.baseUrl.replace(/\/$/, '')}${path}`, {
        method: body === undefined ? 'GET' : 'POST', body: serialized,
        headers: { 'content-type': 'application/json', 'x-orbit-api-key': access.authorizationCode,
          'x-orbit-management-protocol': managementCommandProtocol }, signal: AbortSignal.timeout(15_000)
      });
      const payload = await readBoundedJsonResponse(response, responseLimit);
      if (response.ok) return payload;
      const retry = response.headers.get('retry-after');
      const seconds = retry === null ? Number.NaN : Number(retry);
      const retryAfterMs = Number.isFinite(seconds) ? Math.max(0, seconds * 1000)
        : retry ? Math.max(0, Date.parse(retry) - Date.now()) : 0;
      const details = typeof payload === 'object' && payload !== null && !Array.isArray(payload) ? payload : {};
      return { ...details, ok: false, httpStatus: response.status,
        ...(Number.isFinite(retryAfterMs) ? { retryAfterMs: Math.min(24 * 60 * 60_000, retryAfterMs) } : {}) };
    } catch { return { ok: false, httpStatus: 0, code: 'COMMAND_TRANSPORT_UNCONFIRMED' }; }
  };
  const transport: ManagementCommandTransport = {
    execute: (command) => request('/management/commands', command),
    changes: (afterRevision, limit) => request(`/management/changes?afterRevision=${afterRevision}&limit=${limit}&supportedTypes=${(options.getSupportedTypes?.() ?? ['waitlist.arrive', 'profile.checkIn']).join(',')}`),
    lookup: (operationId) => request(`/management/commands/${encodeURIComponent(operationId)}/receipt`),
    cancel: (command) => request(`/management/commands/${encodeURIComponent(command.operationId)}/cancel`, command)
  };
  return { transport, capabilities: (supportedTypes?: readonly ManagementCommand['type'][]) => request(`/state/capabilities${supportedTypes ? `?supportedTypes=${supportedTypes.join(',')}` : ''}`) };
}
