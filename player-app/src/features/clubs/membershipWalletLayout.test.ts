import { describe, expect, it } from 'vitest';
import { getMembershipWalletLayout, MEMBERSHIP_CARD_HEIGHT, MEMBERSHIP_EXPOSED_HEIGHT } from './membershipWalletLayout';

describe('membership wallet layout', () => {
  it('allocates no deck space when there are no memberships', () => {
    const layout = getMembershipWalletLayout(0, -1);
    expect(layout.height).toBe(0);
    expect(layout.stackHeight).toBe(0);
    expect(layout.positions).toEqual([]);
  });

  it.each([1, 2, 7, 24])('keeps all %i cards ordered and scrollable in the expanded stack', (count) => {
    const layout = getMembershipWalletLayout(count, -1);
    expect(layout.height).toBe(MEMBERSHIP_CARD_HEIGHT + (count - 1) * MEMBERSHIP_EXPOSED_HEIGHT);
    expect(layout.positions).toHaveLength(count);
    expect(layout.positions.map((position) => position.translateY)).toEqual(Array.from({ length: count }, (_, index) => index * MEMBERSHIP_EXPOSED_HEIGHT));
    expect(MEMBERSHIP_EXPOSED_HEIGHT).toBeGreaterThanOrEqual(44);
    expect(layout.positions.every((position) => position.scale === 1)).toBe(true);
    expect(layout.stackHeight).toBe(0);
  });

  it.each([0, 3, 6])('lifts selected card %i above a compact remainder deck without changing its identity/order', (focused) => {
    const layout = getMembershipWalletLayout(7, focused, 560);
    const selected = layout.positions[focused];
    expect(layout.height).toBe(560);
    expect(selected.scale).toBe(1);
    expect(layout.stackTop - (selected.translateY + MEMBERSHIP_CARD_HEIGHT)).toBeGreaterThanOrEqual(32);
    expect(layout.stackHeight).toBeGreaterThanOrEqual(44);
    expect(layout.stackHeight).toBeLessThanOrEqual(100);
    expect(layout.stackTop + layout.stackHeight).toBe(layout.height);
    const remaining = layout.positions.filter((_, index) => index !== focused);
    expect(remaining.every((position) => position.translateY >= layout.stackTop && position.zIndex < selected.zIndex)).toBe(true);
    expect(remaining.map((position) => position.translateY)).toEqual(remaining.map((position) => position.translateY).sort((left, right) => left - right));
  });

  it('has no misleading remainder target for a wallet with one card', () => {
    const layout = getMembershipWalletLayout(1, 0, 560);
    expect(layout.positions).toHaveLength(1);
    expect(layout.stackHeight).toBe(0);
    expect(layout.height).toBe(560);
  });

  it('keeps a large focused remainder compact while retaining every card', () => {
    const layout = getMembershipWalletLayout(100, 48, 560);
    expect(layout.positions).toHaveLength(100);
    expect(layout.stackHeight).toBeLessThanOrEqual(100);
    expect(layout.stackTop + layout.stackHeight).toBe(560);
    expect(layout.positions[48].zIndex).toBeGreaterThan(Math.max(...layout.positions.filter((_, index) => index !== 48).map((position) => position.zIndex)));
  });

  it.each([0, 280, Number.NaN, Number.POSITIVE_INFINITY])('keeps card and return target separated when the viewport is %s', (availableHeight) => {
    const layout = getMembershipWalletLayout(2, 0, availableHeight);
    expect(Number.isFinite(layout.height)).toBe(true);
    expect(layout.stackTop - (layout.positions[0].translateY + MEMBERSHIP_CARD_HEIGHT)).toBeGreaterThanOrEqual(32);
    expect(layout.stackHeight).toBeGreaterThanOrEqual(44);
  });
});
