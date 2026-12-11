import type { Dispatch, RefObject, SetStateAction } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import OperationalDialog from './OperationalDialog';
import type { PlayerSession } from '../domain/types';
import type { CashOutDraft } from '../features/floor/floorWorkspace';

type CashOutDialogProps = {
  cashOutDraft: CashOutDraft;
  cashOutPlayerSession: PlayerSession;
  setCashOutDraft: Dispatch<SetStateAction<CashOutDraft | null>>;
  cashOutFallbackFocusRef: RefObject<HTMLElement | null>;
  markPlayerSessionLeft: (playerSession: PlayerSession, amount: number | undefined, note: string) => Promise<boolean>;
};

export default function CashOutDialog({ cashOutDraft, cashOutPlayerSession, setCashOutDraft, cashOutFallbackFocusRef, markPlayerSessionLeft }: CashOutDialogProps) {
  return (
    <OperationalDialog backdropClassName="modal-backdrop cash-out-backdrop" onClose={() => setCashOutDraft(null)} fallbackFocusRef={cashOutFallbackFocusRef}>
      <form
        className="cash-out-modal"
        onSubmit={async (event) => {
          event.preventDefault();
          const amountInput = cashOutDraft.amount.trim();
          const amount = amountInput ? Number(amountInput) : undefined;
          if (amount !== undefined && (!Number.isFinite(amount) || amount < 0)) return;
          if (await markPlayerSessionLeft(cashOutPlayerSession, amount, cashOutDraft.note)) {
            setCashOutDraft(null);
          }
        }}
      >
        <div className="cash-out-head">
          <div><span>Close player session</span><Dialog.Title className="sr-only">Cash out {cashOutPlayerSession.playerName}</Dialog.Title><h2>{cashOutPlayerSession.playerName}</h2></div>
          <button className="icon-button" type="button" aria-label="Close cash-out" onClick={() => setCashOutDraft(null)}><X size={18} /></button>
        </div>
        <label>Cash-out amount (optional)<input data-dialog-initial-focus type="number" min="0" step="0.01" value={cashOutDraft.amount} onChange={(event) => setCashOutDraft({ ...cashOutDraft, amount: event.target.value })} placeholder="$0.00" /></label>
        <label>Note<input value={cashOutDraft.note} onChange={(event) => setCashOutDraft({ ...cashOutDraft, note: event.target.value })} placeholder="Optional note" /></label>
        <div className="cash-out-actions"><button className="ghost-button" type="button" onClick={() => setCashOutDraft(null)}>Cancel</button><button className="primary-button" type="submit">Close player session</button></div>
      </form>
    </OperationalDialog>
  );
}
