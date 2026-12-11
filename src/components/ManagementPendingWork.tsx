import { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type { AppState } from '../domain/types';
import type { ManagementCommandController, ManagementCommandStatus } from '../app/persistence/commands/controller';
import type { DurableManagementCommand } from '../app/persistence/commands/journal';
import { buildProfileCheckInIntent } from '../application/management/profileCheckInIntent';

type PendingWorkActions = Pick<ManagementCommandController, 'pause' | 'resume' | 'resumeAfterSignIn' | 'refreshPublication' | 'lookup' | 'cancel' | 'retryConflict' | 'retryProfileCheckIn' | 'exportProtected' | 'importProtected'>
  & { journal: Pick<ManagementCommandController['journal'], 'operations'> };
type PanelState = { controller: PendingWorkActions | undefined; rows: DurableManagementCommand[]; loaded: boolean; readFailed: boolean;
  message: string; busy: boolean; paused: boolean; passphrase: string; page: number };
const emptyPanel = (controller: PendingWorkActions | undefined): PanelState => ({ controller, rows: [], loaded: false, readFailed: false,
  message: '', busy: false, paused: false, passphrase: '', page: 0 });

const commandLabels = {
  'waitlist.arrive': { heading: 'Arrival', cancel: 'arrival', committed: 'arrival', pending: 'Pending server confirmation' },
  'profile.checkIn': { heading: 'Check-in', cancel: 'check-in', committed: 'check-in', pending: 'Check-in pending; server confirmation required' },
  'player.seat': { heading: 'Seating', cancel: 'seating', committed: 'seat assignment', pending: 'Seating pending; server confirmation required' },
  'session.time.purchase': { heading: 'Time purchase', cancel: 'time purchase', committed: 'time purchase', pending: 'Time purchase pending; server confirmation required' },
  'session.buyIn': { heading: 'Buy-in', cancel: 'buy-in', committed: 'buy-in', pending: 'Buy-in pending; server confirmation required' },
  'session.move': { heading: 'Move', cancel: 'move', committed: 'move', pending: 'Move pending; server confirmation required' },
  'session.seat.correct': { heading: 'Seat correction', cancel: 'seat correction', committed: 'seat correction', pending: 'Seat correction pending; server confirmation required' }
} satisfies Record<DurableManagementCommand['command']['type'], { heading: string; cancel: string; committed: string; pending: string }>;

export default function ManagementPendingWork({ getSession, state, status, onClose }: {
  getSession: () => { getController: () => PendingWorkActions | undefined; getCanonicalState: () => AppState } | undefined; state: AppState; status?: ManagementCommandStatus; onClose: () => void;
}) {
  const controller = getSession()?.getController();
  const latest = useRef({ controller, getSession }); latest.current = { controller, getSession };
  const latestRead = useRef<object | undefined>(undefined);
  const [stored, setStored] = useState(() => emptyPanel(controller));
  const panel = stored.controller === controller ? stored : emptyPanel(controller);
  const { rows, loaded, readFailed, message, busy, paused, passphrase, page } = panel;
  const isCurrent = () => Boolean(controller && latest.current.controller === controller && latest.current.getSession()?.getController() === controller);
  const update = (patch: Partial<Omit<PanelState, 'controller'>>) => {
    if (!isCurrent()) return;
    setStored((previous) => isCurrent() ? { ...(previous.controller === controller ? previous : emptyPanel(controller)), ...patch, controller } : previous);
  };
  const setMessage = (message: string) => update({ message });
  const setBusy = (busy: boolean) => update({ busy });
  const setPaused = (paused: boolean) => update({ paused });
  const setPassphrase = (passphrase: string) => update({ passphrase });
  const setPage = (page: number) => update({ page });
  const interests = useMemo(() => new Map(state.interests.map((interest) => [interest.id, interest])), [state.interests]);
  const profiles = useMemo(() => new Map(state.profiles.map((profile) => [profile.id, profile])), [state.profiles]);
  const tables = useMemo(() => new Map(state.sessions.map((table) => [table.id, table])), [state.sessions]);
  const playerSessions = useMemo(() => new Map(state.playerSessions.map((session) => [session.id, session])), [state.playerSessions]);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(rows.length / 50) - 1));
  const refresh = async (active = () => true) => {
    if (!controller || !isCurrent() || !active()) return false;
    const request = {}; latestRead.current = request;
    try {
      const records = await controller.journal.operations();
      if (!isCurrent() || !active() || latestRead.current !== request) return false;
      update({ rows: records.filter((row) => !['applied', 'cancelled'].includes(row.state)), loaded: true, readFailed: false }); return true;
    } catch {
      if (isCurrent() && active() && latestRead.current === request) update({ loaded: false, readFailed: true });
      return false;
    }
  };
  useEffect(() => {
    if (!controller) return;
    let cancelled = false;
    const read = () => refresh(() => !cancelled);
    void read(); const timer = window.setInterval(() => void read(), 2000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [controller]);
  const run = async (action: () => Promise<unknown>, success: string) => {
    if (!isCurrent()) return;
    setBusy(true); setMessage('');
    try { await action(); if (isCurrent() && await refresh()) setMessage(success); }
    catch (error) { if (isCurrent()) setMessage(error instanceof Error ? error.message : 'Recovery is delayed. Existing pending work is retained.'); }
    finally { setBusy(false); }
  };
  const exportWork = async () => {
    if (!controller || !isCurrent()) throw new Error('Restore the original account and protected journal before exporting.');
    const encrypted = await controller.exportProtected(passphrase);
    if (!isCurrent()) return;
    const url = URL.createObjectURL(new Blob([encrypted], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'orbit-protected-pending-work.json'; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000); setPassphrase('');
  };
  return <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}><Dialog.Portal>
    <Dialog.Overlay className="pending-work-overlay" />
    <Dialog.Content className="pending-work-dialog" aria-describedby="pending-work-description">
      <Dialog.Title>Pending work</Dialog.Title>
      <Dialog.Description id="pending-work-description">Arrivals and check-ins require server confirmation. Seating, time purchases, buy-ins, moves and seat corrections also remain pending until confirmed. Other shared actions require current room confirmation. Signing out retains this work for the original account.</Dialog.Description>
      {status && <p role="status">{status.pendingCount} retained {status.pendingCount === 1 ? 'update' : 'updates'} · {status.queueBytes < 1024 * 1024 ? `${Math.ceil(status.queueBytes / 1024)} KiB` : `${(status.queueBytes / 1024 / 1024).toFixed(2)} MiB`} of 16 MiB protected storage{status.pendingCount ? ` · oldest pending ${Math.floor(status.oldestPendingAgeMs / 60_000)} min` : ''}. {status.publicationStatus === 'published' ? 'Player updates published.' : status.publicationDelayed ? 'Player updates are delayed; confirmed updates remain saved.' : 'Player update status is being checked.'}</p>}
      {status?.capacityWarning && <p role="alert">Pending-work storage is almost full. Reconnect or resolve retained updates before accepting more.</p>}
      <div className="action-row">
        <button disabled={busy || !controller} onClick={() => { if (!isCurrent()) return; controller?.pause(); setPaused(true); setMessage('New sends paused for this open window. Requests already in progress may finish. Pending work remains protected.'); }}>Pause sending</button>
        <button disabled={busy || !controller || status?.pausedReason === 'snapshot'} onClick={() => void run(async () => { if (status?.pausedReason === 'operator' && !status.authRequired) await controller?.resume(); else await controller?.resumeAfterSignIn(); setPaused(false); }, 'Recovery resumed. Unconfirmed work remains pending.')}>Resume</button>
        <button disabled={busy || !controller} onClick={() => void run(async () => controller?.refreshPublication(), 'Publication status checked.')}>Check player updates</button>
      </div>
      {(paused || status?.paused) && <p role="status">Sending is paused.</p>}
      {!controller && <p role="status">Restore the original venue and account to review its protected operations. Existing work has been retained.</p>}
      {controller && !loaded && !readFailed && <p role="status">Loading protected pending work…</p>}
      {readFailed && <p role="status">Protected pending work is unavailable. Retain the app data for recovery.</p>}
      {rows.length === 0 && controller && loaded && (!status || status.pendingCount === 0) && <p>No unresolved arrivals or check-ins, seat assignments, time purchases, buy-ins, moves or seat corrections in this account.</p>}
      {rows.length > 50 && <nav aria-label="Pending updates"><button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</button><span>{currentPage * 50 + 1}–{Math.min(rows.length, (currentPage + 1) * 50)} of {rows.length}</span><button disabled={(currentPage + 1) * 50 >= rows.length} onClick={() => setPage(currentPage + 1)}>Next</button></nav>}
      <ul>{rows.slice(currentPage * 50, (currentPage + 1) * 50).map((row) => {
        const command = row.command;
        const labels = commandLabels[command.type];
        const movement = command.type === 'session.move' || command.type === 'session.seat.correct';
        const recording = command.type === 'player.seat' || command.type === 'session.time.purchase' || command.type === 'session.buyIn' || movement;
        const profile = command.type === 'profile.checkIn' || command.type === 'player.seat' ? profiles.get(command.profileId) : undefined;
        const interest = command.type === 'waitlist.arrive' ? interests.get(command.interestId) : undefined;
        const playerSession = command.type === 'session.time.purchase' || command.type === 'session.buyIn' || command.type === 'session.move' || command.type === 'session.seat.correct' ? playerSessions.get(command.playerSessionId) : undefined;
        const name = command.type === 'profile.checkIn' ? profile?.name || 'Retained profile check-in'
          : command.type === 'waitlist.arrive' ? interest?.playerName || 'Retained arrival'
          : command.type === 'player.seat' ? profile?.name || `Profile ${command.profileId}`
          : playerSession?.playerName || `Player session ${command.playerSessionId}`;
        const target = command.type === 'player.seat'
          ? `Original target: profile ${command.profileId} · table ${tables.get(command.tableId)?.label || command.tableId} (${command.tableId}) · requested seat ${command.requestedSeatNumber ?? 'next available'}${command.initialTimeMinutes === undefined ? '' : ` · initial time ${command.initialTimeMinutes} minutes`}${command.initialBuyIn === undefined ? '' : ` · initial buy-in ${command.initialBuyIn}`}`
          : command.type === 'session.time.purchase' || command.type === 'session.buyIn'
            ? `Original target: session ${command.playerSessionId} · table ${tables.get(command.precondition.session.tableId)?.label || command.precondition.session.tableId} (${command.precondition.session.tableId})${command.precondition.session.profileId ? ` · profile ${command.precondition.session.profileId}` : ''} · ${command.type === 'session.time.purchase' ? `requested time ${command.minutes} minutes` : `intended buy-in ${command.amount}`}`
            : command.type === 'session.move'
              ? `Original target: session ${command.playerSessionId} · from table ${tables.get(command.precondition.session.tableId)?.label || command.precondition.session.tableId} (${command.precondition.session.tableId}) · to table ${tables.get(command.targetTableId)?.label || command.targetTableId} (${command.targetTableId}) · preferred seat ${command.preferredSourceSeat}`
              : command.type === 'session.seat.correct'
                ? `Original target: session ${command.playerSessionId} · table ${tables.get(command.precondition.session.tableId)?.label || command.precondition.session.tableId} (${command.precondition.session.tableId}) · requested seat ${command.seatNumber}`
                : undefined;
        const canRetry = row.state === 'conflict' && (command.type === 'profile.checkIn' ? Boolean(profile)
          : command.type === 'waitlist.arrive' ? Boolean(interest && ['Interested', 'Confirmed Coming'].includes(interest.status)) : false);
        return <li key={command.operationId}>
          <strong>{recording ? `${labels.heading} · ${name}` : name}</strong><p>{row.state === 'conflict' ? 'Needs review' : row.state === 'acknowledged' ? 'Server committed; room recovery pending' : labels.pending} · {new Date(row.createdAt).toLocaleString()}</p>
          {target && <p style={{ overflowWrap: 'anywhere' }}>{target}</p>}
          {row.error && <p>{row.error === 'COMMAND_AUTH_REQUIRED' ? 'Sign in to the original account to resume.' : 'This operation needs recovery or review. Its record has been retained.'}</p>}
          {recording && row.state === 'conflict' && <p>{movement
            ? 'Check the original receipt or request cancellation first. Resolve this retained operation, then manually review the current source table, target table and seat before starting a new action. Cancellation does not reverse a committed record.'
            : 'Check the original receipt or request cancellation first. Resolve this retained operation, then manually review the current form, session and price before starting a new action. Cancellation does not reverse a committed record.'}</p>}
          <button disabled={busy || !controller} onClick={() => void run(async () => controller?.lookup(command.operationId), 'Original server receipt checked.')}>Check receipt</button>
          <button disabled={busy || !controller} onClick={() => void run(async () => controller?.cancel(command.operationId), `Cancellation checked. An already committed ${labels.committed} remains authoritative.`)}>Cancel pending {labels.cancel}</button>
          {canRetry && <button disabled={busy || !controller} onClick={() => void run(async () => {
            if (command.type === 'profile.checkIn') {
              const session = getSession();
              if (!session || !controller || session.getController() !== controller) throw new Error('Restore the original account before retrying this check-in.');
              await controller.retryProfileCheckIn(command.operationId, buildProfileCheckInIntent(session.getCanonicalState(), command.profileId).precondition);
              return;
            }
            if (command.type !== 'waitlist.arrive' || !controller || !interest || (interest.status !== 'Interested' && interest.status !== 'Confirmed Coming')) return;
            await controller.retryConflict(command.operationId, { precondition: { status: interest.status, gameId: interest.gameId, profileId: interest.profileId, timestamp: interest.timestamp },
              before: { status: interest.status, timestamp: interest.timestamp, arrivedAt: interest.arrivedAt, manualStatus: interest.manualEdits?.status } });
          }, `${command.type === 'profile.checkIn' ? 'Check-in' : 'Arrival'} retried against the current room. Server confirmation is pending.`)}>Retry {command.type === 'profile.checkIn' ? 'check-in ' : ''}against current room</button>}
        </li>;
      })}</ul>
      <fieldset disabled={busy || !controller}><legend>Protected recovery</legend>
        <p>Use a separate passphrase of at least 12 characters. Store it separately from the encrypted file. Import only into the original venue and account; imported work is checked before sending.</p>
        <label>Recovery passphrase<input type="password" value={passphrase} autoComplete="new-password" onChange={(event) => setPassphrase(event.target.value)} /></label>
        <button disabled={passphrase.length < 12} onClick={() => void run(exportWork, 'Encrypted recovery file prepared.')}>Export protected work</button>
        <label>Import protected work<input type="file" accept="application/json,.json" disabled={passphrase.length < 12} onChange={(event) => {
          const file = event.target.files?.[0]; event.target.value = '';
          if (!file) return;
          void run(async () => {
            if (file.size > 24 * 1024 * 1024) throw new Error('This recovery file exceeds the protected import limit.');
            const serialized = await file.text(); if (!isCurrent()) return;
            await controller?.importProtected(serialized, passphrase); setPassphrase('');
          }, 'Recovery imported. Receipts will be verified before replay.');
        }} /></label>
      </fieldset>
      {message && <p role="status">{message}</p>}
      <Dialog.Close asChild><button type="button">Close</button></Dialog.Close>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}
