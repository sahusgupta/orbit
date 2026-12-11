/**
 * Pure record construction shared by the management renderer and API commands.
 * Transport handlers must validate their bounded domain inputs before calling.
 * @template {{ timestamp: string, status?: string, manualEdits?: Record<string, string> }} TRecord
 * @param {TRecord} interest
 * @param {Partial<TRecord>} patch
 * @param {Partial<TRecord>} timestampPatch
 * @param {() => string} nowIso
 * @returns {TRecord}
 */
export function patchWaitlistInterestRecord(interest, patch, timestampPatch, nowIso) {
  return {
    ...interest,
    ...patch,
    ...timestampPatch,
    timestamp: patch.status ? nowIso() : interest.timestamp,
    manualEdits: Object.keys(patch).reduce(
      (edits, key) => ({ ...edits, [key]: nowIso() }),
      interest.manualEdits
    )
  };
}
