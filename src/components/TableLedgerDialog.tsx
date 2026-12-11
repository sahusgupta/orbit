import React, { type Dispatch, type SetStateAction } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { AppState, GameSession } from '../domain/types';
import OperationalDialog from './OperationalDialog';
const TableBuyInLedger = React.lazy(() => import('../features/floor/TableBuyInLedger'));
type Props = { state: AppState; ledgerSession: GameSession; setTableLedgerSessionId: Dispatch<SetStateAction<string | null>>; formatClock: (iso?: string) => string };
export default function TableLedgerDialog({ state, ledgerSession, setTableLedgerSessionId, formatClock }: Props) {
  return (
    <OperationalDialog backdropClassName="modal-backdrop cash-ledger-backdrop" onClose={() => setTableLedgerSessionId(null)}>
      <section className="cash-ledger-modal">
        <div className="cash-ledger-head"><div><span>{state.games.find((game) => game.id === ledgerSession.gameId)?.name ?? 'Table'}</span><Dialog.Title asChild><h2>{ledgerSession.label}<span className="sr-only"> buy-in</span> ledger</h2></Dialog.Title></div><button className="icon-button" aria-label="Close buy-in ledger" onClick={() => setTableLedgerSessionId(null)}><X size={18} /></button></div>
        <React.Suspense fallback={<div className="cash-ledger-empty" aria-busy="true">Loading ledger...</div>}>
          <TableBuyInLedger state={state} session={ledgerSession} formatClock={formatClock} />
        </React.Suspense>
      </section>
    </OperationalDialog>
  );
}
