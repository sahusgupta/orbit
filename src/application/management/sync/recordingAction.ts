import type { ManagementMutationResult } from '../mutationResult';
import type { AppState } from '../../../domain/types';
import { observationChangedMessage, recordingObservationMatches, type RecordingActionObservation } from './recordingObservation';
export type { RecordingActionObservation } from './recordingObservation';

export type RecordingSubmission = {
  operationId: string;
  confirmed: boolean;
  serverCommitted: boolean;
};
type RecordingOutcome = {
  confirmed: boolean;
  serverCommitted: boolean;
  cancelled: boolean;
  conflict: boolean;
  error?: string;
};
type RecordingActionSession = {
  isCurrent: () => boolean;
  getView: () => { status?: { publicationStatus: 'published' | 'pending' | 'failed' | 'unknown' } };
  waitForRecordingOutcome: (operationId: string) => Promise<RecordingOutcome>;
  getCanonicalState?: () => AppState | undefined;
};

/** A business ACK alone never clears a form. Wait for this screen's canonical proof. */
export async function runRecordingAction(session: RecordingActionSession, submit: () => Promise<RecordingSubmission>, observation?: RecordingActionObservation): Promise<ManagementMutationResult> {
  if (!session.isCurrent()) return { ok: false, status: 'save-failed', error: 'The original account is no longer active. Its pending work remains protected.' };
  let accepted: RecordingSubmission | undefined;
  try {
    const canonical = observation ? session.getCanonicalState?.() : undefined;
    if (observation && (!canonical || !recordingObservationMatches(canonical, observation))) {
      throw new Error(observationChangedMessage(observation));
    }
    // No await separates the UI observation check from the factory's raw capture.
    accepted = await submit();
    const outcome = accepted.confirmed && accepted.serverCommitted ? accepted : await session.waitForRecordingOutcome(accepted.operationId);
    if (!session.isCurrent()) return { ok: false, status: 'save-failed', error: 'The original account is no longer active. Its pending work remains protected.' };
    if (outcome.confirmed && outcome.serverCommitted) {
      const publication = session.getView().status?.publicationStatus;
      return { ok: true, status: 'authoritative-saved', cloud: publication === 'published' ? 'published' : publication === 'failed' ? 'failed' : 'server-pending' };
    }
    if ('conflict' in outcome && outcome.conflict) return { ok: false, status: 'revision-conflict', conflict: true,
      error: 'The room or quoted terms changed. Review the retained operation in Pending work, then review the current form before submitting again.' };
    return { ok: false, status: 'save-failed', error: 'cancelled' in outcome && outcome.cancelled
      ? 'The pending operation was cancelled. Your input has been retained.'
      : ('error' in outcome && outcome.error) || 'Server confirmation is unavailable. Retain the original operation and check Pending work.' };
  } catch (error) {
    if (accepted) return { ok: false, status: 'save-pending', pending: true,
      error: 'The original operation remains retained. Check its receipt in Pending work before submitting again.' };
    return { ok: false, status: 'preflight-rejected', error: error instanceof Error ? error.message : 'This action could not be safely accepted. Your input has been retained.' };
  }
}
