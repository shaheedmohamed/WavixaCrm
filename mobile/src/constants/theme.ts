export const Colors = {
  // Brand & Accent
  primary: '#00A884',
  primaryDark: '#008069',
  primaryLight: '#E8F8F5',
  primaryMuted: '#128C7E',
  secondary: '#25D366',

  // Header Gradient & Surfaces
  headerBg: '#0B4D3C',
  headerBgDark: '#063227',
  headerIcon: '#FFFFFF',
  headerText: '#FFFFFF',

  // Backgrounds & Cards
  background: '#FFFFFF',
  surface: '#F8FAFB',
  surfaceVariant: '#F0F2F5',
  cardBg: '#FFFFFF',
  cardHover: '#F5F7F8',
  divider: '#E9EDEF',

  // Chat Bubbles (WhatsApp iconic look)
  bubbleOutgoing: '#E7FCE8',
  bubbleOutgoingDark: '#005C4B',
  bubbleIncoming: '#FFFFFF',
  bubbleIncomingDark: '#202C33',
  bubbleTime: '#667781',
  bubbleTicksBlue: '#53BDEB',

  // Typography
  textPrimary: '#111B21',
  textSecondary: '#667781',
  textMuted: '#8696A0',
  textInverse: '#FFFFFF',

  // Status & Badges
  unreadBadge: '#00A884',
  unreadText: '#FFFFFF',
  onlineBadge: '#25D366',
  warning: '#F59E0B',
  danger: '#EF4444',
  dangerLight: '#FEE2E2',
  star: '#F59E0B',
  info: '#3B82F6',

  // Platforms
  whatsapp: '#25D366',
  instagram: '#E1306C',
  facebook: '#1877F2',
  telegram: '#229ED9',

  // Modals & Overlays
  overlay: 'rgba(0, 0, 0, 0.55)',
  modalBg: '#FFFFFF',
  inputBorder: '#E2E8F0',
  inputFocus: '#00A884',
};

// WhatsApp dark-mode chat palette — applied across bubbles, the composer and
// in-thread decorations when the waDark wallpaper is on. Retinted into the
// header gradient's hue family (primaryMuted #128C7E → headerBg #0B4D3C →
// headerBgDark #063227) instead of stock WhatsApp blue-gray, so every surface
// slides out of the header instead of clashing with it.
export const ChatDark = {
  bg: '#0B1B16',
  bubbleOut: '#0E5B45',
  bubbleIn: '#1D2F29',
  surface: '#17322A', // composer pill, day/unread pills, banner strips
  surfaceAlt: '#27453B', // chips / thumbs / dividers on the dark surfaces
  hairline: '#35544A', // borders that must read against surface/surfaceAlt
  inset: 'rgba(0,0,0,0.25)', // quote box, doc card, pill rows inside a bubble
  insetBg: '#152620', // reaction pills — a touch darker than bubbleIn
  text: '#E9F1EE',
  textSub: '#A9C3B8',
  meta: '#8CAAA0',
  link: '#53BDEB', // WhatsApp blue — owner request 2026-12-19: links read blue, not mint
};

export const Spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
};

export const Typography = {
  xs: 11,
  sm: 12,
  body: 13,
  md: 14,
  lg: 16,
  xl: 18,
  xxl: 22,
};

export const Radius = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  full: 9999,
};
