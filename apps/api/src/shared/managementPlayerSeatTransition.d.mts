import type {CommandState,Clock,SeatCommand,Transition,SeatDelta} from './managementRecordingCommandTypes.mjs';
export function seatProfile(state:CommandState,command:SeatCommand,clock:Clock):Transition<SeatDelta>;
