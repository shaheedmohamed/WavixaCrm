import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  FlatList,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  AutoReplyLog,
  AutoReplySettings,
  getAutoReplyLogs,
  getAutoReplySettings,
  saveAutoReplySettings,
  testAutoReplyAI,
} from '../../services/managerService';
import { LoadingCenter, ManagerHeader, Pill, formatDayTime } from './managerUi';
import { Colors } from '../../constants/theme';

interface AutoReplyScreenProps {
  onBack: () => void;
}

const TRIGGERS = [
  { key: 'first_message', label: 'أول رسالة بس' },
  { key: 'every_message', label: 'كل رسالة' },
  { key: 'outside_hours', label: 'بره مواعيد العمل' },
];

export const AutoReplyScreen: React.FC<AutoReplyScreenProps> = ({ onBack }) => {
  const [tab, setTab] = useState<'settings' | 'logs' | 'test'>('settings');
  const [settings, setSettings] = useState<AutoReplySettings | null>(null);
  const [form, setForm] = useState<Record<string, unknown>>({});
  const [logs, setLogs] = useState<AutoReplyLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testMsg, setTestMsg] = useState('');
  const [testReply, setTestReply] = useState('');
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const s = await getAutoReplySettings();
      setSettings(s);
      const ar = s.auto_reply ?? {};
      setForm({
        is_enabled: ar.is_enabled ?? false,
        mode: ar.mode ?? 'static',
        trigger_modes: ar.trigger_modes ?? ['first_message'],
        reply_message: ar.reply_message ?? '',
        ai_prompt: ar.ai_prompt ?? '',
        session_id: ar.session_id ?? s.sessions?.[0]?.id ?? null,
        work_hours: ar.work_hours ?? null,
      });
      const l = await getAutoReplyLogs(1);
      setLogs(l.logs);
    } catch {
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    Promise.resolve().then(load);
  }, [load]);

  const save = useCallback(async (patch?: Record<string, unknown>) => {
    const payload = { ...form, ...(patch ?? {}) };
    setSaving(true);
    try {
      await saveAutoReplySettings(payload);
      setForm(payload);
      if (patch?.is_enabled != null) {
        setSettings((s) => s ? { ...s, auto_reply: { ...s.auto_reply, is_enabled: !!patch.is_enabled } } : s);
      }
    } catch {
      Alert.alert('خطأ', 'الحفظ فشل');
    } finally {
      setSaving(false);
    }
  }, [form]);

  const runTest = useCallback(async () => {
    const sid = (form.session_id as number) ?? settings?.sessions?.[0]?.id;
    if (!testMsg.trim() || !sid) return;
    setTesting(true);
    setTestReply('');
    try {
      const r = await testAutoReplyAI(testMsg.trim(), sid);
      setTestReply(r.reply || r.message || 'مفيش رد رجع');
    } catch {
      setTestReply('التجربة فشلت — اتأكد إن الـ AI مفعّل والجهاز متصل');
    } finally {
      setTesting(false);
    }
  }, [testMsg, form.session_id, settings]);

  const toggleTrigger = useCallback((key: string) => {
    setForm((f) => {
      const cur = (f.trigger_modes as string[]) ?? [];
      return { ...f, trigger_modes: cur.includes(key) ? cur.filter((t) => t !== key) : [...cur, key] };
    });
  }, []);

  if (loading) {
    return (
      <View style={styles.safeArea}>
        <ManagerHeader title="الرد التلقائي" onBack={onBack} icon="chatbubble-ellipses" iconColor="#7DD3FC" />
        <LoadingCenter label="جاري تحميل الإعدادات..." />
      </View>
    );
  }

  return (
    <View style={styles.safeArea}>
      <ManagerHeader
        title="الرد التلقائي"
        sub={settings?.auto_reply?.is_enabled ? 'البوت شغال' : 'البوت واقف'}
        onBack={onBack}
        icon="chatbubble-ellipses"
        iconColor="#7DD3FC"
      />

      <View style={styles.pillsRow}>
        <Pill label="الإعدادات" active={tab === 'settings'} onPress={() => setTab('settings')} />
        <Pill label="السجل" active={tab === 'logs'} onPress={() => setTab('logs')} />
        <Pill label="جرّب الـ AI" active={tab === 'test'} onPress={() => setTab('test')} />
      </View>

      {tab === 'settings' ? (
        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <View style={styles.rowCard}>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>تشغيل الرد التلقائي</Text>
              <Text style={styles.cardSub}>البوت يرد على الرسايل الواردة حسب القواعد تحت</Text>
            </View>
            <Switch
              value={!!form.is_enabled}
              onValueChange={(v) => save({ is_enabled: v })}
              trackColor={{ true: Colors.primary }}
              disabled={saving}
            />
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>وضع الرد</Text>
            <View style={styles.chipsWrap}>
              <Pill label="رسالة ثابتة" active={form.mode === 'static'} onPress={() => setForm((f) => ({ ...f, mode: 'static' }))} />
              <Pill label="رد AI" active={form.mode === 'ai'} onPress={() => setForm((f) => ({ ...f, mode: 'ai' }))} />
            </View>

            {form.mode === 'ai' ? (
              <>
                <Text style={styles.fieldLabel}>تعليمات الـ AI (البرومبت)</Text>
                <TextInput
                  style={[styles.input, styles.multiline]}
                  value={(form.ai_prompt as string) ?? ''}
                  onChangeText={(t) => setForm((f) => ({ ...f, ai_prompt: t }))}
                  placeholder="مثال: رد باختصار باللهجة المصرية، ولو السؤال عن السعر قول تفاصيل الأسعار على الموقع"
                  multiline
                  textAlign="right"
                />
              </>
            ) : (
              <>
                <Text style={styles.fieldLabel}>نص الرد</Text>
                <TextInput
                  style={[styles.input, styles.multiline]}
                  value={(form.reply_message as string) ?? ''}
                  onChangeText={(t) => setForm((f) => ({ ...f, reply_message: t }))}
                  placeholder="أهلًا بيك! هنرد عليك في أقرب وقت"
                  multiline
                  textAlign="right"
                />
              </>
            )}

            <Text style={styles.fieldLabel}>إمتى يرد</Text>
            <View style={styles.chipsWrap}>
              {TRIGGERS.map((t) => {
                const on = ((form.trigger_modes as string[]) ?? []).includes(t.key);
                return <Pill key={t.key} label={t.label} active={on} onPress={() => toggleTrigger(t.key)} />;
              })}
            </View>

            <Text style={styles.fieldLabel}>الجهاز</Text>
            <View style={styles.chipsWrap}>
              {(settings?.sessions ?? []).map((s) => (
                <Pill
                  key={s.id}
                  label={s.device_name || (s.phone_number ? `+${s.phone_number}` : `جهاز ${s.id}`)}
                  active={form.session_id === s.id}
                  onPress={() => setForm((f) => ({ ...f, session_id: s.id }))}
                />
              ))}
            </View>

            <TouchableOpacity style={styles.saveBtn} disabled={saving} onPress={() => save()}>
              <Text style={styles.saveBtnText}>{saving ? 'جاري الحفظ...' : 'حفظ الإعدادات'}</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      ) : tab === 'logs' ? (
        <FlatList
          data={logs}
          keyExtractor={(l) => String(l.id)}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={<View style={styles.emptyBox}><Text style={styles.emptyText}>مفيش ردود تلقائية سجلت لسه</Text></View>}
          renderItem={({ item }) => (
            <View style={styles.logCard}>
              <View style={styles.logHead}>
                <Text style={styles.logFrom} numberOfLines={1}>{item.from || 'عميل'}</Text>
                <Text style={styles.logTime}>{formatDayTime(item.created_at)}</Text>
              </View>
              <Text style={styles.logIn} numberOfLines={2}>← {item.incoming}</Text>
              <Text style={styles.logOut} numberOfLines={3}>→ {item.reply}</Text>
            </View>
          )}
        />
      ) : (
        <ScrollView contentContainerStyle={styles.body}>
          <View style={styles.card}>
            <Text style={styles.cardTitle}>جرّب رد الـ AI</Text>
            <Text style={styles.cardSub}>ابعت رسالة تجريبية والبوت يرد عليها من غير ما يوصل للعميل أي حاجة</Text>
            <TextInput
              style={[styles.input, styles.multiline, { marginTop: 10 }]}
              value={testMsg}
              onChangeText={setTestMsg}
              placeholder="اكتب سؤال عميل تخيلي..."
              multiline
              textAlign="right"
            />
            <TouchableOpacity style={styles.saveBtn} disabled={testing} onPress={runTest}>
              <Text style={styles.saveBtnText}>{testing ? 'بيجرّب...' : 'جرّب'}</Text>
            </TouchableOpacity>
            {testReply ? (
              <View style={styles.replyBox}>
                <Text style={styles.replyLabel}>رد البوت:</Text>
                <Text style={styles.replyText}>{testReply}</Text>
              </View>
            ) : null}
          </View>
        </ScrollView>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  pillsRow: { flexDirection: 'row-reverse', gap: 8, paddingHorizontal: 14, paddingVertical: 10 },
  body: { paddingHorizontal: 14, paddingBottom: 30, gap: 12 },
  listContent: { paddingHorizontal: 12, paddingBottom: 24, gap: 8 },
  rowCard: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    gap: 12,
  },
  card: { backgroundColor: '#FFFFFF', borderRadius: 14, padding: 14, gap: 8 },
  cardTitle: { fontSize: 14.5, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  cardSub: { fontSize: 11.5, color: '#8696A0', textAlign: 'right', marginTop: 2 },
  fieldLabel: { fontSize: 12, fontWeight: '700', color: '#54656F', textAlign: 'right', marginTop: 8 },
  chipsWrap: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  input: {
    backgroundColor: '#F4F6F7',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    color: '#111B21',
  },
  multiline: { minHeight: 76, textAlignVertical: 'top' },
  saveBtn: {
    backgroundColor: Colors.primary,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 12,
  },
  saveBtnText: { color: '#FFFFFF', fontSize: 14.5, fontWeight: '800' },
  logCard: { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 12, gap: 4 },
  logHead: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center' },
  logFrom: { fontSize: 13, fontWeight: '800', color: '#111B21' },
  logTime: { fontSize: 10.5, color: '#8696A0' },
  logIn: { fontSize: 12.5, color: '#54656F', textAlign: 'right' },
  logOut: { fontSize: 12.5, color: Colors.primaryDark, textAlign: 'right', fontWeight: '600' },
  emptyBox: { alignItems: 'center', paddingTop: 60 },
  emptyText: { fontSize: 13, color: '#8696A0' },
  replyBox: {
    marginTop: 12,
    backgroundColor: Colors.primaryLight,
    borderRadius: 10,
    padding: 12,
    gap: 4,
  },
  replyLabel: { fontSize: 11, fontWeight: '700', color: Colors.primaryDark, textAlign: 'right' },
  replyText: { fontSize: 13.5, color: '#111B21', textAlign: 'right', lineHeight: 20 },
});
