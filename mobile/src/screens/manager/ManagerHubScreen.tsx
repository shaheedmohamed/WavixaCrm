import React, { useCallback, useEffect, useState } from 'react';
import {
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors } from '../../constants/theme';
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

type ManagerRoute =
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

const TEAM_TILES: Tile[] = [
  { route: 'team', label: 'مراقبة الفريق', sub: 'أداء مباشر + توزيع', icon: 'pulse', color: '#0F766E', bg: '#CCFBF1' },
  { route: 'waiting', label: 'صالة الانتظار', sub: 'كل المستني + توزيع تلقائي', icon: 'hourglass', color: '#B91C1C', bg: '#FEE2E2' },
  { route: 'agents', label: 'الموظفون', sub: 'إضافة وتعديل وحذف', icon: 'people', color: '#1D4ED8', bg: '#DBEAFE' },
  { route: 'alerts', label: 'إشعارات المدير', sub: 'تنبيهات استباقية', icon: 'notifications', color: '#B45309', bg: '#FEF3C7' },
  { route: 'report', label: 'تقرير اليوم', sub: 'ملخص الأداء اليومي', icon: 'bar-chart', color: '#6D28D9', bg: '#EDE9FE' },
  { route: 'ratings', label: 'تقييمات الموظفين', sub: 'ترتيب حسب النجوم', icon: 'star', color: '#B45309', bg: '#FEF3C7' },
];

const SYSTEM_TILES: Tile[] = [
  { route: 'devices', label: 'أجهزة الواتساب', sub: 'حالة وإعادة اتصال', icon: 'phone-portrait', color: '#047857', bg: '#D1FAE5' },
  { route: 'autoreply', label: 'الرد التلقائي', sub: 'البوت والقواعد', icon: 'chatbubble-ellipses', color: '#0369A1', bg: '#E0F2FE' },
  { route: 'contacts', label: 'جهات الاتصال', sub: 'دليل العملاء', icon: 'book', color: '#9F1239', bg: '#FFE4E6' },
  { route: 'origins', label: 'خريطة العملاء', sub: 'توزيع جغرافي', icon: 'earth', color: '#374151', bg: '#E5E7EB' },
  { route: 'link', label: 'ربط رقم جديد', sub: 'QR أو كود تليفون', icon: 'qr-code', color: '#0E7490', bg: '#CFFAFE' },
  { route: 'apikeys', label: 'مفاتيح API', sub: 'تكامل خارجي', icon: 'key', color: '#4F46E5', bg: '#E0E7FF' },
  { route: 'plans', label: 'الباقات والاشتراك', sub: 'الخطة والإضافات', icon: 'diamond', color: '#9333EA', bg: '#F3E8FF' },
];

const ADMIN_TILES: Tile[] = [
  { route: 'admin', label: 'كونسول المنصة', sub: 'العملاء والأجهزة', icon: 'grid', color: '#7C2D12', bg: '#FFEDD5', adminOnly: true },
  { route: 'audit', label: 'سجل التدقيق', sub: 'مين عمل إيه', icon: 'document-text', color: '#4C1D95', bg: '#EDE9FE', adminOnly: true },
  { route: 'logins', label: 'سجل الدخول', sub: 'أمان الحسابات', icon: 'shield-checkmark', color: '#831843', bg: '#FCE7F3', adminOnly: true },
];

const TileCard: React.FC<{ tile: Tile; badge?: number; onPress: () => void }> = ({ tile, badge, onPress }) => (
  <TouchableOpacity style={styles.tile} activeOpacity={0.7} onPress={onPress}>
    <View style={[styles.tileIcon, { backgroundColor: tile.bg }]}>
      <Ionicons name={tile.icon} size={24} color={tile.color} />
      {badge ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{badge > 99 ? '99+' : badge}</Text>
        </View>
      ) : null}
    </View>
    <Text style={styles.tileLabel} numberOfLines={1}>{tile.label}</Text>
    <Text style={styles.tileSub} numberOfLines={1}>{tile.sub}</Text>
  </TouchableOpacity>
);

const TileSection: React.FC<{ title: string; tiles: Tile[]; badges?: Partial<Record<ManagerRoute, number>>; onPress: (r: ManagerRoute) => void }> = ({ title, tiles, badges, onPress }) => (
  <View style={styles.section}>
    <Text style={styles.sectionTitle}>{title}</Text>
    <View style={styles.grid}>
      {tiles.map((t) => (
        <TileCard key={t.route} tile={t} badge={badges?.[t.route]} onPress={() => onPress(t.route)} />
      ))}
    </View>
  </View>
);

export const ManagerHubScreen: React.FC<ManagerHubScreenProps> = ({ onBack, onOpenConversation, initialRoute }) => {
  const insets = useSafeAreaInsets();
  const { isAdmin, user } = useAuth();
  const [route, setRoute] = useState<ManagerRoute>(initialRoute ?? 'hub');
  const [supportVisible, setSupportVisible] = useState(false);
  const [badges, setBadges] = useState<{ waiting?: number; devices?: number; alerts?: number }>({});
  const backToHub = useCallback(() => setRoute('hub'), []);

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
    <View style={styles.safeArea}>
      <StatusBar barStyle="light-content" />
      <View style={[styles.header, { paddingTop: Math.max(insets.top + 6, 16) }]}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn} hitSlop={8}>
          <Ionicons name="arrow-forward" size={24} color="#FFFFFF" />
        </TouchableOpacity>
        <View style={styles.headerTitleWrap}>
          <Text style={styles.headerTitle}>لوحة المدير</Text>
          <Text style={styles.headerSub}>
            {isAdmin ? 'مدير المنصة — صلاحيات كاملة' : `أهلًا ${user?.name ?? ''}`}
          </Text>
        </View>
        <Ionicons name="briefcase" size={22} color="#FBBF24" style={styles.headerIcon} />
      </View>

      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <TileSection title="فريق العمل" tiles={TEAM_TILES} badges={{ waiting: badges.waiting, alerts: badges.alerts }} onPress={setRoute} />
        <TileSection title="النظام" tiles={SYSTEM_TILES} badges={{ devices: badges.devices }} onPress={setRoute} />
        {isAdmin ? <TileSection title="المنصة" tiles={ADMIN_TILES} onPress={setRoute} /> : null}

        <TouchableOpacity style={styles.supportCard} activeOpacity={0.75} onPress={() => setSupportVisible(true)}>
          <View style={styles.supportIcon}>
            <Ionicons name="headset" size={20} color="#25D366" />
          </View>
          <View style={styles.supportBody}>
            <Text style={styles.supportTitle}>دعم التطبيق</Text>
            <Text style={styles.supportSub}>عندك مشكلة أو اقتراح؟ راسل فريق CareBot مباشرة</Text>
          </View>
          <Ionicons name="chevron-back" size={16} color="#8696A0" />
        </TouchableOpacity>

        <View style={{ height: insets.bottom + 20 }} />
      </ScrollView>

      <SupportModal visible={supportVisible} onClose={() => setSupportVisible(false)} />
    </View>
  );
};

const styles = StyleSheet.create({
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
  body: { paddingHorizontal: 14, paddingTop: 14 },
  section: { marginBottom: 20 },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#54656F',
    textAlign: 'right',
    marginBottom: 10,
  },
  grid: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: 10,
  },
  tile: {
    width: '48%',
    flexGrow: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    alignItems: 'flex-end',
    gap: 6,
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  tileIcon: {
    width: 46,
    height: 46,
    borderRadius: 12,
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
  tileLabel: { fontSize: 14.5, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  tileSub: { fontSize: 11, color: '#8696A0', textAlign: 'right' },
  supportCard: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    gap: 12,
    borderWidth: 1,
    borderColor: '#BBF7D0',
  },
  supportIcon: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#DCFCE7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  supportBody: { flex: 1, gap: 2 },
  supportTitle: { fontSize: 14, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  supportSub: { fontSize: 11.5, color: '#8696A0', textAlign: 'right' },
});
