import * as Dialog from '@radix-ui/react-dialog';
import { useState } from 'react';
import { MoreHorizontal, X } from 'lucide-react';
import { mutationActionError, type MutationActionCallbackResult } from '../application/management/mutationResult';
import { activeInterestStatuses } from '../domain/participants';
import type { AppState, GameSession, Interest, PlayerSession } from '../domain/types';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu';

type FloorWaitlistProps = {
  state: AppState;
  waitingCount: number;
  pendingInterestIds?: ReadonlySet<string>;
  getAvailableSeatNumber: (session: GameSession, requestedSeat?: number) => number | undefined;
  getActivePlayerSessionsForTable: (state: AppState, tableId: string) => PlayerSession[];
  formatClock: (iso?: string) => string;
  minutesSince: (iso?: string) => number;
  seatInterestAtTable: (interest: Interest, tableId?: string, seatNumber?: number) => MutationActionCallbackResult;
  updateInterest: (id: string, patch: Partial<Interest>) => void;
  deleteInterest: (id: string) => void;
  setOpen: (open: boolean) => void;
};

export default function FloorWaitlist({ state, waitingCount, pendingInterestIds, getAvailableSeatNumber,
  getActivePlayerSessionsForTable, formatClock, minutesSince, seatInterestAtTable, updateInterest, deleteInterest, setOpen }: FloorWaitlistProps) {
  const [waitlistSeatError, setWaitlistSeatError] = useState('');
  return (
        <Dialog.Portal>
          <Dialog.Overlay className="waitlist-popup-overlay" />
          <Dialog.Content className="waitlist-popup-content">
            {waitlistSeatError ? <p role="alert" className="seat-picker-error">{waitlistSeatError}</p> : null}
            <div className="waitlist-popup-header">
              <div>
                <Dialog.Title className="waitlist-popup-title">Waitlist</Dialog.Title>
                <Dialog.Description className="waitlist-popup-description">{waitingCount} {waitingCount === 1 ? 'player is' : 'players are'} waiting for a table.</Dialog.Description>
              </div>
              <Dialog.Close asChild><button className="icon-button" aria-label="Close waitlist" title="Close waitlist"><X size={18} /></button></Dialog.Close>
            </div>
            <div className="waitlist-popup-list" aria-label="Waiting players" role="region" tabIndex={0}>
              {waitingCount ? state.interests
                .filter((interest) => activeInterestStatuses.includes(interest.status))
                .sort((left, right) => left.interestedAt.localeCompare(right.interestedAt))
                .map((interest) => {
                  const game = state.games.find((item) => item.id === interest.gameId);
                  const openTables = state.sessions.filter(
                    (session) =>
                      session.gameId === interest.gameId &&
                      session.status !== 'Closed' &&
                      session.status !== 'Failed to Start' &&
                      getAvailableSeatNumber(session) !== undefined
                  );
                  return <article className="waitlist-popup-row" key={interest.id}>
                    <div>
                      <strong>{interest.playerName}</strong>
                      {pendingInterestIds?.has(interest.id) && <span role="status">Arrival pending · server confirmation required</span>}
                      <span>{game?.name ?? 'Unknown game'} · {interest.status === 'Confirmed Coming' ? 'Coming' : interest.status === 'Arrived' ? 'Here' : interest.status}</span>
                      {interest.expectedArrivalTime ? <span>Expected at {interest.expectedArrivalTime}</span> : null}
                      {interest.availabilityStartTime ? <span>Available {interest.availabilityStartTime}{interest.availabilityEndTime ? `–${interest.availabilityEndTime}` : ''}</span> : null}
                      <small className="waitlist-popup-timing">
                        Joined {formatClock(interest.interestedAt)} ({minutesSince(interest.interestedAt)}m)
                        {interest.manualEdits?.interestedAt ? <em className="edited-marker">edited</em> : null}
                      </small>
                      {interest.arrivedAt ? (
                        <small className="waitlist-popup-timing">
                          Arrived {formatClock(interest.arrivedAt)} ({minutesSince(interest.arrivedAt)}m)
                          {interest.manualEdits?.arrivedAt ? <em className="edited-marker">edited</em> : null}
                        </small>
                      ) : null}
                    </div>
                    <div className="waitlist-popup-actions">
                      {interest.status === 'Arrived' ? (
                        openTables.length ? (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button className="secondary-button waitlist-seat-button" type="button" disabled={pendingInterestIds?.has(interest.id)}>Seat at table</button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="waitlist-action-menu">
                              {openTables.map((session) => (
                                <DropdownMenuItem
                                  key={session.id}
                                  onSelect={() => {
                                    setWaitlistSeatError('');
                                    void Promise.resolve(seatInterestAtTable(interest, session.id)).then((result) => {
                                      const error = mutationActionError(result);
                                      setWaitlistSeatError(error);
                                      if (!error) setOpen(false);
                                    }).catch(() => setWaitlistSeatError('This seating action could not be saved. Check the club connection and retry.'));
                                  }}
                                >
                                  {session.label} · {session.maxSeats - getActivePlayerSessionsForTable(state, session.id).length} open
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : <span className="waitlist-no-table">No open table</span>
                      ) : (
                        <button className="secondary-button waitlist-arrive-button" onClick={() => updateInterest(interest.id, { status: 'Arrived' })}>
                          Mark arrived
                        </button>
                      )}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild><button className="icon-button" aria-label={`Actions for ${interest.playerName}`}><MoreHorizontal size={17} /></button></DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="waitlist-action-menu"><DropdownMenuItem onSelect={() => deleteInterest(interest.id)}>Remove from waitlist</DropdownMenuItem></DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </article>;
                }) : <div className="waitlist-popup-empty"><strong>No one is waiting</strong><span>New interest will appear here.</span></div>}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
  );
}
