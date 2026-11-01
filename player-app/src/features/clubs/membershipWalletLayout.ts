export const MEMBERSHIP_CARD_HEIGHT = 244;
export const MEMBERSHIP_EXPOSED_HEIGHT = 88;

const FOCUSED_CARD_TOP = 56;
const MIN_FOCUSED_HEIGHT = 440;
const MAX_PREVIEW_HEIGHT = 100;

/** Only the focused deck fits the viewport; the full deck keeps every card scrollable. */
export function getMembershipWalletLayout(passCount: number, focusedIndex: number, availableHeight = MIN_FOCUSED_HEIGHT) {
  const count = Number.isFinite(passCount) ? Math.max(0, Math.floor(passCount)) : 0;
  const focused = Number.isInteger(focusedIndex) && focusedIndex >= 0 && focusedIndex < count;
  const height = focused
    ? Math.max(MIN_FOCUSED_HEIGHT, Number.isFinite(availableHeight) ? availableHeight : MIN_FOCUSED_HEIGHT)
    : count ? MEMBERSHIP_CARD_HEIGHT + (count - 1) * MEMBERSHIP_EXPOSED_HEIGHT : 0;
  const remainder = focused ? count - 1 : 0;
  const previewStep = remainder > 1 ? Math.min(12, (MAX_PREVIEW_HEIGHT - MEMBERSHIP_EXPOSED_HEIGHT) / (remainder - 1)) : 0;
  const stackHeight = remainder ? MEMBERSHIP_EXPOSED_HEIGHT + previewStep * (remainder - 1) : 0;
  const stackTop = height - stackHeight;
  return {
    height,
    stackTop,
    stackHeight,
    positions: Array.from({ length: count }, (_, index) => {
      if (!focused) return { translateY: index * MEMBERSHIP_EXPOSED_HEIGHT, scale: 1, zIndex: index };
      if (index === focusedIndex) return { translateY: FOCUSED_CARD_TOP, scale: 1, zIndex: count };
      const previewIndex = index < focusedIndex ? index : index - 1;
      return { translateY: stackTop + previewIndex * previewStep, scale: remainder > 1 ? 0.96 + 0.04 * previewIndex / (remainder - 1) : 1, zIndex: previewIndex };
    })
  };
}
