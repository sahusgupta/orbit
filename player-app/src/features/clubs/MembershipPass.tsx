import { LinearGradient } from 'expo-linear-gradient';
import { useCallback, useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, BackHandler, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  getPublishedMembershipPlanLabel,
  isMembershipCurrentlyActive,
  isPlayerMembership,
  type PlayerAccount,
  type PlayerClubSnapshot,
  type PlayerMembership
} from '../../domain/playerSync';
import { useMembershipPalette } from './membershipPresentation';
import { getMembershipWalletLayout, MEMBERSHIP_CARD_HEIGHT, MEMBERSHIP_EXPOSED_HEIGHT } from './membershipWalletLayout';

type MembershipPassProps = {
  club: PlayerClubSnapshot;
  membership: PlayerMembership;
  player: PlayerAccount;
  nowMs: number;
  variant?: 'wallet' | 'detail';
};

const FINISHES = [
  { colors: ['#123D38', '#175C51', '#123C37'] as const, ink: '#FFFFFF', detail: '#DCECE7', line: 'rgba(255,255,255,0.2)' },
  { colors: ['#541F37', '#79334A', '#4D2338'] as const, ink: '#FFFFFF', detail: '#F3E1E8', line: 'rgba(255,255,255,0.2)' },
  { colors: ['#172F52', '#2E4E76', '#182C4C'] as const, ink: '#FFFFFF', detail: '#E0E9F5', line: 'rgba(255,255,255,0.2)' }
];

function finishForClub(clubId: string) {
  let hash = 0;
  for (let index = 0; index < clubId.length; index += 1) hash = (Math.imul(hash, 31) + clubId.charCodeAt(index)) >>> 0;
  return FINISHES[hash % FINISHES.length];
}

function membershipStatus(membership: PlayerMembership, nowMs: number) {
  return membership.status === 'Active' && !isMembershipCurrentlyActive(membership, nowMs) ? 'Expired' : membership.status;
}

/** The card finish stays fixed in both OS themes, like a physical membership pass. */
export function MembershipPassCard({ club, membership, player, nowMs, variant = 'detail' }: MembershipPassProps) {
  const finish = finishForClub(club.club.id);
  const status = membershipStatus(membership, nowMs);
  return (
    <View style={[styles.card, variant === 'detail' && styles.detailCard]}>
      <LinearGradient colors={finish.colors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.fill} />
      <View style={styles.heading}>
        <View style={styles.titleRow}>
          <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.clubName, variant === 'detail' && styles.detailClubName, { color: finish.ink }]}>{club.club.name}</Text>
          <View pointerEvents="none" style={[styles.orbitMark, { borderColor: finish.detail }]}>
            <View style={[styles.orbitDot, { backgroundColor: finish.ink }]} />
          </View>
        </View>
        <Text style={[styles.status, { color: finish.detail }]}>{status}</Text>
      </View>
      <Text accessible={false} aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={[styles.monogram, { color: finish.ink }]}>{club.club.name.trim().slice(0, 1).toUpperCase()}</Text>
      <View style={styles.copy}>
        <View style={[styles.rule, { backgroundColor: finish.line }]} />
        <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.plan, { color: finish.ink }]}>{getPublishedMembershipPlanLabel(membership).toUpperCase()}</Text>
        <View style={styles.identityRow}>
          <View style={styles.identity}>
            <Text style={[styles.label, { color: finish.detail }]}>MEMBER</Text>
            <Text numberOfLines={1} style={[styles.value, { color: finish.detail }]}>{player.name}</Text>
          </View>
          <View style={[styles.identity, styles.reference]}>
            <Text style={[styles.label, { color: finish.detail }]}>MEMBERSHIP ID</Text>
            <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.value, styles.referenceValue, { color: finish.detail }]}>{membership.id}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}

function useWalletReducedMotion() {
  // Keep the first transition still until the OS preference is available.
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let active = true;
    let preferenceChanged = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (active && !preferenceChanged) setReduced(value); }).catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
      preferenceChanged = true;
      if (active) setReduced(value);
    });
    return () => { active = false; subscription.remove(); };
  }, []);
  return reduced;
}

function WalletPass({ club, membership, player, nowMs, position, inactive, focused, selected, reducedMotion, onPress }: MembershipPassProps & {
  position: { translateY: number; scale: number; zIndex: number };
  inactive: boolean;
  focused: boolean;
  selected: boolean;
  reducedMotion: boolean;
  onPress: () => void;
}) {
  const [y] = useState(() => new Animated.Value(position.translateY));
  const [scale] = useState(() => new Animated.Value(position.scale));
  useEffect(() => {
    if (reducedMotion) {
      y.stopAnimation();
      scale.stopAnimation();
      y.setValue(position.translateY);
      scale.setValue(position.scale);
      return;
    }
    const animation = Animated.parallel([
      Animated.spring(y, { toValue: position.translateY, friction: 10, tension: 110, useNativeDriver: Platform.OS !== 'web' }),
      Animated.spring(scale, { toValue: position.scale, friction: 10, tension: 110, useNativeDriver: Platform.OS !== 'web' })
    ]);
    animation.start();
    return () => animation.stop();
  }, [position.translateY, position.scale, reducedMotion, y, scale]);
  return (
    <Animated.View
      testID={`membership-pass-position-${club.club.id}`}
      accessibilityElementsHidden={inactive}
      importantForAccessibility={inactive ? 'no-hide-descendants' : 'auto'}
      aria-hidden={inactive}
      pointerEvents={inactive ? 'none' : 'auto'}
      style={[styles.positionedCard, { zIndex: position.zIndex, transform: [{ translateY: y }, { scale }] }]}
    >
      <Pressable
        accessible={!inactive}
        accessibilityRole="button"
        accessibilityLabel={`${club.club.name}, ${membershipStatus(membership, nowMs)}`}
        accessibilityHint={focused ? 'Open membership details' : 'Show this membership card'}
        accessibilityState={{ selected, expanded: focused, disabled: inactive }}
        disabled={inactive}
        onPress={inactive ? undefined : onPress}
        style={({ pressed }) => [styles.walletCard, selected && styles.selectedPass, pressed && styles.pressedCard]}
      >
        <MembershipPassCard club={club} membership={membership} player={player} nowMs={nowMs} variant="wallet" />
      </Pressable>
    </Animated.View>
  );
}

export function MembershipPassWallet({ clubs, player, nowMs, onSelectClub, selectedClubId, availableHeight = 440, onFocusCard }: {
  clubs: PlayerClubSnapshot[];
  player: PlayerAccount;
  nowMs: number;
  onSelectClub: (club: PlayerClubSnapshot) => void;
  selectedClubId?: string;
  availableHeight?: number;
  onFocusCard?: () => void;
}) {
  const palette = useMembershipPalette();
  const reducedMotion = useWalletReducedMotion();
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const clearFocus = useCallback(() => setFocusedKey(null), []);
  const passes = clubs.flatMap((club) => {
    const membership = club.memberships.find((item) => item.clubId === club.club.id && isPlayerMembership(item, player));
    return membership ? [{ club, membership }] : [];
  });
  const passKey = (clubId: string, membershipId: string) => JSON.stringify([player.id, clubId, membershipId]);
  const focusedIndex = passes.findIndex(({ club, membership }) => passKey(club.club.id, membership.id) === focusedKey);
  const focusAvailable = focusedIndex >= 0;
  const layout = getMembershipWalletLayout(passes.length, focusedIndex, availableHeight);
  useEffect(() => {
    if (focusedKey && !focusAvailable) setFocusedKey(null);
  }, [focusedKey, focusAvailable]);
  useEffect(() => {
    if (!focusAvailable) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { clearFocus(); return true; });
    return () => subscription.remove();
  }, [focusAvailable, clearFocus]);
  if (!passes.length) return null;
  return (
    <View testID="membership-pass-deck" style={[styles.wallet, { height: layout.height }]}>
      {focusAvailable ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Back to wallet" onPress={clearFocus} style={[styles.walletBack, { zIndex: passes.length + 1 }]}>
          <Text style={[styles.walletBackText, { color: palette.accent }]}>Back to wallet</Text>
        </Pressable>
      ) : null}
      {passes.map(({ club, membership }, index) => (
        <WalletPass
          key={passKey(club.club.id, membership.id)}
          club={club} membership={membership} player={player} nowMs={nowMs}
          position={layout.positions[index]}
          inactive={focusAvailable && index !== focusedIndex}
          focused={index === focusedIndex}
          selected={index === focusedIndex || !focusAvailable && club.club.id === selectedClubId}
          reducedMotion={reducedMotion}
          onPress={() => {
            if (index === focusedIndex) { onSelectClub(club); return; }
            onFocusCard?.();
            setFocusedKey(passKey(club.club.id, membership.id));
          }}
        />
      ))}
      {focusAvailable && layout.stackHeight > 0 ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Show all membership cards" accessibilityHint="Return to your full wallet" onPress={clearFocus}
          style={[styles.stackTarget, { top: layout.stackTop, height: layout.stackHeight, zIndex: passes.length + 1 }]} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wallet: { width: '100%', overflow: 'hidden' },
  walletBack: { position: 'absolute', top: 0, left: 0, justifyContent: 'center', minHeight: 44, paddingRight: 16 },
  walletBackText: { fontSize: 15, fontWeight: '600' },
  positionedCard: { position: 'absolute', top: 0, left: 0, right: 0 },
  walletCard: { height: MEMBERSHIP_CARD_HEIGHT, minHeight: MEMBERSHIP_EXPOSED_HEIGHT, borderRadius: 17, borderWidth: 1, borderColor: 'rgba(255,255,255,0.15)', shadowColor: '#000000', shadowOpacity: 0.2, shadowOffset: { width: 0, height: -2 }, shadowRadius: 8 },
  selectedPass: { borderColor: 'rgba(255,255,255,0.36)' },
  pressedCard: { opacity: 0.88, transform: [{ scale: 0.992 }] },
  stackTarget: { position: 'absolute', left: 0, right: 0, minHeight: 44, borderRadius: 17 },
  card: { flex: 1, minHeight: MEMBERSHIP_CARD_HEIGHT - 2, width: '100%', borderRadius: 16, overflow: 'hidden', backgroundColor: '#172F52' },
  detailCard: { flex: 0, minHeight: 300 },
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  heading: { paddingHorizontal: 21, paddingTop: 19 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  clubName: { flex: 1, fontSize: 22, lineHeight: 28, fontWeight: '700' },
  detailClubName: { fontSize: 27, lineHeight: 34 },
  orbitMark: { width: 25, height: 25, borderRadius: 13, borderWidth: 1, transform: [{ rotate: '-35deg' }], alignItems: 'flex-end', justifyContent: 'center' },
  orbitDot: { width: 6, height: 6, borderRadius: 3, marginRight: -3 },
  status: { marginTop: 6, fontSize: 11, lineHeight: 16, fontWeight: '500' },
  monogram: { position: 'absolute', top: 83, right: 23, fontSize: 48, lineHeight: 58, fontWeight: '500', opacity: 0.12 },
  copy: { position: 'absolute', left: 21, right: 21, bottom: 21 },
  rule: { height: 1, width: '65%', marginBottom: 11 },
  plan: { maxWidth: '82%', fontSize: 11, fontWeight: '700', letterSpacing: 1.7, lineHeight: 17 },
  identityRow: { flexDirection: 'row', gap: 18, marginTop: 17 },
  identity: { flex: 1, minWidth: 0, gap: 4 },
  reference: { alignItems: 'flex-end' },
  label: { fontSize: 8, fontWeight: '600', letterSpacing: 1.2 },
  value: { fontSize: 12, fontWeight: '500', letterSpacing: 0.3, maxWidth: '100%' },
  referenceValue: { textAlign: 'right', fontSize: 10 }
});
