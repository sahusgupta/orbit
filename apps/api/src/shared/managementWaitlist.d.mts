export type WaitlistRecord = {
  timestamp: string;
  status?: string;
  manualEdits?: Record<string, string>;
};

export function patchWaitlistInterestRecord<TRecord extends WaitlistRecord>(
  interest: TRecord,
  patch: Partial<TRecord>,
  timestampPatch: Partial<TRecord>,
  nowIso: () => string
): TRecord;
