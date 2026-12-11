export type ProfileCheckInActions = {
  setStatus: (status: { state: 'saved' | 'saving' | 'error'; message: string }) => void;
  onConfirmed: (preferredGameId: string) => void;
};
type ProfileCheckInSession = {
  isCurrent: () => boolean;
  checkInProfile: (profileId: string) => Promise<{
    confirmed: boolean; serverCommitted: boolean; foreground: boolean; preferredGameId: string;
  }>;
};

/** Loaded with the command session; the directory never manufactures its own business effect. */
export async function runProfileCheckInAction(session: ProfileCheckInSession, profileId: string, actions: ProfileCheckInActions): Promise<boolean> {
  try {
    const result = await session.checkInProfile(profileId);
    if (!session.isCurrent()) return false;
    if (result.confirmed) {
      actions.setStatus({ state: 'saved', message: 'Check-in confirmed by server' });
      if (result.foreground) actions.onConfirmed(result.preferredGameId);
    } else actions.setStatus({ state: 'saving', message: result.serverCommitted ? 'Server saved; recovering check-in updates' : 'Check-in pending; server confirmation required' });
    return result.confirmed;
  } catch (error) {
    if (session.isCurrent()) actions.setStatus({ state: 'error', message: error instanceof Error ? error.message : 'Check-in could not be safely accepted.' });
    return false;
  }
}
