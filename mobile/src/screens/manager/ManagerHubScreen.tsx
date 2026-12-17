import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import {
  BackHandler,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors, ChatDark} from '../../constants/theme';
import { useAuth } from '../../context/AuthContext';
import { IconName } from './managerUi';
import { TeamMonitorScreen } from './TeamMonitorScreen';
import { WaitingRoomScreen } from './WaitingRoomScreen';
import { AgentsScreen } from './AgentsScreen';
import { DevicesScreen } from './DevicesScreen';
import { AutoReplyScreen } from './AutoReplyScreen';
import { ManagerAlertsScreen } from './ManagerAlertsScreen';
import { DailyReportScreen } from './DailyReportScreen';
import { AdminConsoleScreen } from './AdminConsoleScreen';
import { AuditLogScreen } from './AuditLogScreen';
import { LoginHistoryScreen } from './LoginHistoryScreen';
import { OriginsScreen } from './OriginsScreen';
import { ContactsScreen } from './ContactsScreen';
import { DeviceLinkScreen } from './DeviceLinkScreen';
import { ApiKeysScreen } from './ApiKeysScreen';
import { PlansScreen } from './PlansScreen';
import { RatingsScreen } from './RatingsScreen';
import { Conversation } from '../../types/crm';
import { SupportModal } from '../../components/SupportModal';
import { getDevices, getWaitingConversations, listAlerts } from '../../services/managerService';
import { dirIcon, dirStyles, t, tf, useDirStyles } from '../../services/i18n';

export type ManagerRoute =
  | 'hub'
  | 'team'
  | 'waiting'
  | 'agents'
  | 'devices'
  | 'autoreply'
  | 'alerts'
  | 'report'
  | 'admin'
  | 'audit'
  | 'logins'
  | 'origins'
  | 'contacts'
  | 'link'
  | 'apikeys'
  | 'plans'
  | 'ratings';

interface ManagerHubScreenProps {
  onBack: () => void;
  onOpenConversation?: (conversation: Conversation) => void;
  /** Deep-link target — the chat-list waiting banner lands on 'waiting'. */
  initialRoute?: ManagerRoute;
}

interface Tile {
  route: ManagerRoute;
  label: string;
  sub: string;
  icon: IconName;
  color: string;
  bg: string;
  adminOnly?: boolean;
}

const teamTiles = (): Tile[] => 
  [{ route: 'team', label: t('مراقبة الفريق'), sub: t('أداء مباشر + توزيع'), icon: 'pulse', color: '#0F766E', bg: '#CCFBF1' },
  { route: 'waiting', label: t('صالة الانتظار'), sub: t('كل المستني + توزيع تلقائي'), icon: 'hourglass', color: '#B91C1C', bg: '#FEE2E2' },
  { route: 'agents', label: t('الموظفون'), sub: t('إضافة وتعديل وحذف'), icon: 'people', color: '#1D4ED8', bg: '#DBEAFE' },
  { route: 'alerts', label: t('إشعارات المدير'), sub: t('تنبيهات استباقية'), icon: 'notifications', color: '#B45309', bg: '#FEF3C7' },
  { route: 'report', label: t('تقرير اليوم'), sub: t('ملخص الأداء اليومي'), icon: 'bar-chart', color: '#6D28D9', bg: '#EDE9FE' },
  { route: 'ratings', label: t('تقييمات الموظفين'), sub: t('ترتيب حسب النجوم'), icon: 'star', color: '#B45309', bg: '#FEF3C7' },
];

const systemTiles = (): Tile[] => 
  [{ route: 'devices', label: t('أجهزة الواتساب'), sub: t('حالة وإعادة اتصال'), icon: 'phone-portrait', color: '#047857', bg: '#D1FAE5' },
  { route: 'autoreply', label: t('الرد التلقائي'), sub: t('البوت والقواعد'), icon: 'chatbubble-ellipses', color: '#0369A1', bg: '#E0F2FE' },
  { route: 'contacts', label: t('جهات الاتصال'), sub: t('دليل العملاء'), icon: 'book', color: '#9F1239', bg: '#FFE4E6' },
  { route: 'origins', label: t('خريطة العملاء'), sub: t('توزيع جغرافي'), icon: 'earth', color: '#374151', bg: '#E5E7EB' },
  { route: 'link', label: t('ربط رقم جديد'), sub: t('QR أو كود تليفون'), icon: 'qr-code', color: '#0E7490', bg: '#CFFAFE' },
  { route: 'apikeys', label: t('مفاتيح API'), sub: t('تكامل خارجي'), icon: 'key', color: '#4F46E5', bg: '#E0E7FF' },
  { route: 'plans', label: t('الباقات والاشتراك'), sub: t('الخطة والإضافات'), icon: 'diamond', color: '#9333EA', bg: '#F3E8FF' },
];

const adminTiles = (): Tile[] => 
  [{ route: 'admin', label: t('كونسول المنصة'), sub: t('العملاء والأجهزة'), icon: 'grid', color: '#7C2D12', bg: '#FFEDD5', adminOnly: true },
  { route: 'audit', label: t('سجل التدقيق'), sub: t('مين عمل إيه'), icon: 'document-text', color: '#4C1D95', bg: '#EDE9FE', adminOnly: true },
  { route: 'logins', label: t('سجل الدخول'), sub: t('أمان الحسابات'), icon: 'shield-checkmark', color: '#831843', bg: '#FCE7F3', adminOnly: true },
];

const renderRow = (tile: Tile, badge: number | undefined, last: boolean, onPress: () => void, dark: boolean) => (
  <TouchableOpacity
    key={tile.route}
    style={[dirStyles(baseStyles).row, dark && dirStyles(baseDl).row, last && dirStyles(baseStyles).rowLast]}
    activeOpacity={0.7}
    onPress={onPress}
  >
    <Ionicons name={dirIcon('chevron-back', 'chevron-forward')} size={18} color={dark ? ChatDark.meta : '#C2C9CE'} />
    <View style={dirStyles(baseStyles).rowBody}>
      <Text style={[dirStyles(baseStyles).rowLabel, dark && dirStyles(baseDl).rowLabel]} numberOfLines={1}>{tile.label}</Text>
      <Text style={[dirStyles(baseStyles).rowSub, dark && dirStyles(baseDl).rowSub]} numberOfLines={1}>{tile.sub}</Text>
    </View>
    <View style={[dirStyles(baseStyles).rowIcon, { backgroundColor: tile.bg }]}>
      <Ionicons name={tile.icon} size={20} color={tile.color} />
      {badge ? (
        <View style={dirStyles(baseStyles).badge}>
          <Text style={dirStyles(baseStyles).badgeText}>{badge > 99 ? '99+' : badge}</Text>
        </View>
      ) : null}
    </View>
  </TouchableOpacity>
);

const renderSection = (title: string, tiles: Tile[], badges: Partial<Record<ManagerRoute, number>> | undefined, onPress: (r: ManagerRoute) => void, dark: boolean) => (
  <View key={title}>
    <Text style={[dirStyles(baseStyles).sectionTitle, dark && dirStyles(baseDl).sectionTitle]}>{title}</Text>
    <View style={[dirStyles(baseStyles).card, dark && dirStyles(baseDl).card]}>
      {tiles.map((t, i) => renderRow(t, badges?.[t.route], i === tiles.length - 1, () => onPress(t.route), dark))}
    </View>
  </View>
);

export const ManagerHubScreen: React.FC<ManagerHubScreenProps> = ({ onBack, onOpenConversation, initialRoute }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const dark = useDarkMode();
  const { isAdmin, user } = useAuth();
  const [route, setRoute] = useState<ManagerRoute>(initialRoute ?? 'hub');
  const [supportVisible, setSupportVisible] = useState(false);
  const [badges, setBadges] = useState<{ waiting?: number; devices?: number; alerts?: number }>({});
  const backToHub = useCallback(() => setRoute('hub'), []);

  useEffect(() => {
    if (route === 'hub') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setRoute('hub');
      return true;
    });
    return () => sub.remove();
  }, [route]);

  // Live tile badges — waiting chats, down devices, unread alerts. Fires in
  // parallel on hub mount; failures just leave the tile unbadged.
  useEffect(() => {
    if (route !== 'hub') return;
    Promise.allSettled([
      getWaitingConversations(),
      getDevices(),
      listAlerts(1),
    ]).then(([w, d, a]) => {
      setBadges({
        waiting: w.status === 'fulfilled' ? w.value.length : undefined,
        devices: d.status === 'fulfilled' ? d.value.filter((x) => x.status !== 'connected').length : undefined,
        alerts: a.status === 'fulfilled' ? a.value.unread : undefined,
      });
    });
  }, [route]);

  if (route === 'team') return <TeamMonitorScreen onBack={backToHub} onOpenConversation={onOpenConversation} />;
  if (route === 'waiting') return <WaitingRoomScreen onBack={backToHub} onOpenConversation={onOpenConversation} />;
  if (route === 'agents') return <AgentsScreen onBack={backToHub} />;
  if (route === 'devices') return <DevicesScreen onBack={backToHub} />;
  if (route === 'autoreply') return <AutoReplyScreen onBack={backToHub} />;
  if (route === 'alerts') return <ManagerAlertsScreen onBack={backToHub} onOpenConversation={onOpenConversation} />;
  if (route === 'report') return <DailyReportScreen onBack={backToHub} />;
  if (route === 'admin') return <AdminConsoleScreen onBack={backToHub} />;
  if (route === 'audit') return <AuditLogScreen onBack={backToHub} admin={isAdmin} />;
  if (route === 'logins') return <LoginHistoryScreen onBack={backToHub} />;
  if (route === 'origins') return <OriginsScreen onBack={backToHub} />;
  if (route === 'contacts') return <ContactsScreen onBack={backToHub} />;
  if (route === 'link') return <DeviceLinkScreen onBack={backToHub} />;
  if (route === 'apikeys') return <ApiKeysScreen onBack={backToHub} />;
  if (route === 'plans') return <PlansScreen onBack={backToHub} />;
  if (route === 'ratings') return <RatingsScreen onBack={backToHub} />;

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <StatusBar barStyle="light-content" />
      <View style={[styles.header, { paddingTop: Math.max(insets.top + 6, 16) }]}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn} hitSlop={8}>
          <Ionicons name={dirIcon('arrow-forward', 'arrow-back')} size={24} color="#FFFFFF" />
        </TouchableOpacity>
        <View style={styles.headerTitleWrap}>
          <Text style={styles.headerTitle}>{t('لوحة المدير')}</Text>
          <Text style={styles.headerSub}>
            {isAdmin ? t('مدير المنصة — صلاحيات كاملة') : tf('أهلًا {}', user?.name ?? '')}
          </Text>
        </View>
        <Ionicons name="briefcase" size={22} color="#FBBF24" style={styles.headerIcon} />
      </View>

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        {renderSection(t('فريق العمل'), teamTiles(), { waiting: badges.waiting, alerts: badges.alerts }, setRoute, dark)}
        {renderSection(t('النظام'), systemTiles(), { devices: badges.devices }, setRoute, dark)}
        {isAdmin ? renderSection(t('المنصة'), adminTiles(), undefined, setRoute, dark) : null}

        <TouchableOpacity style={[styles.supportCard, dark && dl.supportCard]} activeOpacity={0.75} onPress={() => setSupportVisible(true)}>
          <View style={[styles.supportIcon, dark && dl.supportIcon]}>
            <Ionicons name="headset" size={20} color="#0E7C45" />
          </View>
          <View style={styles.supportBody}>
            <Text style={[styles.supportTitle, dark && dl.supportTitle]}>{t('دعم التطبيق')}</Text>
            <Text style={[styles.supportSub, dark && dl.supportSub]}>{t('عندك مشكلة أو اقتراح؟ راسل فريق CareBot مباشرة')}</Text>
          </View>
          <Ionicons name={dirIcon('chevron-back', 'chevron-forward')} size={16} color={dark ? ChatDark.meta : '#8696A0'} />
        </TouchableOpacity>

        <View style={{ height: insets.bottom + 20 }} />
      </ScrollView>

      <SupportModal visible={supportVisible} onClose={() => setSupportVisible(false)} />
    </View>
  );
};

const baseStyles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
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
  headerTitleWrap: { flex: 1, alignItems: 'flex-end' },
  headerTitle: { color: '#FFFFFF', fontSize: 18, fontWeight: '800', textAlign: 'right' },
  headerSub: { color: 'rgba(255,255,255,0.72)', fontSize: 11.5, marginTop: 2 },
  headerIcon: { marginLeft: 2 },
  body: { paddingHorizontal: 14, paddingTop: 10 },
  sectionTitle: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#54656F',
    textAlign: 'right',
    marginHorizontal: 4,
    marginTop: 8,
    marginBottom: 8,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E6EAEE',
    overflow: 'hidden',
    marginBottom: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 11,
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F0F2F5',
  },
  rowLast: { borderBottomWidth: 0 },
  rowBody: { flex: 1, alignItems: 'flex-end', gap: 2 },
  rowLabel: { fontSize: 14, fontWeight: '700', color: '#111B21' },
  rowSub: { fontSize: 11, color: '#8696A0' },
  rowIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: -5,
    left: -5,
    minWidth: 19,
    height: 19,
    borderRadius: 10,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  badgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
  supportCard: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    gap: 12,
    borderWidth: 1,
    borderColor: '#BBF7D0',
    marginTop: 6,
  },
  supportIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#DCFCE7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  supportBody: { flex: 1, gap: 2 },
  supportTitle: { fontSize: 14, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  supportSub: { fontSize: 11.5, color: '#8696A0', textAlign: 'right' },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  sectionTitle: { color: ChatDark.textSub },
  card: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  row: { borderBottomColor: ChatDark.hairline },
  rowLabel: { color: ChatDark.text },
  rowSub: { color: ChatDark.meta },
  supportCard: { backgroundColor: ChatDark.surface },
  supportIcon: { backgroundColor: 'rgba(0,168,132,0.14)' },
  supportTitle: { color: ChatDark.text },
  supportSub: { color: ChatDark.meta },
});
