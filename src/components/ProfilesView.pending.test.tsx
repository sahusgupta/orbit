/** @vitest-environment jsdom */
import React, { act, createRef, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { seedState } from '../domain/state';
import type { AppState, PlayerProfile } from '../domain/types';
import { createNewProfileDraft } from '../features/profiles/profileWorkspace';
import ProfilesView from './ProfilesView';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const timestamp = '2026-11-04T04:00:00.000Z';
const profile = (id: string, name: string): PlayerProfile => ({ id, name, phone: '', birthday: '', membershipStartDate: '', membershipExpirationDate: '',
  totalTimePlayedHours: 0, lastSessionTimePlayedHours: 0, commonlyPlaysWithProfileIds: [], preferredGameId: 'game-one', preferredGameIds: ['game-one'],
  gamePlayCounts: {}, mostPlayedGameId: '', preferredStakes: '', typicalBuyInMin: 0, typicalBuyInMax: 0, willingnessToMove: true,
  typicalAvailability: '', usualCompanions: [], preferredTags: [], notes: '' });
const initialState = (): AppState => ({ ...structuredClone(seedState), interests: [], playerSessions: [], playerLedger: [],
  profiles: [profile('profile-one', 'Synthetic One'), profile('profile-two', 'Synthetic Two')] });
const propsFor = (state: AppState): ComponentProps<typeof ProfilesView> => ({ state, activeMemberProfiles: [], approvedMembershipProfiles: [], archivedProfiles: [],
  duplicateProfiles: [], editingProfileId: null, formatClock: value => value ?? '', formatHours: String, getGameName: value => value ?? '',
  getGamePlayEntries: () => [], getMostPlayedGameName: () => '', inClubInterests: state.interests, membershipDirectoryProfiles: state.profiles,
  newProfile: createNewProfileDraft(), pendingMembershipProfiles: [], playerPopup: null, playerSection: 'memberships', profileEditDraft: null,
  profileFormMessage: '', profileSearch: '', qrManualValue: '', qrScanMessage: '', qrVideoRef: createRef<HTMLVideoElement>(), todayPlayerActivity: [],
  approvePlayerIdentity: vi.fn(), addProfile: vi.fn(), addProfileToClub: vi.fn(), approveMembershipRequest: vi.fn(), markMembershipPaidInPerson: vi.fn(),
  beginEditProfile: vi.fn(), cancelEditProfile: vi.fn(), deleteInterest: vi.fn(), archiveProfile: vi.fn(), mergeDuplicateProfiles: vi.fn(),
  onOpenQrScanner: vi.fn(), onRestartQrScanner: vi.fn(), onSubmitQrManual: vi.fn(), removeProfileFromClub: vi.fn(), restoreProfile: vi.fn(), saveProfileEdit: vi.fn(),
  setNewProfile: vi.fn(), setPlayerPopup: vi.fn(), setPlayerSection: vi.fn(), setProfileEditDraft: vi.fn(), setProfileSearch: vi.fn(),
  setQrManualValue: vi.fn(), toLocalDateValue: () => '2026-11-04' });
const button = (scope: Element, text: string) => Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent?.trim() === text);
async function mount(props: ComponentProps<typeof ProfilesView>) {
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  await act(async () => root.render(<ProfilesView {...props} />));
  return { container, render: async (next: ComponentProps<typeof ProfilesView>) => { await act(async () => root.render(<ProfilesView {...next} />)); },
    close: () => { act(() => root.unmount()); container.remove(); } };
}

describe('profile directory canonical presence and retained check-in intent', () => {
  it('keeps a requested check-in separate from canonical club presence and ledger records', async () => {
    const state = initialState(); const props = propsFor(state); const view = await mount(props);
    try {
      const card = view.container.querySelector('.profile-card')!;
      expect(card.querySelector('.status-pill')?.textContent).toBe('Not checked in');
      await act(async () => button(card, 'Check in')?.click());
      expect(props.addProfileToClub).toHaveBeenCalledWith(state.profiles[0]);
      expect(card.querySelector('.status-pill')?.textContent).toBe('Not checked in');
      expect(state.interests).toEqual([]); expect(state.playerLedger).toEqual([]);
    } finally { view.close(); }
  });
  it('shows check-out only from canonical presence when no retained intent was supplied', async () => {
    const state = initialState();
    state.interests = [{ id: 'interest-one', profileId: 'profile-one', playerName: 'Synthetic One', gameId: 'game-one', status: 'Arrived',
      timestamp, interestedAt: timestamp, arrivedAt: timestamp, notes: '' }];
    const props = propsFor(state); const view = await mount(props);
    try {
      const card = view.container.querySelector('.profile-card')!;
      expect(card.querySelector('.status-pill')?.textContent).toBe('In club');
      await act(async () => button(card, 'Check out')?.click());
      expect(props.removeProfileFromClub).toHaveBeenCalledWith(state.profiles[0]);
    } finally { view.close(); }
  });
  it('disables only the retained profile check-in and shows pending without inventing club presence or a ledger entry', async () => {
    const state = initialState(); const props = { ...propsFor(state), pendingProfileIds: new Set(['profile-one']) }; const view = await mount(props);
    try {
      const cards = view.container.querySelectorAll('.profile-card');
      expect(button(cards[0], 'Check in')?.disabled).toBe(true);
      expect(cards[0].querySelector('[role=status]')?.textContent).toBe('Check-in pending; review updates');
      expect(cards[0].querySelector('.status-pill')?.textContent).toBe('Not checked in');
      expect(cards[0].querySelector('.viable')).toBeNull();
      expect(button(cards[1], 'Check in')?.disabled).toBe(false);
      await act(async () => { button(cards[0], 'Check in')?.click(); button(cards[1], 'Check in')?.click(); });
      expect(props.addProfileToClub).toHaveBeenCalledTimes(1);
      expect(props.addProfileToClub).toHaveBeenCalledWith(state.profiles[1]);
      expect(state.interests).toEqual([]); expect(state.playerLedger).toEqual([]);
    } finally { view.close(); }
  });
  it('replaces the pending badge with canonical club presence and enables check-out after confirmation', async () => {
    const state = initialState(); const props = { ...propsFor(state), pendingProfileIds: new Set(['profile-one']) }; const view = await mount(props);
    try {
      expect(view.container.querySelector('.profile-card [role=status]')?.textContent).toContain('Check-in pending');
      const canonical: AppState = { ...state, interests: [{ id: 'confirmed-interest', profileId: 'profile-one', playerName: 'Synthetic One', gameId: 'game-one',
        status: 'Arrived', timestamp, interestedAt: timestamp, arrivedAt: timestamp, notes: 'Checked in at club entry' }],
      playerLedger: [{ id: 'confirmed-ledger', type: 'Check-In', profileId: 'profile-one', playerName: 'Synthetic One', gameId: 'game-one', timestamp, note: 'Checked in at club entry' }] };
      const confirmedProps = { ...propsFor(canonical), pendingProfileIds: new Set<string>() };
      await view.render(confirmedProps);
      const card = view.container.querySelector('.profile-card')!;
      expect(card.querySelector('[role=status]')).toBeNull();
      expect(card.querySelector('.status-pill')?.textContent).toBe('In club');
      expect(button(card, 'Check out')?.disabled).toBe(false);
      await act(async () => button(card, 'Check out')?.click());
      expect(confirmedProps.removeProfileFromClub).toHaveBeenCalledWith(canonical.profiles[0]);
      expect(state.interests).toEqual([]); expect(state.playerLedger).toEqual([]);
    } finally { view.close(); }
  });
  it('blocks both profile-card and legacy-linked in-club check-out while the same profile intent is retained', async () => {
    const state = initialState();
    state.interests = [{ id: 'legacy-presence', playerName: '  SYNTHETIC ONE  ', gameId: 'game-one', status: 'Arrived',
      timestamp, interestedAt: timestamp, arrivedAt: timestamp, notes: '' }];
    const props = { ...propsFor(state), pendingProfileIds: new Set(['profile-one']) }; const view = await mount(props);
    try {
      const card = view.container.querySelector('.profile-card')!;
      const clubRow = view.container.querySelector('.club-card')!;
      expect(button(card, 'Check out')?.disabled).toBe(true);
      expect(button(clubRow, 'Check out')?.disabled).toBe(true);
      expect(clubRow.querySelector('[role=status]')?.textContent).toBe('Check-in pending; review updates');
      await act(async () => { button(card, 'Check out')?.click(); button(clubRow, 'Check out')?.click(); });
      expect(props.removeProfileFromClub).not.toHaveBeenCalled(); expect(props.deleteInterest).not.toHaveBeenCalled();
    } finally { view.close(); }
  });
});
