import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Image,
  ScrollView,
  Alert,
  Switch,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { Colors } from '../constants/theme';
import { Config } from '../constants/config';
import { chatPrefs } from '../services/chatPrefs';
import { SupportModal } from '../components/SupportModal';

interface ProfileScreenProps {
  onBack: () => void;
}

type SettingsPage = 'hub' | 'account' | 'display' | 'support';

export const ProfileScreen: React.FC<ProfileScreenProps> = ({ onBack }) => {
  const { user, logout, isAgent } = useAuth();
  const insets = useSafeAreaInsets();
  const [page, setPage] = useState<SettingsPage>('hub');
  const [groupsInChats, setGroupsInChats] = useState(() => chatPrefs.isGroupsInChats());
  const [appBadge, setAppBadge] = useState(() => chatPrefs.isAppBadgeEnabled());
  const [waitingBanner, setWaitingBanner] = useState(() => chatPrefs.isWaitingBannerEnabled());
  const [supportVisible, setSupportVisible] = useState(false);

  const handleLogout = () => {
    Alert.alert('تسجيل الخروج', 'هل تريد بالتأكيد تسجيل الخروج من التطبيق؟', [
      { text: 'إلغاء', style: 'cancel' },
      { text: 'تسجيل الخروج', style: 'destructive', onPress: logout },
    ]);
  };

  const goBack = () => { if (page !== 'hub') setPage('hub'); else onBack(); };
  const titles: Record<SettingsPage, string> = {
    hub: 'الإعدادات',
    account: 'بيانات الحساب',
    display: 'تفضيلات العرض',
    support: 'الدعم والمساعدة',
  };

  const renderNavRow = (o: { icon: string; color: string; bg: string; label: string; sub?: string; onPress: () => void; danger?: boolean; last?: boolean }) => { const { icon, color, bg, label, sub, onPress, danger, last } = o; return (
    <TouchableOpacity style={[styles.navRow, last && { borderBottomWidth: 0 }]} onPress={onPress} activeOpacity={0.7}>
      <Ionicons name="chevron-back" size={18} color={danger ? '#EF4444' : '#8696A0'} />
      <View style={styles.navBody}>
        <Text style={[styles.navLabel, danger && { color: '#EF4444' }]}>{label}</Text>
        {sub ? <Text style={styles.navSub} numberOfLines={1}>{sub}</Text> : null}
      </View>
      <View style={[styles.navIcon, { backgroundColor: bg }]}>
        <Ionicons name={icon as never} size={20} color={color} />
      </View>
    </TouchableOpacity>
  ); };

  const renderPrefRow = (o: { icon: string; label: string; hint: string; value: boolean; onChange: (v: boolean) => void; last?: boolean }) => { const { icon, label, hint, value, onChange, last } = o; return (
    <View style={[styles.prefRow, last && { borderBottomWidth: 0 }]}>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ false: '#D1D5DB', true: Colors.primary }}
        thumbColor="#FFFFFF"
      />
      <View style={styles.prefBody}>
        <View style={styles.prefLabelRow}>
          <Text style={styles.prefLabel}>{label}</Text>
          <Ionicons name={icon as never} size={18} color={Colors.primary} />
        </View>
        <Text style={styles.prefHint}>{hint}</Text>
      </View>
    </View>
  ); };

  const renderInfoRow = (o: { label: string; value: string; last?: boolean }) => { const { label, value, last } = o; return (
    <View style={[styles.infoRow, last && { borderBottomWidth: 0 }]}>
      <Text style={styles.infoValue}>{value}</Text>
      <Text style={styles.infoLabel}>{label}</Text>
    </View>
  ); };

  return (
    <View style={styles.safeArea}>
      <View style={[styles.header, { paddingTop: Math.max(insets.top + 6, 16) }]}>
        <TouchableOpacity onPress={goBack} style={styles.backBtn} hitSlop={8}>
          <Ionicons name="arrow-forward" size={24} color="#FFFFFF" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{titles[page]}</Text>
        <View style={{ width: 32 }} />
      </View>

      <ScrollView style={styles.content} contentContainerStyle={{ paddingBottom: Math.max(insets.bottom + 20, 24) }} showsVerticalScrollIndicator={false}>

        {page === 'hub' && (
          <>
            {/* Compact profile card */}
            <View style={styles.userCard}>
              <View style={styles.avatarWrap}>
                {user?.avatar ? (
                  <Image source={{ uri: user.avatar }} style={styles.avatar} />
                ) : (
                  <View style={styles.avatarPlaceholder}>
                    <Text style={styles.avatarLetter}>{user?.name ? user.name.charAt(0).toUpperCase() : 'C'}</Text>
                  </View>
                )}
                <View style={styles.onlineDot} />
              </View>
              <Text style={styles.userName}>{user?.name || 'مستخدم'}</Text>
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{isAgent ? 'موظف خدمة عملاء' : 'مدير النظام'}</Text>
              </View>
            </View>

            {/* Settings nav */}
            <View style={styles.navCard}>
              {renderNavRow({ icon: 'person-circle', color: '#1D4ED8', bg: '#DBEAFE', label: 'بيانات الحساب', sub: 'المعرّف والصلاحيات والمجموعة', onPress: () => setPage('account') })}
              {renderNavRow({ icon: 'color-palette', color: '#6D28D9', bg: '#EDE9FE', label: 'تفضيلات العرض', sub: 'المجموعات، العداد، الأشرطة', onPress: () => setPage('display') })}
              {renderNavRow({ icon: 'help-buoy', color: '#0E7C45', bg: '#DCFCE7', label: 'الدعم والمساعدة', sub: 'تواصل معنا + عن التطبيق', onPress: () => setPage('support'), last: true })}
            </View>

            <View style={styles.navCard}>
              {renderNavRow({ icon: 'log-out', color: '#EF4444', bg: '#FEE2E2', label: 'تسجيل الخروج', onPress: handleLogout, danger: true, last: true })}
            </View>

            <Text style={styles.version}>CareBot v{Config.appVersion}</Text>
          </>
        )}

        {page === 'account' && (
          <View style={styles.pageCard}>
            {renderInfoRow({ label: 'الاسم', value: user?.name || '-' })}
            {renderInfoRow({label: "البريد الإلكتروني", value: user?.email || '-'})}
            {renderInfoRow({label: "معرّف الموظف (ID)", value: String(user?.id ?? '-')})}
            {renderInfoRow({label: "الدور", value: isAgent ? 'موظف خدمة عملاء' : 'مدير النظام'})}
            {user?.group_name ? renderInfoRow({ label: 'المجموعة / الفريق', value: user.group_name }) : null}
            {isAgent && user?.max_active_chats
              ? renderInfoRow({ label: 'عبء المحادثات النشطة', value: `${user.active_chats || 0} من ${user.max_active_chats}` })
              : null}
            {renderInfoRow({ label: 'إصدار التطبيق', value: Config.appVersion, last: true })}
          </View>
        )}

        {page === 'display' && (
          <View style={styles.pageCard}>
            {renderPrefRow({
              icon: 'account-group-outline',
              label: 'إظهار المجموعات ضمن الشاتات',
              hint: 'محادثات المجموعات تظهر جوه فلتر الشاتات بدل فلتر منفصل',
              value: groupsInChats,
              onChange: (v) => { setGroupsInChats(v); chatPrefs.setGroupsInChats(v); },
            })}
            {renderPrefRow({
              icon: 'notifications-outline',
              label: 'عداد غير المقروء على الأيقونة',
              hint: 'عدد الرسايل الغير مقروءة يظهر على أيقونة التطبيق من بره',
              value: appBadge,
              onChange: (v) => { setAppBadge(v); chatPrefs.setAppBadge(v); },
              last: isAgent,
            })}
            {!isAgent && renderPrefRow({
              icon: 'hourglass-outline',
              label: 'شريط المحادثات المستنية',
              hint: 'شريط أحمر فوق قايمة الشاتات يعد المحادثات اللي مستنية رد',
              value: waitingBanner,
              onChange: (v) => { setWaitingBanner(v); chatPrefs.setWaitingBanner(v); },
              last: true,
            })}
          </View>
        )}

        {page === 'support' && (
          <>
            <View style={styles.pageCard}>
              {renderNavRow({ icon: 'headset', color: '#0E7C45', bg: '#DCFCE7', label: 'تواصل مع دعم التطبيق', sub: 'مشكلة أو اقتراح؟ راسلنا مباشرة', onPress: () => setSupportVisible(true) })}
              {renderNavRow({ icon: 'information-circle', color: '#1D4ED8', bg: '#DBEAFE', label: 'عن تطبيق CareBot', sub: `الإصدار ${Config.appVersion}`, onPress: () => Alert.alert('CareBot', 'تطبيق خدمة العملاء وإدارة محادثات واتساب — CareBot'), last: true })}
            </View>
            <View style={styles.pageCard}>
              {renderNavRow({ icon: 'log-out', color: '#EF4444', bg: '#FEE2E2', label: 'تسجيل الخروج', onPress: handleLogout, danger: true, last: true })}
            </View>
          </>
        )}
      </ScrollView>

      <SupportModal visible={supportVisible} onClose={() => setSupportVisible(false)} />
    </View>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: Colors.headerBg },
  header: {
    backgroundColor: Colors.headerBg,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  backBtn: { padding: 4 },
  headerTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
  content: { flex: 1, backgroundColor: '#F0F2F5' },
  // Compact profile card (hub only)
  userCard: {
    backgroundColor: '#FFFFFF',
    paddingVertical: 18,
    alignItems: 'center',
    marginBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  avatarWrap: { position: 'relative', marginBottom: 8 },
  avatar: { width: 60, height: 60, borderRadius: 30 },
  avatarPlaceholder: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarLetter: { color: '#FFFFFF', fontSize: 26, fontWeight: '800' },
  onlineDot: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    width: 15,
    height: 15,
    borderRadius: 8,
    backgroundColor: '#25D366',
    borderWidth: 2.5,
    borderColor: '#FFFFFF',
  },
  userName: { fontSize: 16, fontWeight: '800', color: '#111B21', marginBottom: 6 },
  badge: { backgroundColor: '#E8F8F5', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 12 },
  badgeText: { color: Colors.primaryDark, fontSize: 11.5, fontWeight: '700' },
  // Nav cards (hub + sub-pages share the same row component)
  navCard: {
    backgroundColor: '#FFFFFF',
    marginHorizontal: 12,
    marginBottom: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E6EAEE',
    overflow: 'hidden',
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F0F2F5',
  },
  navIcon: { width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  navBody: { flex: 1, alignItems: 'flex-end', gap: 2 },
  navLabel: { fontSize: 14, fontWeight: '700', color: '#111B21' },
  navSub: { fontSize: 11, color: '#8696A0' },
  version: { textAlign: 'center', fontSize: 11.5, color: '#8696A0', marginTop: 4 },
  // Sub-page cards
  pageCard: {
    backgroundColor: '#FFFFFF',
    marginHorizontal: 12,
    marginTop: 12,
    marginBottom: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E6EAEE',
    paddingHorizontal: 14,
    overflow: 'hidden',
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F0F2F5',
  },
  infoLabel: { fontSize: 13, color: '#54656F', fontWeight: '600' },
  infoValue: { fontSize: 13, color: '#111B21', fontWeight: '700' },
  prefRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F0F2F5',
  },
  prefBody: { flex: 1, alignItems: 'flex-end', gap: 3 },
  prefLabelRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  prefLabel: { fontSize: 13.5, fontWeight: '700', color: '#111B21' },
  prefHint: { fontSize: 11.5, color: '#8696A0', textAlign: 'right', lineHeight: 16 },
});
