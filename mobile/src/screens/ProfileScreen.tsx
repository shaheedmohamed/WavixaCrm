import React, { useEffect, useState } from 'react';
import { useAppChrome } from '../context/ChromeContext';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Alert,
  BackHandler,
  Switch,
} from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { Colors, ChatDark } from '../constants/theme';
import { Config } from '../constants/config';
import { chatPrefs } from '../services/chatPrefs';
import { wallpaperPrefs } from '../services/wallpaperPrefs';
import { useDarkMode } from '../hooks/useDarkMode';
import { SupportModal } from '../components/SupportModal';
import { LanguagePickerModal } from '../components/LanguagePickerModal';
import { ThemePickerModal } from '../components/ThemePickerModal';
import type { ManagerRoute } from './manager/ManagerHubScreen';
import { dirIcon, getLang, getLangPref, t, tf, useDirStyles } from '../services/i18n';

interface ProfileScreenProps {
  onBack: () => void;
  onOpenManager?: (route: ManagerRoute) => void;
  /** Opens the gestures & shortcuts guide — its BottomNav tab moved here. */
  onOpenGestures?: () => void;
}

type SettingsPage = 'hub' | 'account' | 'display' | 'support' | 'manage';

// Pastel icon chips (#DBEAFE-style) read as glowing rectangles on dark —
// re-emit them as the same hue at ~16% alpha so they sit inside the card.
const tint16 = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.16)`;
};

export const ProfileScreen: React.FC<ProfileScreenProps> = ({ onBack, onOpenManager, onOpenGestures }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const { user, logout, isAgent, isAdmin } = useAuth();
  const insets = useSafeAreaInsets();
  const [page, setPage] = useState<SettingsPage>('hub');
  const [groupsInChats, setGroupsInChats] = useState(() => chatPrefs.isGroupsInChats());
  const [appBadge, setAppBadge] = useState(() => chatPrefs.isAppBadgeEnabled());
  const [waitingBanner, setWaitingBanner] = useState(() => chatPrefs.isWaitingBannerEnabled());
  // Live «الوضع الداكن» pref — flipping the switch notifies every subscribed
  // surface (chat room, chat list, sheets) so they restyle without remounting.
  const waDarkWallpaper = useDarkMode();
  const dark = waDarkWallpaper;
  const [supportVisible, setSupportVisible] = useState(false);
  const [langPickerVisible, setLangPickerVisible] = useState(false);
  const [themePickerVisible, setThemePickerVisible] = useState(false);
  // The pickers write prefs without remounting when the resolution doesn't
  // change (e.g. system == the explicit pick) — this tick forces the sub
  // labels to re-read after either sheet closes.
  const [, setPrefsTick] = useState(0);

  const handleLogout = () => {
    Alert.alert(t('تسجيل الخروج'), t('هل تريد بالتأكيد تسجيل الخروج من التطبيق؟'), [
      { text: t('إلغاء'), style: 'cancel' },
      { text: t('تسجيل الخروج'), style: 'destructive', onPress: logout },
    ]);
  };

  const goBack = () => { if (page !== 'hub') setPage('hub'); else onBack(); };

  // Language switch — opens LanguagePickerModal; picking a row calls setLang()
  // which notifies subscribers, and RootShell's key={lang} remount flips the
  // whole app live (no restart needed).
  const pickLanguage = () => setLangPickerVisible(true);

  useEffect(() => {
    if (page === 'hub') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setPage('hub');
      return true;
    });
    return () => sub.remove();
  }, [page]);
  const titles: Record<SettingsPage, string> = {
    hub: t('الإعدادات'),
    account: t('بيانات الحساب'),
    display: t('تفضيلات العرض'),
    support: t('الدعم والمساعدة'),
    manage: t('إدارة النظام'),
  };

  const { setHeader } = useAppChrome();
  useEffect(() => {
    setHeader({ title: titles[page], onBack: goBack });
    return () => setHeader(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, onBack, setHeader]);

  const renderNavRow = (o: { icon: string; color: string; bg: string; label: string; sub?: string; onPress: () => void; danger?: boolean; last?: boolean }) => { const { icon, color, bg, label, sub, onPress, danger, last } = o; return (
    <TouchableOpacity style={[styles.navRow, dark && dl.navRow, last && { borderBottomWidth: 0 }]} onPress={onPress} activeOpacity={0.7}>
      <Ionicons name={dirIcon('chevron-back', 'chevron-forward')} size={18} color={danger ? '#EF4444' : dark ? ChatDark.meta : '#8696A0'} />
      <View style={styles.navBody}>
        <Text style={[styles.navLabel, dark && dl.navLabel, danger && { color: '#EF4444' }]}>{label}</Text>
        {sub ? <Text style={[styles.navSub, dark && dl.navSub]} numberOfLines={1}>{sub}</Text> : null}
      </View>
      <View style={[styles.navIcon, { backgroundColor: dark ? tint16(bg) : bg }]}>
        <Ionicons name={icon as never} size={20} color={color} />
      </View>
    </TouchableOpacity>
  ); };

  const renderPrefRow = (o: { icon: string; label: string; hint: string; value: boolean; onChange: (v: boolean) => void; last?: boolean }) => { const { icon, label, hint, value, onChange, last } = o; return (
    <View style={[styles.prefRow, dark && dl.prefRow, last && { borderBottomWidth: 0 }]}>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ false: dark ? ChatDark.hairline : '#D1D5DB', true: Colors.primary }}
        thumbColor="#FFFFFF"
      />
      <View style={styles.prefBody}>
        <View style={styles.prefLabelRow}>
          <Text style={[styles.prefLabel, dark && dl.prefLabel]}>{label}</Text>
          <Ionicons name={icon as never} size={18} color={dark ? '#00A884' : Colors.primary} />
        </View>
        <Text style={[styles.prefHint, dark && dl.prefHint]}>{hint}</Text>
      </View>
    </View>
  ); };

  const renderInfoRow = (o: { label: string; value: string; last?: boolean }) => { const { label, value, last } = o; return (
    <View style={[styles.infoRow, dark && dl.infoRow, last && { borderBottomWidth: 0 }]}>
      <Text style={[styles.infoValue, dark && dl.infoValue]}>{value}</Text>
      <Text style={[styles.infoLabel, dark && dl.infoLabel]}>{label}</Text>
    </View>
  ); };

  return (
    <View style={styles.safeArea}>

      <ScrollView style={[styles.content, dark && dl.content]} contentContainerStyle={{ paddingBottom: Math.max(insets.bottom + 20, 24) }} showsVerticalScrollIndicator={false}>

        {page === 'hub' && (
          <>
            {/* Compact profile card */}
            <View style={[styles.userCard, dark && dl.userCard]}>
              <View style={styles.avatarWrap}>
                {user?.avatar ? (
                  <Image source={{ uri: user.avatar }} style={styles.avatar} />
                ) : (
                  <View style={styles.avatarPlaceholder}>
                    <Text style={styles.avatarLetter}>{user?.name ? user.name.charAt(0).toUpperCase() : 'C'}</Text>
                  </View>
                )}
                <View style={[styles.onlineDot, dark && dl.onlineDot]} />
              </View>
              <Text style={[styles.userName, dark && dl.userName]}>{user?.name || t('مستخدم')}</Text>
              <View style={[styles.badge, dark && dl.badge]}>
                <Text style={[styles.badgeText, dark && dl.badgeText]}>{isAgent ? t('موظف خدمة عملاء') : t('مدير النظام')}</Text>
              </View>
            </View>

            {/* Settings nav */}
            <View style={[styles.navCard, dark && dl.navCard]}>
              {renderNavRow({ icon: 'person-circle', color: '#1D4ED8', bg: '#DBEAFE', label: t('بيانات الحساب'), sub: t('المعرّف والصلاحيات والمجموعة'), onPress: () => setPage('account') })}
              {renderNavRow({ icon: 'color-palette', color: '#6D28D9', bg: '#EDE9FE', label: t('تفضيلات العرض'), sub: t('المجموعات، العداد، الأشرطة'), onPress: () => setPage('display') })}
              {renderNavRow({ icon: 'language', color: '#0369A1', bg: '#E0F2FE', label: t('اللغة / Language'), sub: getLangPref() === 'system' ? t('حسب نظام الجهاز') : getLang() === 'ar' ? t('العربية') : 'English', onPress: pickLanguage })}
              {onOpenGestures ? renderNavRow({ icon: 'flash', color: '#0E7C9E', bg: '#CFFAFE', label: t('الإيماءات والاختصارات'), sub: t('كل الحركات اللي بتسرّع شغلك'), onPress: onOpenGestures }) : null}
              {!isAgent && onOpenManager ? renderNavRow({ icon: 'briefcase', color: '#B45309', bg: '#FEF3C7', label: t('إدارة النظام'), sub: t('الأجهزة، الموظفين، الباقات والمزيد'), onPress: () => setPage('manage') }) : null}
              {renderNavRow({ icon: 'help-buoy', color: '#0E7C45', bg: '#DCFCE7', label: t('الدعم والمساعدة'), sub: t('تواصل معنا + عن التطبيق'), onPress: () => setPage('support'), last: true })}
            </View>

            <View style={[styles.navCard, dark && dl.navCard]}>
              {renderNavRow({ icon: 'log-out', color: '#EF4444', bg: '#FEE2E2', label: t('تسجيل الخروج'), onPress: handleLogout, danger: true, last: true })}
            </View>

            <Text style={[styles.version, dark && dl.version]}>CareBot v{Config.appVersion}</Text>
          </>
        )}

        {page === 'account' && (
          <View style={[styles.pageCard, dark && dl.pageCard]}>
            {renderInfoRow({ label: t('الاسم'), value: user?.name || '-' })}
            {renderInfoRow({label: t("البريد الإلكتروني"), value: user?.email || '-'})}
            {renderInfoRow({label: t("معرّف الموظف (ID)"), value: String(user?.id ?? '-')})}
            {renderInfoRow({label: t("الدور"), value: isAgent ? t('موظف خدمة عملاء') : t('مدير النظام')})}
            {user?.group_name ? renderInfoRow({ label: t('المجموعة / الفريق'), value: user.group_name }) : null}
            {isAgent && user?.max_active_chats
              ? renderInfoRow({ label: t('عبء المحادثات النشطة'), value: tf('{} من {}', user.active_chats || 0, user.max_active_chats) })
              : null}
            {renderInfoRow({ label: t('إصدار التطبيق'), value: Config.appVersion, last: true })}
          </View>
        )}

        {page === 'display' && (
          <View style={[styles.pageCard, dark && dl.pageCard]}>
            {renderPrefRow({
              icon: 'people-outline',
              label: t('إظهار المجموعات ضمن الشاتات'),
              hint: t('محادثات المجموعات تظهر جوه فلتر الشاتات بدل فلتر منفصل'),
              value: groupsInChats,
              onChange: (v) => { setGroupsInChats(v); chatPrefs.setGroupsInChats(v); },
            })}
            {renderPrefRow({
              icon: 'notifications-outline',
              label: t('عداد غير المقروء على الأيقونة'),
              hint: t('عدد الرسايل الغير مقروءة يظهر على أيقونة التطبيق من بره'),
              value: appBadge,
              onChange: (v) => { setAppBadge(v); chatPrefs.setAppBadge(v); },
            })}
            {!isAgent && renderPrefRow({
              icon: 'hourglass-outline',
              label: t('شريط المحادثات المستنية'),
              hint: t('شريط أحمر فوق قايمة الشاتات يعد المحادثات اللي مستنية رد'),
              value: waitingBanner,
              onChange: (v) => { setWaitingBanner(v); chatPrefs.setWaitingBanner(v); },
            })}
            {renderNavRow({
              icon: 'moon',
              color: '#6D28D9',
              bg: '#EDE9FE',
              label: t('الوضع الداكن'),
              sub: (() => {
                const pref = wallpaperPrefs.getCachedPref(user?.id ?? null);
                return pref === 'system' ? t('حسب نظام الجهاز') : pref === 'waDark' ? t('داكن') : t('فاتح');
              })(),
              onPress: () => setThemePickerVisible(true),
              last: true,
            })}
          </View>
        )}

        {page === 'support' && (
          <>
            <View style={[styles.pageCard, dark && dl.pageCard]}>
              {renderNavRow({ icon: 'headset', color: '#0E7C45', bg: '#DCFCE7', label: t('تواصل مع دعم التطبيق'), sub: t('مشكلة أو اقتراح؟ راسلنا مباشرة'), onPress: () => setSupportVisible(true) })}
              {renderNavRow({ icon: 'information-circle', color: '#1D4ED8', bg: '#DBEAFE', label: t('عن تطبيق CareBot'), sub: tf('الإصدار {}', Config.appVersion), onPress: () => Alert.alert('CareBot', t('تطبيق خدمة العملاء وإدارة محادثات واتساب — CareBot')), last: true })}
            </View>
            <View style={[styles.pageCard, dark && dl.pageCard]}>
              {renderNavRow({ icon: 'log-out', color: '#EF4444', bg: '#FEE2E2', label: t('تسجيل الخروج'), onPress: handleLogout, danger: true, last: true })}
            </View>
          </>
        )}

        {page === 'manage' && onOpenManager && (
          <>
            <Text style={[styles.pageSectionTitle, dark && dl.pageSectionTitle]}>{t('فريق العمل')}</Text>
            <View style={[styles.pageCard, dark && dl.pageCard]}>
              {renderNavRow({ icon: 'pulse', color: '#0F766E', bg: '#CCFBF1', label: t('مراقبة الفريق'), sub: t('أداء مباشر + توزيع'), onPress: () => onOpenManager('team') })}
              {renderNavRow({ icon: 'hourglass', color: '#B91C1C', bg: '#FEE2E2', label: t('صالة الانتظار'), sub: t('كل المستني + توزيع تلقائي'), onPress: () => onOpenManager('waiting') })}
              {renderNavRow({ icon: 'people', color: '#1D4ED8', bg: '#DBEAFE', label: t('الموظفون'), sub: t('إضافة وتعديل وحذف'), onPress: () => onOpenManager('agents') })}
              {renderNavRow({ icon: 'notifications', color: '#B45309', bg: '#FEF3C7', label: t('إشعارات المدير'), sub: t('تنبيهات استباقية'), onPress: () => onOpenManager('alerts') })}
              {renderNavRow({ icon: 'bar-chart', color: '#6D28D9', bg: '#EDE9FE', label: t('تقرير اليوم'), sub: t('ملخص الأداء اليومي'), onPress: () => onOpenManager('report') })}
              {renderNavRow({ icon: 'star', color: '#B45309', bg: '#FEF3C7', label: t('تقييمات الموظفين'), sub: t('ترتيب حسب النجوم'), onPress: () => onOpenManager('ratings'), last: true })}
            </View>

            <Text style={[styles.pageSectionTitle, dark && dl.pageSectionTitle]}>{t('النظام')}</Text>
            <View style={[styles.pageCard, dark && dl.pageCard]}>
              {renderNavRow({ icon: 'phone-portrait', color: '#047857', bg: '#D1FAE5', label: t('أجهزة الواتساب'), sub: t('حالة وإعادة اتصال'), onPress: () => onOpenManager('devices') })}
              {renderNavRow({ icon: 'qr-code', color: '#0E7490', bg: '#CFFAFE', label: t('ربط رقم جديد'), sub: t('QR أو كود تليفون'), onPress: () => onOpenManager('link') })}
              {renderNavRow({ icon: 'chatbubble-ellipses', color: '#0369A1', bg: '#E0F2FE', label: t('الرد التلقائي'), sub: t('البوت والقواعد'), onPress: () => onOpenManager('autoreply') })}
              {renderNavRow({ icon: 'book', color: '#9F1239', bg: '#FFE4E6', label: t('جهات الاتصال'), sub: t('دليل العملاء'), onPress: () => onOpenManager('contacts') })}
              {renderNavRow({ icon: 'earth', color: '#374151', bg: '#E5E7EB', label: t('خريطة العملاء'), sub: t('توزيع جغرافي'), onPress: () => onOpenManager('origins') })}
              {renderNavRow({ icon: 'key', color: '#4F46E5', bg: '#E0E7FF', label: t('مفاتيح API'), sub: t('تكامل خارجي'), onPress: () => onOpenManager('apikeys') })}
              {renderNavRow({ icon: 'diamond', color: '#9333EA', bg: '#F3E8FF', label: t('الباقات والاشتراك'), sub: t('الخطة والإضافات'), onPress: () => onOpenManager('plans'), last: true })}
            </View>

            {isAdmin ? (
              <>
                <Text style={[styles.pageSectionTitle, dark && dl.pageSectionTitle]}>{t('المنصة')}</Text>
                <View style={[styles.pageCard, dark && dl.pageCard]}>
                  {renderNavRow({ icon: 'grid', color: '#7C2D12', bg: '#FFEDD5', label: t('كونسول المنصة'), sub: t('العملاء والأجهزة'), onPress: () => onOpenManager('admin') })}
                  {renderNavRow({ icon: 'document-text', color: '#4C1D95', bg: '#EDE9FE', label: t('سجل التدقيق'), sub: t('مين عمل إيه'), onPress: () => onOpenManager('audit') })}
                  {renderNavRow({ icon: 'shield-checkmark', color: '#831843', bg: '#FCE7F3', label: t('سجل الدخول'), sub: t('أمان الحسابات'), onPress: () => onOpenManager('logins'), last: true })}
                </View>
              </>
            ) : null}
          </>
        )}
      </ScrollView>

      <SupportModal visible={supportVisible} onClose={() => setSupportVisible(false)} />
      <LanguagePickerModal visible={langPickerVisible} onClose={() => { setLangPickerVisible(false); setPrefsTick((n) => n + 1); }} />
      <ThemePickerModal visible={themePickerVisible} onClose={() => { setThemePickerVisible(false); setPrefsTick((n) => n + 1); }} />
    </View>
  );
};

const baseStyles = StyleSheet.create({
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
  pageSectionTitle: { fontSize: 12.5, fontWeight: '800', color: '#54656F', textAlign: 'right', marginHorizontal: 16, marginTop: 6, marginBottom: 8 },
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


// «الوضع الداكن» — نفس ChatDark: الكنفس bg والكروت surface والفواصل hairline
// والنصوص من عيلة الهيدر. الهيدر نفسه يفضل براندد زي باقي الشاشات.
const baseDl = StyleSheet.create({
  content: { backgroundColor: ChatDark.bg },
  userCard: { backgroundColor: ChatDark.surface, borderBottomColor: ChatDark.hairline },
  onlineDot: { borderColor: ChatDark.surface },
  userName: { color: ChatDark.text },
  badge: { backgroundColor: 'rgba(0,168,132,0.16)' },
  badgeText: { color: '#00A884' },
  navCard: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  navRow: { borderBottomColor: ChatDark.hairline },
  navLabel: { color: ChatDark.text },
  navSub: { color: ChatDark.meta },
  version: { color: ChatDark.meta },
  pageSectionTitle: { color: ChatDark.textSub },
  pageCard: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  infoRow: { borderBottomColor: ChatDark.hairline },
  infoLabel: { color: ChatDark.textSub },
  infoValue: { color: ChatDark.text },
  prefRow: { borderBottomColor: ChatDark.hairline },
  prefLabel: { color: ChatDark.text },
  prefHint: { color: ChatDark.meta },
});
