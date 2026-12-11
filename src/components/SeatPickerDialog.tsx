import type { Dispatch, SetStateAction } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Plus, X } from 'lucide-react';
import OperationalDialog from './OperationalDialog';
import type { GameSession, PlayerProfile } from '../domain/types';
import type { SeatPickerState } from '../features/floor/floorWorkspace';
import { getSeatPickerCandidates, getSeatPickerTypedProfile, type SeatPickerQueryState } from './seatPickerQuery';

type SeatPickerDialogProps = {
  seatPicker: SeatPickerState;
  tables: readonly GameSession[];
  state: SeatPickerQueryState;
  seatPickerRecordingPending: boolean;
  tableMutationPending: boolean;
  pendingProfileIds: ReadonlySet<string>;
  setSeatPicker: Dispatch<SetStateAction<SeatPickerState | null>>;
  seatTypedNameAtTable: (session: GameSession, seatNumber: number, name: string, minutes?: number, buyIn?: number) => Promise<unknown>;
  seatProfileAtTable: (session: GameSession, seatNumber: number, profile: PlayerProfile, minutes?: number, buyIn?: number) => Promise<unknown>;
  formatHours: (hours: number) => string;
};

export default function SeatPickerDialog({ seatPicker, tables, state,
  seatPickerRecordingPending, tableMutationPending, pendingProfileIds, setSeatPicker,
  seatTypedNameAtTable, seatProfileAtTable, formatHours }: SeatPickerDialogProps) {
  const seatPickerSession = seatPicker
    ? tables.find((session) => session.id === seatPicker.sessionId && session.status !== 'Closed' && session.status !== 'Failed to Start')
    : undefined;
  const seatPickerIsTimeCollection = Boolean(seatPickerSession && (seatPickerSession.collectionMode === 'Time' || seatPickerSession.timeFeeBased));
  const seatPickerGame = seatPickerSession ? state.games.find((game) => game.id === seatPickerSession.gameId) : undefined;
  if (!seatPickerSession) return null;
  const seatPickerTypedName = seatPicker.search.trim();
  const seatPickerCandidates = getSeatPickerCandidates(state, seatPickerSession, seatPicker.search);
  const seatPickerTypedProfile = getSeatPickerTypedProfile(state, seatPicker.search);
  const showSeatPickerTypedName = Boolean(seatPickerTypedName);
  const seatPickerInitialBuyIn = seatPicker.initialBuyIn.trim() ? Number(seatPicker.initialBuyIn) : undefined;
  return (
    <OperationalDialog backdropClassName="modal-backdrop seat-picker-backdrop" onClose={() => setSeatPicker(null)}>
      <section className="seat-picker-modal">
        <div className="seat-picker-head">
          <div>
            <span>{seatPickerSession.label} - {seatPickerGame?.name ?? 'Table'}</span>
            <Dialog.Title asChild><h2>Seat {seatPicker.seatNumber}<span className="sr-only"> player</span></h2></Dialog.Title>
          </div>
          <button className="icon-button" type="button" onClick={() => setSeatPicker(null)} title="Close player picker">
            <X size={18} />
          </button>
        </div>
        <form
          className="seat-picker-controls"
          onSubmit={(event) => {
            event.preventDefault();
            if (tableMutationPending || seatPickerRecordingPending || (seatPickerTypedProfile && pendingProfileIds.has(seatPickerTypedProfile.id))) return;
            seatTypedNameAtTable(seatPickerSession, seatPicker.seatNumber, seatPickerTypedName, Number(seatPicker.timeMinutes), seatPickerInitialBuyIn);
          }}
        >
          <input
            data-dialog-initial-focus
            disabled={seatPickerRecordingPending}
            aria-label="Player name or search"
            value={seatPicker.search}
            onChange={(event) => setSeatPicker((current) => current ? { ...current, search: event.target.value, error: undefined } : current)}
            placeholder="Type player name and press Enter"
          />
          <label>
            Seat #
            <input
              disabled={seatPickerRecordingPending}
              value={seatPicker.seatNumber || ''}
              onChange={(event) =>
                setSeatPicker((current) => current ? { ...current, seatNumber: Number(event.target.value), error: undefined } : current)
              }
              type="number"
              min="1"
              max={seatPickerSession.maxSeats}
              step="1"
            />
          </label>
          <label>
            Initial buy-in
            <input
              disabled={seatPickerRecordingPending}
              value={seatPicker.initialBuyIn}
              onChange={(event) => setSeatPicker((current) => current ? { ...current, initialBuyIn: event.target.value, error: undefined } : current)}
              type="number"
              min="0"
              step="1"
              placeholder="$"
            />
          </label>
          {seatPickerIsTimeCollection ? (
            <label>
              Time bought
              <input
                disabled={seatPickerRecordingPending}
                value={seatPicker.timeMinutes}
                onChange={(event) => setSeatPicker((current) => current ? { ...current, timeMinutes: event.target.value, error: undefined } : current)}
                type="number"
                min="0"
                step="1"
                placeholder="Optional"
              />
            </label>
          ) : null}
          <button className="primary-button" type="submit" disabled={tableMutationPending || seatPickerRecordingPending || !seatPickerTypedName || !seatPicker.seatNumber || Boolean(seatPickerTypedProfile && pendingProfileIds.has(seatPickerTypedProfile.id))}>
            <Plus size={16} />
            Seat Player
          </button>
        </form>
        {tableMutationPending ? <div role="status">Saving to server…</div> : null}
        {seatPickerRecordingPending ? <div role="status">Seating pending; server confirmation required. Keep this input until the original operation is confirmed or cancelled in Pending work.</div> : null}
        {seatPicker.error ? <div role="alert" className="seat-picker-error">{seatPicker.error}</div> : null}
        <div className="seat-picker-list">
          {showSeatPickerTypedName ? (
            <button
              className="seat-picker-card"
              type="button"
              onClick={() => seatTypedNameAtTable(seatPickerSession, seatPicker.seatNumber, seatPickerTypedName, Number(seatPicker.timeMinutes), seatPickerInitialBuyIn)}
              disabled={tableMutationPending || seatPickerRecordingPending || !seatPicker.seatNumber || Boolean(seatPickerTypedProfile && pendingProfileIds.has(seatPickerTypedProfile.id))}
            >
              <div className="seat-picker-avatar">{seatPickerTypedName.slice(0, 1).toUpperCase()}</div>
              <div>
                <strong>{seatPickerTypedName}</strong>
                <span>{seatPickerGame?.name ?? 'Table'}</span>
                <small>{seatPickerTypedProfile ? 'Load existing profile and seat' : 'Create profile automatically and seat'}</small>
              </div>
              <em>{seatPickerTypedProfile ? 'Profile' : 'New'}</em>
            </button>
          ) : null}
          {seatPickerCandidates.length ? (
            seatPickerCandidates.map(({ profile, activeInterest, isCheckedIn, gameContext }) => (
              <button
                className="seat-picker-card"
                key={profile.id}
                type="button"
                onClick={() => seatProfileAtTable(seatPickerSession, seatPicker.seatNumber, profile, Number(seatPicker.timeMinutes), seatPickerInitialBuyIn)}
                disabled={tableMutationPending || seatPickerRecordingPending || !seatPicker.seatNumber || pendingProfileIds.has(profile.id)}
              >
                <div className="seat-picker-avatar">{profile.name.slice(0, 1).toUpperCase()}</div>
                <div>
                  <strong>{profile.name}</strong>
                  <span>{gameContext}</span>
                  <small>{isCheckedIn ? `Checked in${activeInterest?.status ? ` - ${activeInterest.status}` : ''}` : 'Not checked in - will check in now'}</small>
                </div>
                <em>{formatHours(profile.totalTimePlayedHours || 0)}</em>
              </button>
            ))
          ) : (
            <p className="muted-copy">
              {showSeatPickerTypedName ? 'No existing profile matches. Press Enter or Seat Player to create one and seat them.' : 'Type a player name to seat them here.'}
            </p>
          )}
        </div>
      </section>
    </OperationalDialog>
  );
}
