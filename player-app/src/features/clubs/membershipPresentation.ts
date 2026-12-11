import { StyleSheet } from 'react-native';
import { usePlayerTheme, type PlayerScheme } from '../../styles/PlayerThemeProvider';

const palettes = {
  dark: {
    canvas: '#000000', panel: '#1C1C1E', ink: '#F5F5F7', muted: '#B8B8BD',
    line: '#38383A', accent: '#91BDFF', accentSoft: '#172840', onAccent: '#071425'
  },
  light: {
    canvas: '#F2F2F7', panel: '#FFFFFF', ink: '#1C1C1E', muted: '#636366',
    line: '#D1D1D6', accent: '#2456A6', accentSoft: '#E1EBFA', onAccent: '#FFFFFF'
  }
};

export function getMembershipPalette(scheme: PlayerScheme) { return palettes[scheme]; }
export function useMembershipPalette() { return getMembershipPalette(usePlayerTheme().scheme); }

export const membershipPresentation = StyleSheet.create({
  screen: { flexGrow: 1, gap: 24, paddingTop: 4, paddingBottom: 12 },
  intro: { gap: 8 },
  heading: { fontSize: 28, lineHeight: 34, fontWeight: '700' },
  body: { fontSize: 14, lineHeight: 21 },
  section: { gap: 16 },
  sectionHeading: { fontSize: 18, lineHeight: 25, fontWeight: '600' },
  back: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingRight: 16 },
  backText: { fontSize: 15, fontWeight: '600' },
  detailRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 20 },
  detailLabel: { flex: 1, fontSize: 13, lineHeight: 20 },
  detailValue: { flex: 1, fontSize: 13, lineHeight: 20, fontWeight: '600', textAlign: 'right' },
  rule: { borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 16 },
  note: { borderLeftWidth: 2, paddingLeft: 14, gap: 6 },
  footer: { gap: 10, marginTop: 'auto', paddingTop: 8 },
  action: { alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 10, minHeight: 50, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 12 },
  actionText: { fontSize: 14, lineHeight: 20, fontWeight: '700', flexShrink: 1 },
  checkIn: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 14 },
  statusBand: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  statusCopy: { flex: 1, gap: 6 }
});
