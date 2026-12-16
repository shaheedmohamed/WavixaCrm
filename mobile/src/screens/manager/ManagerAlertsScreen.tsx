import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import {
  Alert,
  FlatList,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  AlertPrefs,
  ManagerAlert,
  getAlertPrefs,
  listAlerts,
  markAlertsRead,
  updateAlertPrefs,
} from '../../services/managerService';
import { EmptyState, IconName, LoadingCenter, ManagerHeader, Pill, formatDayTime } from './managerUi';
import { Colors, ChatDark} from '../../constants/theme';
import { Conversation } from '../../types/crm';

interface ManagerAlertsScreenProps {
  onBack: () => void;
  onOpenConversation?: (conversation: Conversation) => void;
}

const TYPE_META: Record<string, { icon: IconName; color: string; label: string }> = {
  wait_timeout: { icon: 'time', color: '#D97706', label: 'محادثة مستنية' },
  device_down: { icon: 'phone-portrait', color: '#DC2626', label: 'جهاز قطع' },
  agent_cap: { icon: 'people', color: '#7C3AED', label: 'موظف ممتلئ' },
  keyword: { icon: 'flag', color: '#BE123C', label: 'كلمة مفتاحية' },
  daily_report: { icon: 'bar-chart', color: '#0369A1', label: 'تقرير اليوم' },
};

const WAIT_OPTIONS = [5, 10, 15, 30, 60];

export const ManagerAlertsScreen: React.FC<ManagerAlertsScreenProps> = ({ onBack, onOpenConversation }) => {
  const [tab, setTab] = useState<'inbox' | 'settings'>('inbox');
  const dark = useDarkMode();
  const [alerts, setAlerts] = useState<ManagerAlert[]>([]);
  const [unread, setUnread] = useState(0);
  const [prefs, setPrefs] = useState<AlertPrefs | null>(null);
  const [keywordInput, setKeywordInput] = useState('');
  const [reportTime, setReportTime] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    if (mode === 'refresh') setRefreshing(true);
    else setLoading(true);
    try {
      const [a, p] = await Promise.all([listAlerts(1), getAlertPrefs()]);
      setAlerts(a.alerts);
      setUnread(a.unread);
      setPrefs(p);
      setReportTime(p.daily_report_at ?? '');
      markAlertsRead().then(() => setUnread(0)).catch(() => {});
    } catch {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    Promise.resolve().then(() => load('initial'));
  }, [load]);

  const savePref = useCallback(async (patch: Partial<AlertPrefs>) => {
    if (!prefs) return;
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try {
      await updateAlertPrefs(patch);
    } catch {
      setPrefs(prefs);
      Alert.alert('خطأ', 'حفظ الإعداد فشل');
    }
  }, [prefs]);

  const addKeyword = useCallback(() => {
    const k = keywordInput.trim();
    if (!k || !prefs) return;
    const keywords = [...(prefs.keywords ?? []), k].slice(0, 20);
    setKeywordInput('');
    savePref({ keywords });
  }, [keywordInput, prefs, savePref]);

  const removeKeyword = useCallback((k: string) => {
    if (!prefs) return;
    savePref({ keywords: (prefs.keywords ?? []).filter((x) => x !== k) });
  }, [prefs, savePref]);

  const saveReportTime = useCallback(() => {
    const t = reportTime.trim();
    savePref({ daily_report_at: /^\d{2}:\d{2}$/.test(t) ? t : null });
  }, [reportTime, savePref]);

  const renderAlert = useCallback(({ item }: { item: ManagerAlert }) => {
    const meta = TYPE_META[item.type] ?? { icon: 'notifications' as IconName, color: '#54656F', label: item.type };
    const read = !!item.read_at;
    return (
      <TouchableOpacity
        style={[styles.card, dark && dl.card, !read && styles.cardUnread]}
        activeOpacity={item.conversation_id && onOpenConversation ? 0.65 : 1}
        onPress={() => item.conversation_id && onOpenConversation?.({ id: item.conversation_id } as Conversation)}
      >
        <View style={[styles.iconWrap, { backgroundColor: meta.color + '1A' }]}>
          <Ionicons name={meta.icon} size={20} color={meta.color} />
        </View>
        <View style={styles.cardBody}>
          <View style={styles.cardHead}>
            <Text style={[styles.cardTitle, dark && dl.cardTitle]} numberOfLines={1}>{item.title}</Text>
            <Text style={[styles.cardTime, dark && dl.cardTime]}>{formatDayTime(item.created_at)}</Text>
          </View>
          <Text style={[styles.cardSub, dark && dl.cardSub]} numberOfLines={2}>{item.body}</Text>
          <Text style={[styles.cardTag, dark && dl.cardTag]}>{meta.label}{item.conversation_id && onOpenConversation ? ' • اضغط للفتح' : ''}</Text>
        </View>
        {!read ? <View style={styles.unreadDot} /> : null}
      </TouchableOpacity>
    );
  }, [onOpenConversation, dark]);

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <ManagerHeader
        title="إشعارات المدير"
        sub={unread > 0 ? `${unread} تنبيه جديد` : 'المنبه الاستباقي للفريق'}
        onBack={onBack}
        icon="notifications"
        iconColor="#FCD34D"
      />

      <View style={styles.pillsRow}>
        <Pill label={`التنبيهات${unread ? ` (${unread})` : ''}`} active={tab === 'inbox'} onPress={() => setTab('inbox')} />
        <Pill label="الإعدادات" active={tab === 'settings'} onPress={() => setTab('settings')} />
      </View>

      {loading ? (
        <LoadingCenter label="جاري تحميل التنبيهات..." />
      ) : tab === 'inbox' ? (
        alerts.length === 0 ? (
          <EmptyState icon="checkmark-done" title="كل حاجة تحت السيطرة" sub="مفيش تنبيهات — الفريق شغال والعملاء مردود عليهم" />
        ) : (
          <FlatList
            data={alerts}
            keyExtractor={(a) => String(a.id)}
            renderItem={renderAlert}
            contentContainerStyle={styles.listContent}
            ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} colors={[Colors.primary]} tintColor={Colors.primary} />}
          />
        )
      ) : prefs ? (
        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <View style={[styles.rowCard, dark && dl.rowCard]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, dark && dl.cardTitle]}>تشغيل التنبيهات</Text>
              <Text style={[styles.cardSub, dark && dl.cardSub]}>قفلها يوقف كل القواعد تحت</Text>
            </View>
            <Switch value={prefs.enabled} onValueChange={(v) => savePref({ enabled: v })} trackColor={{ true: Colors.primary }} />
          </View>

          <View style={[styles.card, dark && dl.card]}>
            <View style={styles.switchRow}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, dark && dl.cardTitle]}>محادثة مستنية رد</Text>
                <Text style={[styles.cardSub, dark && dl.cardSub]}>تنبيه لو عميل استنى أكتر من المدة من غير رد</Text>
              </View>
              <Switch value={prefs.alert_wait} onValueChange={(v) => savePref({ alert_wait: v })} trackColor={{ true: Colors.primary }} />
            </View>
            {prefs.alert_wait ? (
              <View style={styles.chipsWrap}>
                {WAIT_OPTIONS.map((m) => (
                  <Pill key={m} label={`${m} دقيقة`} active={prefs.wait_minutes === m} onPress={() => savePref({ wait_minutes: m })} />
                ))}
              </View>
            ) : null}
          </View>

          <View style={[styles.rowCard, dark && dl.rowCard]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, dark && dl.cardTitle]}>جهاز قطع</Text>
              <Text style={[styles.cardSub, dark && dl.cardSub]}>تنبيه لما جهاز واتساب يفقد الاتصال</Text>
            </View>
            <Switch value={prefs.alert_device_down} onValueChange={(v) => savePref({ alert_device_down: v })} trackColor={{ true: Colors.primary }} />
          </View>

          <View style={[styles.rowCard, dark && dl.rowCard]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, dark && dl.cardTitle]}>موظف وصل للحد الأقصى</Text>
              <Text style={[styles.cardSub, dark && dl.cardSub]}>تنبيه لما موظف يملى عدد محادثاته</Text>
            </View>
            <Switch value={prefs.alert_agent_cap} onValueChange={(v) => savePref({ alert_agent_cap: v })} trackColor={{ true: Colors.primary }} />
          </View>

          <View style={[styles.card, dark && dl.card]}>
            <Text style={[styles.cardTitle, dark && dl.cardTitle]}>كلمات مفتاحية</Text>
            <Text style={[styles.cardSub, dark && dl.cardSub]}>تنبيه لما رسالة واردة تحتوي كلمة خطيرة (شكوى، مش راضي…)</Text>
            <View style={styles.chipsWrap}>
              {(prefs.keywords ?? []).map((k) => (
                <TouchableOpacity key={k} style={[styles.kwChip, dark && dl.kwChip]} onPress={() => removeKeyword(k)}>
                  <Text style={styles.kwChipText}>{k}</Text>
                  <Ionicons name="close" size={13} color="#BE123C" />
                </TouchableOpacity>
              ))}
            </View>
            <View style={styles.kwInputRow}>
              <TextInput
                style={[styles.kwInput, dark && dl.kwInput]}
                value={keywordInput}
                onChangeText={setKeywordInput}
                placeholder="اكتب كلمة واضغط إضافة"
                textAlign="right"
                onSubmitEditing={addKeyword}
              />
              <TouchableOpacity style={styles.kwAddBtn} onPress={addKeyword}>
                <Text style={styles.kwAddText}>إضافة</Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={[styles.card, dark && dl.card]}>
            <Text style={[styles.cardTitle, dark && dl.cardTitle]}>تقرير نهاية اليوم</Text>
            <Text style={[styles.cardSub, dark && dl.cardSub]}>ملخص يومي يوصلك push — اكتب الوقت HH:MM أو اتركه فاضي لإيقافه</Text>
            <View style={styles.kwInputRow}>
              <TextInput
                style={[styles.kwInput, dark && dl.kwInput]}
                value={reportTime}
                onChangeText={setReportTime}
                placeholder="21:00"
                keyboardType="numbers-and-punctuation"
                textAlign="right"
              />
              <TouchableOpacity style={styles.kwAddBtn} onPress={saveReportTime}>
                <Text style={styles.kwAddText}>حفظ</Text>
              </TouchableOpacity>
            </View>
          </View>
        </ScrollView>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  pillsRow: { flexDirection: 'row-reverse', gap: 8, paddingHorizontal: 14, paddingVertical: 10 },
  listContent: { paddingHorizontal: 12, paddingBottom: 24 },
  body: { paddingHorizontal: 14, paddingBottom: 30, gap: 12 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 12,
    gap: 8,
    borderWidth: 1,
    borderColor: '#E6EAEE',
  },
  rowCard: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    gap: 12,
    borderWidth: 1,
    borderColor: '#E6EAEE',
  },
  switchRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 12 },
  cardUnread: { borderWidth: 1.5, borderColor: Colors.primary },
  iconWrap: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBody: { flex: 1, gap: 3 },
  cardHead: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  cardTitle: { fontSize: 14, fontWeight: '800', color: '#111B21', textAlign: 'right', flex: 1 },
  cardTime: { fontSize: 10.5, color: '#8696A0' },
  cardSub: { fontSize: 12, color: '#54656F', textAlign: 'right', lineHeight: 18 },
  cardTag: { fontSize: 10.5, color: '#8696A0', textAlign: 'right' },
  unreadDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: Colors.primary,
    alignSelf: 'center',
  },
  chipsWrap: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  kwChip: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#FFE4E6',
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  kwChipText: { fontSize: 12, fontWeight: '700', color: '#BE123C' },
  kwInputRow: { flexDirection: 'row-reverse', gap: 8, marginTop: 8 },
  kwInput: {
    flex: 1,
    backgroundColor: '#F4F6F7',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    color: '#111B21',
  },
  kwAddBtn: {
    backgroundColor: Colors.primary,
    borderRadius: 10,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  kwAddText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const dl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  card: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  rowCard: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  cardTitle: { color: ChatDark.text },
  cardTime: { color: ChatDark.meta },
  cardSub: { color: ChatDark.textSub },
  cardTag: { color: ChatDark.meta },
  kwChip: { backgroundColor: 'rgba(239,68,68,0.16)' },
  kwInput: { backgroundColor: ChatDark.surfaceAlt, color: ChatDark.text },
});
