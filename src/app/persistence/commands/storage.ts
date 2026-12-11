import { ManagementCommandError } from './protocol';

export const maximumCommandQueueBytes = 16 * 1024 * 1024;
export const maximumPendingCommands = 1000;
export const maximumCanonicalCommandProofs = 500;
export type CommandCipher = { iv: ArrayBuffer; ciphertext: ArrayBuffer };
export type CommandScopeHead = { version: number; accountRef: string; pendingCount: number; byteCount: number; metadata: CommandCipher };
export type CommandStoredRow = { key: string; value: CommandCipher };
export const validateCommandScopeHead = (head: CommandScopeHead) => {
  if (!head || !Number.isSafeInteger(head.version) || head.version < 1 || !/^[a-f0-9]{64}$/.test(head.accountRef)
    || !Number.isSafeInteger(head.pendingCount) || head.pendingCount < 0 || head.pendingCount > maximumPendingCommands
    || !Number.isSafeInteger(head.byteCount) || head.byteCount < 0 || head.byteCount > maximumCommandQueueBytes
    || !head.metadata || !(head.metadata.iv instanceof ArrayBuffer) || head.metadata.iv.byteLength !== 12
    || !(head.metadata.ciphertext instanceof ArrayBuffer) || head.metadata.ciphertext.byteLength < 16 || head.metadata.ciphertext.byteLength > 32_784
    || head.byteCount < head.metadata.iv.byteLength + head.metadata.ciphertext.byteLength + 256) {
    throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'Protected command storage counters are invalid. Retain the app data for recovery.');
  }
};
export const getCommandStorageTotals = (heads: readonly CommandScopeHead[]) => {
  if (heads.length > 32) throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'Protected command storage exceeds its account-scope budget.');
  let pendingCount = 0; let byteCount = 0;
  for (const head of heads) { validateCommandScopeHead(head); pendingCount += head.pendingCount; byteCount += head.byteCount; }
  if (pendingCount > maximumPendingCommands || byteCount > maximumCommandQueueBytes) throw new ManagementCommandError('COMMAND_STORAGE_INVALID', 'Protected command storage exceeds its global budget. Existing work has been retained.');
  return { pendingCount, byteCount };
};
export type ManagementCommandBackend = {
  getKey: () => Promise<CryptoKey | undefined>;
  ensureKey: (candidate: CryptoKey) => Promise<CryptoKey>;
  head: (scope: string) => Promise<CommandScopeHead | undefined>;
  heads: () => Promise<Array<{ scope: string; head: CommandScopeHead }>>;
  get: (scope: string, key: string) => Promise<CommandCipher | undefined>;
  list: (scope: string, prefix?: 'command:' | 'projection:' | 'profile-projection:' | 'canonical:') => Promise<CommandStoredRow[]>;
  commit: (scope: string, expectedVersion: number | null, head: CommandScopeHead, puts: CommandStoredRow[], deletes: string[]) => Promise<boolean>;
};

export function createIndexedDbCommandBackend(factory: IDBFactory = indexedDB, name = 'orbit-management-commands-v1'): ManagementCommandBackend {
  let opened: Promise<IDBDatabase> | undefined;
  const open = () => opened ??= new Promise((resolve, reject) => {
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('keys'); request.result.createObjectStore('heads');
      const records = request.result.createObjectStore('records', { keyPath: 'id' });
      records.createIndex('scope', 'scope'); records.createIndex('scope-kind', ['scope', 'kind']);
    };
    request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); opened = undefined; }; resolve(request.result); };
    request.onerror = () => { opened = undefined; reject(request.error); };
    request.onblocked = () => { opened = undefined; reject(new ManagementCommandError('COMMAND_STORAGE_BLOCKED', 'Close other Orbit tabs and retry protected command storage.')); };
  });
  const transact = async <T>(stores: string[], mode: IDBTransactionMode, action: (transaction: IDBTransaction, finish: (value: T) => void, abort: (error: Error) => void) => void): Promise<T> => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let value: T;
      let failure: Error | undefined;
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(failure || tx.error || new Error('The command transaction did not commit.'));
      tx.onerror = () => { /* Abort reports the actual persistence failure. */ };
      try { action(tx, (result) => { value = result; }, (error) => { failure = error; tx.abort(); }); }
      catch (error) { failure = error instanceof Error ? error : new Error('The command transaction failed.'); tx.abort(); }
    });
  };
  return {
    getKey: () => transact(['keys'], 'readonly', (tx, finish) => { const request = tx.objectStore('keys').get('encryption'); request.onsuccess = () => finish(request.result); }),
    ensureKey: (candidate) => transact(['keys'], 'readwrite', (tx, finish) => {
      const store = tx.objectStore('keys'); const request = store.get('encryption');
      request.onsuccess = () => { if (request.result) finish(request.result); else { store.add(candidate, 'encryption'); finish(candidate); } };
    }),
    head: (scope) => transact(['heads'], 'readonly', (tx, finish, abort) => { const request = tx.objectStore('heads').get(scope); request.onsuccess = () => {
      try { if (request.result) validateCommandScopeHead(request.result); finish(request.result); }
      catch (error) { abort(error instanceof Error ? error : new Error('Protected storage counters are invalid.')); }
    }; }),
    heads: () => transact(['heads'], 'readonly', (tx, finish, abort) => {
      const rows: Array<{ scope: string; head: CommandScopeHead }> = [];
      const cursor = tx.objectStore('heads').openCursor();
      cursor.onsuccess = () => {
        if (cursor.result) {
          if (rows.length >= 32) { abort(new ManagementCommandError('COMMAND_STORAGE_INVALID', 'Protected storage exceeds its account-scope budget.')); return; }
          rows.push({ scope: String(cursor.result.key), head: cursor.result.value }); cursor.result.continue();
        } else {
          try { getCommandStorageTotals(rows.map((row) => row.head)); finish(rows); }
          catch (error) { abort(error instanceof Error ? error : new Error('Protected storage counters are invalid.')); }
        }
      };
    }),
    get: (scope, key) => transact(['records'], 'readonly', (tx, finish) => { const request = tx.objectStore('records').get(`${scope}:${key}`); request.onsuccess = () => finish(request.result?.value); }),
    list: (scope, prefix) => transact(['records'], 'readonly', (tx, finish, abort) => {
      const request = prefix ? tx.objectStore('records').index('scope-kind').getAll([scope, prefix.slice(0, -1)], 12_001)
        : tx.objectStore('records').index('scope').getAll(scope, 12_001);
      request.onsuccess = () => {
        if (request.result.length > 12_000) { abort(new ManagementCommandError('COMMAND_STORAGE_INVALID', 'The protected command store exceeds its record budget. Retain it for recovery.')); return; }
        finish(request.result.map((row: { key: string; value: CommandCipher }) => ({ key: row.key, value: row.value })));
      };
    }),
    commit: (scope, expectedVersion, head, puts, deletes) => transact(['heads', 'records'], 'readwrite', (tx, finish, abort) => {
      const heads = tx.objectStore('heads'); const request = heads.get(scope);
      request.onsuccess = () => {
        const current: CommandScopeHead | undefined = request.result;
        try { if (current) validateCommandScopeHead(current); validateCommandScopeHead(head); }
        catch (error) { abort(error instanceof Error ? error : new Error('Protected storage counters are invalid.')); return; }
        if ((current?.version ?? null) !== expectedVersion) { finish(false); return; }
        const all = heads.getAll(undefined, 33);
        all.onsuccess = () => {
          const existing: CommandScopeHead[] = all.result;
          let totals: { pendingCount: number; byteCount: number };
          try { totals = getCommandStorageTotals(existing); }
          catch (error) { abort(error instanceof Error ? error : new Error('Protected storage counters are invalid.')); return; }
          const count = totals.pendingCount - (current?.pendingCount ?? 0) + head.pendingCount;
          const bytes = totals.byteCount - (current?.byteCount ?? 0) + head.byteCount;
          if (count > maximumPendingCommands || bytes > maximumCommandQueueBytes || (!current && existing.length >= 32)) {
            abort(new ManagementCommandError('COMMAND_QUEUE_CAPACITY', 'Protected pending-work storage is full. Reconnect or resolve retained operations before accepting this arrival.')); return;
          }
          const records = tx.objectStore('records');
          for (const row of puts) records.put({ id: `${scope}:${row.key}`, scope, kind: row.key.split(':')[0], key: row.key, value: row.value });
          for (const key of deletes) records.delete(`${scope}:${key}`);
          heads.put(head, scope); finish(true);
        };
      };
    })
  };
}
