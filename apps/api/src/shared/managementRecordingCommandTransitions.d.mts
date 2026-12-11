import type {CommandState, Clock, BuyInCommand, TimeCommand, Transition, BuyInDelta, TimeDelta} from './managementRecordingCommandTypes.mjs';
export function purchaseBuyIn(state:CommandState,command:BuyInCommand,clock:Clock):Transition<BuyInDelta>;
export function purchaseTime(state:CommandState,command:TimeCommand,clock:Clock):Transition<TimeDelta>;
