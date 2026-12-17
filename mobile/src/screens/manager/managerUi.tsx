import React from 'react';
import {
  ActivityIndicator,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChatDark, Colors } from '../../constants/theme';
import { useDarkMode } from '../../hooks/useDarkMode';
import { dirIcon, t, tf, useDirStyles } from '../../services/i18n';

export type IconName = keyof typeof Ionicons.glyphMap;

export const formatDayTime = (iso?: string | null): string => {
  if (!iso) return '';
  try {
    const date = new Date(iso);
    const now = new Date();
    const isToday =
      date.getDate() === now.getDate() &&
      date.getMonth() === now.getMonth() &&
      date.getFullYear() === now.getFullYear();
    let hours = date.getHours();
    const minutes = date.getMinutes().toString().padStart(2, '0');
    const ampm = hours >= 12 ? t('م') : t('ص');
    hours = hours % 12 || 12;
    const hm = `${hours}:${minutes} ${ampm}`;
    if (isToday) return hm;
    const diffDays = Math.floor((now.getTime() - date.getTime()) / 86400000);
    if (diffDays === 1) return tf('أمس {}', hm);
    const y = date.getFullYear();
    const mo = (date.getMonth() + 1).toString().padStart(2, '0');
    const d = date.getDate().toString().padStart(2, '0');
    return `${d}/${mo}/${y} ${hm}`;
  } catch {
    return '';
  }
};

export const formatSeconds = (s?: number | null): string => {
  if (s == null) return '—';
  if (s < 60) return tf('{} ث', Math.round(s));
  if (s < 3600) return tf('{} د', Math.round(s / 60));
  return tf('{} س', (s / 3600).toFixed(1));
};

interface ManagerHeaderProps {
  title: string;
  sub?: string;
  onBack: () => void;
  icon?: IconName;
  iconColor?: string;
  right?: React.ReactNode;
}

export const ManagerHeader: React.FC<ManagerHeaderProps> = ({ title, sub, onBack, icon, iconColor = '#FBBF24', right }) => {
  const ui = useDirStyles(baseUi);
  const insets = useSafeAreaInsets();
  return (
    <View style={[ui.header, { paddingTop: Math.max(insets.top + 6, 16) }]}>
      <StatusBar barStyle="light-content" />
      <TouchableOpacity onPress={onBack} style={ui.backBtn} hitSlop={8}>
        <Ionicons name={dirIcon('arrow-forward', 'arrow-back')} size={24} color="#FFFFFF" />
      </TouchableOpacity>
      <View style={ui.headerTitleWrap}>
        <Text style={ui.headerTitle}>{title}</Text>
        {sub ? <Text style={ui.headerSub} numberOfLines={1}>{sub}</Text> : null}
      </View>
      {right}
      {icon ? <Ionicons name={icon} size={22} color={iconColor} style={ui.headerIcon} /> : null}
    </View>
  );
};

export const LoadingCenter: React.FC<{ label?: string }> = ({ label = t('جاري التحميل...') }) => {
  const ui = useDirStyles(baseUi);
  const du = useDirStyles(baseDu);
  const dark = useDarkMode();
  return (
    <View style={ui.centerBox}>
      <ActivityIndicator size="large" color={Colors.primary} />
      <Text style={[ui.centerText, dark && du.centerText]}>{label}</Text>
    </View>
  );
};

interface EmptyStateProps {
  icon: IconName;
  title: string;
  sub?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({ icon, title, sub }) => {
  const ui = useDirStyles(baseUi);
  const du = useDirStyles(baseDu);
  const dark = useDarkMode();
  return (
    <View style={ui.centerBox}>
      <View style={[ui.emptyIconWrap, dark && du.emptyIconWrap]}>
        <Ionicons name={icon} size={44} color={dark ? ChatDark.meta : '#C2C9CE'} />
      </View>
      <Text style={[ui.emptyTitle, dark && du.emptyTitle]}>{title}</Text>
      {sub ? <Text style={[ui.emptySub, dark && du.emptySub]}>{sub}</Text> : null}
    </View>
  );
};

interface PillProps {
  label: string;
  active?: boolean;
  onPress?: () => void;
}

export const Pill: React.FC<PillProps> = ({ label, active, onPress }) => {
  const ui = useDirStyles(baseUi);
  const du = useDirStyles(baseDu);
  const dark = useDarkMode();
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.7}
      style={[ui.pill, dark && du.pill, active && ui.pillActive]}
    >
      <Text style={[ui.pillText, dark && du.pillText, active && ui.pillTextActive]}>{label}</Text>
    </TouchableOpacity>
  );
};

interface StatChipProps {
  label: string;
  value: string | number;
  color?: string;
}

export const StatChip: React.FC<StatChipProps> = ({ label, value, color }) => {
  const ui = useDirStyles(baseUi);
  const du = useDirStyles(baseDu);
  const dark = useDarkMode();
  return (
    <View style={[ui.statChip, dark && du.statChip]}>
      <Text style={[ui.statValue, { color: color ?? (dark ? ChatDark.text : '#111B21') }]} numberOfLines={1}>{value}</Text>
      <Text style={[ui.statLabel, dark && du.statLabel]} numberOfLines={1}>{label}</Text>
    </View>
  );
};

export const baseUi = StyleSheet.create({
  header: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: Colors.headerBg,
    paddingBottom: 12,
    paddingHorizontal: 10,
    gap: 10,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleWrap: {
    flex: 1,
    alignItems: 'flex-end',
  },
  headerTitle: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'right',
  },
  headerSub: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: 11.5,
    marginTop: 2,
  },
  headerIcon: {
    marginLeft: 2,
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 12,
  },
  centerText: {
    fontSize: 13,
    color: '#667781',
  },
  emptyIconWrap: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#111B21',
  },
  emptySub: {
    fontSize: 13,
    color: '#667781',
    textAlign: 'center',
    lineHeight: 20,
  },
  pill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8EA',
  },
  pillActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  pillText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#54656F',
  },
  pillTextActive: {
    color: '#FFFFFF',
  },
  statChip: {
    flex: 1,
    minWidth: 70,
    backgroundColor: '#F4F6F7',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 6,
    alignItems: 'center',
    gap: 1,
  },
  statValue: {
    fontSize: 14,
    fontWeight: '800',
  },
  statLabel: {
    fontSize: 10,
    color: '#8696A0',
    fontWeight: '600',
  },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDu = StyleSheet.create({
  centerText: { color: ChatDark.textSub },
  emptyIconWrap: { backgroundColor: ChatDark.surface },
  emptyTitle: { color: ChatDark.text },
  emptySub: { color: ChatDark.textSub },
  pill: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  pillText: { color: ChatDark.textSub },
  statChip: { backgroundColor: ChatDark.surfaceAlt },
  statLabel: { color: ChatDark.meta },
});
