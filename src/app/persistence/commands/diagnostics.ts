import { managementCommandProtocol } from '../../../domain/managementCommands';
import type { ManagementCommandStatus } from './controller';

type Fields = Record<string, string | number | boolean>;
const boundedNumber = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.round(value))) : 0;

/** Fixed metadata allowlist: no state, credentials, customer fields, or raw operation identities. */
export async function createCommandDiagnostics(options: {
  accountKey: string; clientVersion: string; emit: (fields: Fields) => void; now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const reference = async (source: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))),
    (value) => value.toString(16).padStart(2, '0')).join('').slice(0, 24);
  const tenantRef = await reference(options.accountKey);
  const base = { protocol: managementCommandProtocol, clientVersion: options.clientVersion.slice(0, 64), tenantRef };
  const emit = (fields: Fields) => { try { options.emit({ ...base, ...fields }); } catch { /* Diagnostics cannot affect durable intent. */ } };
  let previousStatus = '';
  let reportedAt = 0;
  return {
    async request(kind: 'execute' | 'lookup' | 'cancel', operationId: string, commandBytes: number, action: () => Promise<unknown>) {
      const started = now();
      const operationRef = await reference(operationId).catch(() => 'unavailable');
      try {
        const result = await action();
        const record = typeof result === 'object' && result !== null ? result : undefined;
        const httpStatus = record ? Reflect.get(record, 'httpStatus') : undefined;
        emit({ stage: 'transport-response', request: kind, operationRef, commandBytes: boundedNumber(commandBytes),
          requestDurationMs: boundedNumber(now() - started), httpStatus: typeof httpStatus === 'number' ? boundedNumber(httpStatus) : 0 });
        return result;
      } catch (error) {
        emit({ stage: 'transport-unconfirmed', request: kind, operationRef, commandBytes: boundedNumber(commandBytes), requestDurationMs: boundedNumber(now() - started) });
        throw error;
      }
    },
    local(started: number, queued: boolean, error?: unknown) {
      const candidate = error instanceof Error && 'code' in error ? error.code : undefined;
      emit({ stage: queued ? 'locally-queued' : 'local-persistence-rejected', localDurationMs: boundedNumber(now() - started),
        ...(typeof candidate === 'string' && /^[A-Z0-9_]{1,64}$/.test(candidate) ? { code: candidate } : {}) });
    },
    status(status: ManagementCommandStatus) {
      const signature = [status.ready, status.pendingCount, status.queueBytes, status.authRequired, status.conflicts.length,
        status.publicationStatus, status.capacityWarning, Math.floor(status.oldestPendingAgeMs / 300_000)].join(':');
      if (signature === previousStatus && now() - reportedAt < 60_000) return;
      previousStatus = signature; reportedAt = now();
      emit({ stage: 'queue-status', ready: status.ready, queueCount: boundedNumber(status.pendingCount), queueBytes: boundedNumber(status.queueBytes),
        oldestPendingAgeMs: boundedNumber(status.oldestPendingAgeMs), authRequired: status.authRequired,
        conflictCount: boundedNumber(status.conflicts.length), capacityWarning: status.capacityWarning,
        publication: status.publicationStatus, revision: boundedNumber(status.revision) });
    }
  };
}
