const gameAliasMap = {
  'no limit holdem': 'nlh',
  'no limit hold em': 'nlh',
  'no limit hold': 'nlh',
  holdem: 'nlh',
  "hold'em": 'nlh',
  plo: 'pot limit omaha',
  omaha: 'pot limit omaha'
};

/** @param {string} value */
export function normalizeGameLookupValue(value) {
  const lower = value.toLowerCase().replace(/&/g, ' and ');
  const expanded = Object.entries(gameAliasMap).reduce(
    (next, [from, to]) => next.replace(new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), to),
    lower
  );
  return expanded
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** @param {string} value */
const gameLookupTokens = (value) => normalizeGameLookupValue(value).split(' ').filter(Boolean);

/** @template {import('./managementGameLookup.mjs').GameLookupItem} TGame @param {TGame[]} games @param {string} [value] @param {string} [fallbackId] */
export function resolveGameId(games, value, fallbackId = '') {
  const rawValue = value?.trim();
  if (!rawValue) return fallbackId;

  const normalizedValue = normalizeGameLookupValue(rawValue);
  const exactMatch = games.find(
    (game) =>
      game.id === rawValue ||
      normalizeGameLookupValue(game.id) === normalizedValue ||
      normalizeGameLookupValue(game.name) === normalizedValue
  );
  if (exactMatch) return exactMatch.id;

  const valueTokens = gameLookupTokens(rawValue);
  const tokenMatch = games.find((game) => {
    const gameTokens = new Set([...gameLookupTokens(game.id), ...gameLookupTokens(game.name)]);
    return valueTokens.length > 0 && valueTokens.every((token) => gameTokens.has(token));
  });
  if (tokenMatch) return tokenMatch.id;

  const partialMatch = games.find((game) => {
    const normalizedId = normalizeGameLookupValue(game.id);
    const normalizedName = normalizeGameLookupValue(game.name);
    return normalizedName.includes(normalizedValue) || normalizedValue.includes(normalizedName) || normalizedId.includes(normalizedValue);
  });
  return partialMatch?.id ?? fallbackId;
}
