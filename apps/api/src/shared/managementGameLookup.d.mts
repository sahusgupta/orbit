export type GameLookupItem = { id: string; name: string };
export function normalizeGameLookupValue(value: string): string;
export function resolveGameId<TGame extends GameLookupItem>(games: TGame[], value?: string, fallbackId?: string): string;
