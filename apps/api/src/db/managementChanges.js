const { firestoreDocumentId, getDatabase } = require('./connection');
const { managementLimits } = require('./managementProtocol');

const changesCollection = 'orbitManagementChanges';
const changePath = (accountKey, revision) => `${changesCollection}/${firestoreDocumentId(accountKey)}~${String(revision).padStart(12, '0')}`;
function createChangeEvent(accountKey, revision, change = { kind: 'checkpoint-required' }, createdAt = new Date().toISOString()) {
  // Typed effects are admitted by strict per-tenant services. Readers receive a
  // checkpoint marker for every kind outside their explicitly negotiated set.
  if (!['checkpoint-required', 'waitlist.arrive', 'profile.checkIn', 'player.seat', 'session.time.purchase', 'session.buyIn', 'session.move', 'session.seat.correct'].includes(change.kind)) throw new Error('Invalid management change kind.');
  const event = { revision, kind: change.kind, createdAt,
    ...(change.operationId ? { operationId: change.operationId } : {}), ...(change.delta ? { delta: change.delta } : {}) };
  if (Buffer.byteLength(JSON.stringify(event), 'utf8') > managementLimits.maximumEventBytes) {
    throw Object.assign(new Error('The management change exceeds its byte budget.'), { code: 'MANAGEMENT_EVENT_LIMIT' });
  }
  return { ...event, accountKey, expiresAt: new Date(Date.parse(createdAt) + managementLimits.changeRetentionMs) };
}
function checkpointRequired() {
  return Object.assign(new Error('Recover the current checkpoint before reconciling pending commands.'), {
    code: 'COMMAND_CHECKPOINT_REQUIRED', status: 409, checkpointRequired: true
  });
}
async function listManagementChanges(accountKey, afterRevision, limit = Number(managementLimits.maximumPageEvents), nowMs = Date.now(), publication, supportedTypes = ['waitlist.arrive']) {
  if (!Number.isSafeInteger(afterRevision) || afterRevision < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > managementLimits.maximumPageEvents) {
    throw Object.assign(new Error('Valid bounded change cursor and limit are required.'), { code: 'MANAGEMENT_CURSOR_INVALID', status: 400 });
  }
  const database = await getDatabase();
  const headerPath = `orbitAccountStates/${firestoreDocumentId(accountKey)}`;
  const header = await database.getDocument(headerPath);
  if (!header) throw Object.assign(new Error('The venue state was not found.'), { code: 'COMMAND_STATE_NOT_FOUND', status: 404 });
  const currentRevision = Number(header.revision);
  if (!Number.isSafeInteger(currentRevision) || currentRevision < 0) throw checkpointRequired();
  const floor = Math.max(Number(header.minimumPublishableRevision || 1), Number(header.managementFeedStartRevision || currentRevision + 1), currentRevision - managementLimits.maximumCursorLag + 1);
  if (afterRevision > currentRevision || afterRevision < floor - 1) throw checkpointRequired();
  const page = { ok: true, protocol: 'management-changes-v1', accountKey, afterRevision, currentRevision,
    nextRevision: afterRevision, hasMore: false, events: [], ...(publication ? { publication: {
      status: publication.observedRevision < currentRevision ? 'unknown' : publication.status,
      observedRevision: publication.observedRevision
    } } : {}) };
  for (let revision = afterRevision + 1; revision <= currentRevision && page.events.length < limit; revision += 1) {
    const record = await database.getDocument(changePath(accountKey, revision));
    const expiresAtMs = record?.expiresAt instanceof Date ? record.expiresAt.getTime()
      : typeof record?.expiresAt?.toMillis === 'function' ? record.expiresAt.toMillis() : NaN;
    if (!record || record.accountKey !== accountKey || record.revision !== revision
      || !Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) throw checkpointRequired();
    const { accountKey: _accountKey, expiresAt: _expiresAt, ...storedEvent } = record;
    if (Buffer.byteLength(JSON.stringify(storedEvent), 'utf8') > managementLimits.maximumEventBytes) throw checkpointRequired();
    const event = storedEvent.kind === 'checkpoint-required' || supportedTypes.includes(storedEvent.kind) ? storedEvent
      : { revision: storedEvent.revision, kind: 'checkpoint-required', ...(storedEvent.createdAt ? { createdAt: storedEvent.createdAt } : {}) };
    const candidate = { ...page, nextRevision: revision, hasMore: revision < currentRevision, events: [...page.events, event] };
    if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') > managementLimits.maximumPageBytes) break;
    page.events.push(event);
    page.nextRevision = revision;
  }
  const latest = await database.getDocument(headerPath);
  if (!latest || (page.events[0]?.revision || afterRevision + 1) < Number(latest.minimumPublishableRevision || 1)) throw checkpointRequired();
  page.hasMore = page.nextRevision < currentRevision;
  return page;
}

async function invalidateManagementChanges(accountKey, keepRevision, globalReceiptsCollection) {
  const database = await getDatabase();
  for (const collection of [changesCollection, globalReceiptsCollection]) {
    let cursor;
    do {
      const page = await database.queryCollection(collection, {
        filters: [{ field: 'accountKey', op: '==', value: accountKey }],
        orders: [{ field: '__name__', direction: 'asc' }], startAfter: cursor ? [cursor] : undefined, limit: 100
      });
      for (const document of page) {
        if (Number(document.data.revision) >= keepRevision) continue;
        const path = `${collection}/${document.id}`;
        if (collection === changesCollection) await database.deleteDocument(path);
        else if (document.data.commandProtocol === managementLimits.protocol && document.data.result?.delta) {
          const { delta: _privateDelta, ...result } = document.data.result;
          await database.updateDocument(path, { result, privacyInvalidated: true });
        }
      }
      cursor = page.length === 100 ? page.at(-1).id : undefined;
    } while (cursor);
  }
}
module.exports = { changesCollection, changePath, createChangeEvent, listManagementChanges, checkpointRequired, invalidateManagementChanges };
