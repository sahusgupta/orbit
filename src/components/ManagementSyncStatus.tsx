export type ManagementSyncStatusProps = {
  saveState?: string;
  syncLabel?: string;
  syncWarning?: boolean;
  onReviewSync?: () => void;
};

/** The same confirmation and recovery controls in the shell and immersive table. */
export default function ManagementSyncStatus({ saveState, syncLabel, syncWarning, onReviewSync }: ManagementSyncStatusProps) {
  const saveLabel = saveState === 'error' ? 'Sync issue' : saveState === 'saving' ? 'Saving to server' : saveState === 'saved' ? 'Server saved' : 'Not yet saved';
  return <div className="orbit-sync-state" role="status" aria-live="polite"><i className={syncWarning || saveState === 'error' ? 'error' : ''} /><span>{syncLabel || saveLabel}</span>{onReviewSync && <button type="button" onClick={onReviewSync}>Review</button>}</div>;
}
