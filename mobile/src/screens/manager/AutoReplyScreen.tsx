import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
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
import { Colors, ChatDark} from '../../constants/theme';
import { isRTL, t, tf, useDirStyles } from '../../services/i18n';

interface AutoReplyScreenProps {
  onBack: () => void;
}

const triggerOptions = () => 
  [{ key: 'all', label: t('كل الرسائل') },
  { key: 'new_customer', label: t('عملاء جدد بس') },
  { key: 'outside_hours', label: t('بره مواعيد العمل') },
  { key: 'delayed', label: t('لو مفيش رد بشري') },
];

const aiModels = () => 
  [{ key: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  { key: 'google/gemma-4-31b-it:free', label: t('Gemma 4 31B (مجاني)') },
  { key: 'google/gemma-4-26b-a4b-it:free', label: t('Gemma 4 26B (مجاني)') },
  { key: 'nvidia/nemotron-3-super-120b-a12b:free', label: t('Nemotron 3 Super (مجاني)') },
  { key: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', label: t('Nemotron 3 Nano (مجاني)') },
];

const aiTones = () => 
  [{ key: 'friendly', label: t('ودود') },
  { key: 'professional', label: t('احترافي') },
  { key: 'brief', label: t('مختصر') },
  { key: 'formal', label: t('رسمي') },
];

const aiLangs = () => 
  [{ key: 'auto', label: t('تلقائي') },
  { key: 'arabic', label: t('عربي فصحى') },
  { key: 'egyptian', label: t('عامية مصرية') },
  { key: 'english', label: 'English' },
];

const CTX_LIMITS = [5, 10, 15, 20];
const DELAY_SECONDS = [0, 5, 10, 30];

type F = Record<string, unknown>;
const str = (v: unknown) => (v == null ? '' : String(v));
const num = (v: unknown) => (v == null || v === '' ? 0 : Number(v));

export const AutoReplyScreen: React.FC<AutoReplyScreenProps> = ({ onBack }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const [tab, setTab] = useState<'settings' | 'logs' | 'test'>('settings');
  const dark = useDarkMode();
  const [settings, setSettings] = useState<AutoReplySettings | null>(null);
  const [form, setForm] = useState<F>({});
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
      const ar = (s.auto_reply ?? {}) as F;
      setForm({
        is_enabled: !!ar.is_enabled,
        session_id: ar.session_id ?? s.sessions?.[0]?.id ?? null,
        mode: ar.mode ?? 'static',
        trigger_modes: (ar.trigger_modes ?? ar.trigger_mode ?? ['all']) as string[],
        work_hours_from: str(ar.work_hours_from),
        work_hours_to: str(ar.work_hours_to),
        response_delay_minutes: num(ar.response_delay_minutes) || 5,
        reply_message: str(ar.reply_message),
        reply_once: !!ar.reply_once,
        delay_seconds: num(ar.delay_seconds),
        ai_system_prompt: str(ar.ai_system_prompt ?? ar.ai_prompt),
        ai_business_info: str(ar.ai_business_info),
        ai_tone: str(ar.ai_tone) || 'friendly',
        ai_language: str(ar.ai_language) || 'auto',
        ai_context_limit: num(ar.ai_context_limit) || 10,
        ai_fallback_enabled: !!ar.ai_fallback_enabled,
        ai_fallback_message: str(ar.ai_fallback_message),
        ai_max_daily_replies: num(ar.ai_max_daily_replies),
        ai_business_hours_enabled: !!ar.ai_business_hours_enabled,
        ai_business_hours_from: str(ar.ai_business_hours_from) || '09:00',
        ai_business_hours_to: str(ar.ai_business_hours_to) || '21:00',
        ai_model: str(ar.ai_model) || 'google/gemini-2.5-flash',
        ai_handoff_minutes: num(ar.ai_handoff_minutes),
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

  const patchForm = (patch: F) => setForm((f) => ({ ...f, ...patch }));

  const save = useCallback(async (patch?: F) => {
    const payload = { ...form, ...(patch ?? {}) };
    setSaving(true);
    try {
      await saveAutoReplySettings(payload);
      setForm(payload);
      if (patch?.is_enabled != null) {
        setSettings((s) => s ? { ...s, auto_reply: { ...s.auto_reply, is_enabled: !!patch.is_enabled } } : s);
      }
      if (!patch) Alert.alert(t('تم'), t('الإعدادات اتحفظت'));
    } catch (e) {
      Alert.alert(t('خطأ'), e instanceof Error ? e.message : t('الحفظ فشل'));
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
      setTestReply(r.reply || r.message || t('مفيش رد رجع'));
    } catch {
      setTestReply(t('التجربة فشلت — اتأكد إن الـ AI مفعّل والجهاز متصل'));
    } finally {
      setTesting(false);
    }
  }, [testMsg, form.session_id, settings]);

  const toggleTrigger = useCallback((key: string) => {
    setForm((f) => {
      const cur = (f.trigger_modes as string[]) ?? [];
      // "all" covers every case — selecting it clears the rest (same as web)
      if (key === 'all') return { ...f, trigger_modes: ['all'] };
      const next = cur.filter((t) => t !== 'all');
      return { ...f, trigger_modes: next.includes(key) ? next.filter((t) => t !== key) : [...next, key] };
    });
  }, []);

  const triggers = (form.trigger_modes as string[]) ?? [];
  const isAI = form.mode === 'ai';

  const renderSwitchRow = (title: string, sub: string, value: boolean, onChange: (v: boolean) => void, last = false) => (
    <View style={[styles.switchRow, dark && dl.switchRow, last && { borderBottomWidth: 0 }]}>
      <Switch value={value} onValueChange={onChange} trackColor={{ false: '#D1D5DB', true: Colors.primary }} thumbColor="#FFF" />
      <View style={styles.switchBody}>
        <Text style={[styles.cardTitle, dark && dl.cardTitle]}>{title}</Text>
        <Text style={[styles.cardSub, dark && dl.cardSub]}>{sub}</Text>
      </View>
    </View>
  );

  const renderField = (label: string, node: React.ReactNode) => (
    <View style={{ marginTop: 12 }}>
      <Text style={[styles.fieldLabel, dark && dl.fieldLabel]}>{label}</Text>
      {node}
    </View>
  );

  const renderTimeInput = (value: string, onChange: (t: string) => void, placeholder = '09:00') => (
    <TextInput
      style={[styles.timeInput, dark && dl.timeInput]}
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor="#9AA5AB"
      keyboardType="numbers-and-punctuation"
      textAlign="center"
      maxLength={5}
    />
  );

  const renderNumInput = (value: number, onChange: (t: string) => void, placeholder = '0') => (
    <TextInput
      style={[styles.timeInput, dark && dl.timeInput]}
      value={String(value ?? '')}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor="#9AA5AB"
      keyboardType="number-pad"
      textAlign="center"
    />
  );

  if (loading) {
    return (
      <View style={[styles.safeArea, dark && dl.safeArea]}>
        <ManagerHeader title={t('الرد التلقائي')} onBack={onBack} icon="chatbubble-ellipses" iconColor="#7DD3FC" />
        <LoadingCenter label={t('جاري تحميل الإعدادات...')} />
      </View>
    );
  }

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <ManagerHeader
        title={t('الرد التلقائي')}
        sub={settings?.auto_reply?.is_enabled ? t('البوت شغال') : t('البوت واقف')}
        onBack={onBack}
        icon="chatbubble-ellipses"
        iconColor="#7DD3FC"
      />

      <View style={styles.pillsRow}>
        <Pill label={t('الإعدادات')} active={tab === 'settings'} onPress={() => setTab('settings')} />
        <Pill label={t('السجل')} active={tab === 'logs'} onPress={() => setTab('logs')} />
        <Pill label={t('جرّب الـ AI')} active={tab === 'test'} onPress={() => setTab('test')} />
      </View>

      {tab === 'settings' ? (
        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          {/* Master switch */}
          <View style={[styles.card, dark && dl.card]}>
            {renderSwitchRow(
              t('تشغيل الرد التلقائي'),
              t('البوت يرد على الرسايل الواردة حسب القواعد تحت'),
              !!form.is_enabled,
              (v) => save({ is_enabled: v }),
              true,
            )}
          </View>

          {/* Device */}
          <View style={[styles.card, dark && dl.card]}>
            <Text style={[styles.cardTitle, dark && dl.cardTitle]}>{t('الجهاز')}</Text>
            <View style={styles.chipsWrap}>
              {(settings?.sessions ?? []).map((s) => (
                <Pill
                  key={s.id}
                  label={s.device_name || (s.phone_number ? `+${s.phone_number}` : tf('جهاز {}', s.id))}
                  active={form.session_id === s.id}
                  onPress={() => patchForm({ session_id: s.id })}
                />
              ))}
            </View>
          </View>

          {/* Mode */}
          <View style={[styles.card, dark && dl.card]}>
            <Text style={[styles.cardTitle, dark && dl.cardTitle]}>{t('وضع الرد')}</Text>
            <View style={styles.chipsWrap}>
              <Pill label={t('رسالة ثابتة')} active={form.mode === 'static'} onPress={() => patchForm({ mode: 'static' })} />
              <Pill label={t('رد AI ذكي')} active={isAI} onPress={() => patchForm({ mode: 'ai' })} />
            </View>
          </View>

          {isAI ? (
            <View style={[styles.card, dark && dl.card]}>
              <Text style={[styles.cardTitle, dark && dl.cardTitle]}>{t('إعدادات الـ AI')}</Text>
              {renderField(t('تعليمات الـ AI (البرومبت)'), (
                <TextInput
                  style={[styles.input, dark && dl.input, styles.multiline]}
                  value={str(form.ai_system_prompt)}
                  onChangeText={(t) => patchForm({ ai_system_prompt: t })}
                  placeholder={t('مثال: أنت موظف خدمة عملاء في صيدلية — رد باختصار ومساعدة')}
                  multiline
                  textAlign={isRTL() ? 'right' : 'left'}
                />
              ))}
              {renderField(t('معلومات عن البيزنس (أسعار، خدمات، فروع)'), (
                <TextInput
                  style={[styles.input, dark && dl.input, styles.multiline]}
                  value={str(form.ai_business_info)}
                  onChangeText={(t) => patchForm({ ai_business_info: t })}
                  placeholder={t('اكتب كل المعلومات اللي الـ AI يستخدمها في الرد')}
                  multiline
                  textAlign={isRTL() ? 'right' : 'left'}
                />
              ))}
              {renderField(t('نموذج الـ AI'), (
                <View style={styles.chipsWrap}>
                  {aiModels().map((m) => (
                    <Pill key={m.key} label={m.label} active={form.ai_model === m.key} onPress={() => patchForm({ ai_model: m.key })} />
                  ))}
                </View>
              ))}
              {renderField(t('نبرة الرد'), (
                <View style={styles.chipsWrap}>
                  {aiTones().map((t) => (
                    <Pill key={t.key} label={t.label} active={form.ai_tone === t.key} onPress={() => patchForm({ ai_tone: t.key })} />
                  ))}
                </View>
              ))}
              {renderField(t('لغة الرد'), (
                <View style={styles.chipsWrap}>
                  {aiLangs().map((l) => (
                    <Pill key={l.key} label={l.label} active={form.ai_language === l.key} onPress={() => patchForm({ ai_language: l.key })} />
                  ))}
                </View>
              ))}
              {renderField(t('ذاكرة المحادثة (عدد الرسائل)'), (
                <View style={styles.chipsWrap}>
                  {CTX_LIMITS.map((c) => (
                    <Pill key={c} label={`${c}`} active={form.ai_context_limit === c} onPress={() => patchForm({ ai_context_limit: c })} />
                  ))}
                </View>
              ))}
              <View style={styles.twoCol}>
                <View style={{ flex: 1 }}>
                  {renderField(t('حد يومي (0 = بلا)'), renderNumInput(num(form.ai_max_daily_replies), (t) => patchForm({ ai_max_daily_replies: Number(t.replace(/\D/g, '')) || 0 })))}
                </View>
                <View style={{ flex: 1 }}>
                  {renderField(t('إيقاف بعد رد بشري (دقائق)'), renderNumInput(num(form.ai_handoff_minutes), (t) => patchForm({ ai_handoff_minutes: Number(t.replace(/\D/g, '')) || 0 })))}
                </View>
              </View>
            </View>
          ) : (
            <View style={[styles.card, dark && dl.card]}>
              <Text style={[styles.cardTitle, dark && dl.cardTitle]}>{t('نص الرد التلقائي')}</Text>
              {renderField(t('الرسالة اللي بتتبعت للعميل'), (
                <TextInput
                  style={[styles.input, dark && dl.input, styles.multiline]}
                  value={str(form.reply_message)}
                  onChangeText={(t) => patchForm({ reply_message: t })}
                  placeholder={t('أهلًا بيك! هنرد عليك في أقرب وقت')}
                  multiline
                  textAlign={isRTL() ? 'right' : 'left'}
                />
              ))}
            </View>
          )}

          {/* Triggers */}
          <View style={[styles.card, dark && dl.card]}>
            <Text style={[styles.cardTitle, dark && dl.cardTitle]}>{t('إمتى يرد')}</Text>
            <Text style={[styles.cardSub, dark && dl.cardSub]}>{t('اختار حالة أو أكتر — «كل الرسائل» بتشيل الباقي')}</Text>
            <View style={styles.chipsWrap}>
              {triggerOptions().map((t) => (
                <Pill key={t.key} label={t.label} active={triggers.includes(t.key)} onPress={() => toggleTrigger(t.key)} />
              ))}
            </View>
            {triggers.includes('outside_hours') && (
              <View style={styles.inlineRow}>
                <View style={{ flex: 1 }}>
                  {renderField(t('مواعيد العمل من'), renderTimeInput(str(form.work_hours_from), (t) => patchForm({ work_hours_from: t })))}
                </View>
                <View style={{ flex: 1 }}>
                  {renderField(t('إلى'), renderTimeInput(str(form.work_hours_to), (t) => patchForm({ work_hours_to: t }), '21:00'))}
                </View>
              </View>
            )}
            {triggers.includes('delayed') && (
              renderField(t('ابعت الرد لو مفيش رد من موظف خلال (دقايق)'), renderNumInput(num(form.response_delay_minutes), (t) => patchForm({ response_delay_minutes: Number(t.replace(/\D/g, '')) || 5 })))
            )}
          </View>

          {/* Extra options */}
          <View style={[styles.card, dark && dl.card]}>
            {renderSwitchRow(
              t('رد مرة واحدة بس'),
              t('البوت يرد على العميل أول مرة وميكررش تاني'),
              !!form.reply_once,
              (v) => patchForm({ reply_once: v }),
            )}
            {renderField(t('تأخير قبل الإرسال (يبان طبيعي)'), (
              <View style={styles.chipsWrap}>
                {DELAY_SECONDS.map((d) => (
                  <Pill key={d} label={d === 0 ? t('فوري') : tf('{} ث', d)} active={form.delay_seconds === d} onPress={() => patchForm({ delay_seconds: d })} />
                ))}
              </View>
            ))}
          </View>

          {isAI && (
            <View style={[styles.card, dark && dl.card]}>
              {renderSwitchRow(
                t('مواعيد عمل الـ AI'),
                t('الـ AI يرد بس جوه المواعيد دي'),
                !!form.ai_business_hours_enabled,
                (v) => patchForm({ ai_business_hours_enabled: v }),
                !form.ai_business_hours_enabled,
              )}
              {!!form.ai_business_hours_enabled && (
                <View style={styles.inlineRow}>
                  <View style={{ flex: 1 }}>
                    {renderField(t('من'), renderTimeInput(str(form.ai_business_hours_from), (t) => patchForm({ ai_business_hours_from: t })))}
                  </View>
                  <View style={{ flex: 1 }}>
                    {renderField(t('إلى'), renderTimeInput(str(form.ai_business_hours_to), (t) => patchForm({ ai_business_hours_to: t }), '21:00'))}
                  </View>
                </View>
              )}
              {renderSwitchRow(
                t('رد احتياطي عند فشل الـ AI'),
                t('لو الـ AI مردش يتبعت رسالة ثابتة بدله'),
                !!form.ai_fallback_enabled,
                (v) => patchForm({ ai_fallback_enabled: v }),
                !form.ai_fallback_enabled,
              )}
              {!!form.ai_fallback_enabled && (
                renderField(t('نص الرد الاحتياطي'), (
                  <TextInput
                    style={[styles.input, dark && dl.input, { minHeight: 60, textAlignVertical: 'top' }]}
                    value={str(form.ai_fallback_message)}
                    onChangeText={(t) => patchForm({ ai_fallback_message: t })}
                    placeholder={t('عذرًا فيه ضغط دلوقتي — موظف هيرد عليك حالًا')}
                    multiline
                    textAlign={isRTL() ? 'right' : 'left'}
                  />
                ))
              )}
            </View>
          )}

          <TouchableOpacity style={styles.saveBtn} disabled={saving} onPress={() => save()}>
            <Text style={styles.saveBtnText}>{saving ? t('جاري الحفظ...') : t('حفظ الإعدادات')}</Text>
          </TouchableOpacity>
        </ScrollView>
      ) : tab === 'logs' ? (
        <FlatList
          data={logs}
          keyExtractor={(l) => String(l.id)}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={<View style={styles.emptyBox}><Text style={[styles.emptyText, dark && dl.emptyText]}>{t('مفيش ردود تلقائية سجلت لسه')}</Text></View>}
          renderItem={({ item }) => (
            <View style={[styles.logCard, dark && dl.logCard]}>
              <View style={styles.logHead}>
                <Text style={[styles.logFrom, dark && dl.logFrom]} numberOfLines={1}>{item.from || t('عميل')}</Text>
                <Text style={[styles.logTime, dark && dl.logTime]}>{formatDayTime(item.created_at)}</Text>
              </View>
              <Text style={[styles.logIn, dark && dl.logIn]} numberOfLines={2}>← {item.incoming}</Text>
              <Text style={styles.logOut} numberOfLines={3}>→ {item.reply}</Text>
            </View>
          )}
        />
      ) : (
        <ScrollView contentContainerStyle={styles.body}>
          <View style={[styles.card, dark && dl.card]}>
            <Text style={[styles.cardTitle, dark && dl.cardTitle]}>{t('جرّب رد الـ AI')}</Text>
            <Text style={[styles.cardSub, dark && dl.cardSub]}>{t('ابعت رسالة تجريبية والبوت يرد عليها من غير ما يوصل للعميل أي حاجة')}</Text>
            <TextInput
              style={[styles.input, dark && dl.input, styles.multiline, { marginTop: 10 }]}
              value={testMsg}
              onChangeText={setTestMsg}
              placeholder={t('اكتب سؤال عميل تخيلي...')}
              multiline
              textAlign={isRTL() ? 'right' : 'left'}
            />
            <TouchableOpacity style={styles.saveBtn} disabled={testing} onPress={runTest}>
              <Text style={styles.saveBtnText}>{testing ? t('بيجرّب...') : t('جرّب')}</Text>
            </TouchableOpacity>
            {testReply ? (
              <View style={styles.replyBox}>
                <Text style={styles.replyLabel}>{t('رد البوت:')}</Text>
                <Text style={[styles.replyText, dark && dl.replyText]}>{testReply}</Text>
              </View>
            ) : null}
          </View>
        </ScrollView>
      )}
    </View>
  );
};

const baseStyles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  pillsRow: { flexDirection: 'row-reverse', gap: 8, paddingHorizontal: 14, paddingVertical: 10 },
  body: { paddingHorizontal: 14, paddingBottom: 30, gap: 12 },
  listContent: { paddingHorizontal: 12, paddingBottom: 24, gap: 8 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    gap: 6,
    borderWidth: 1,
    borderColor: '#E6EAEE',
  },
  switchRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F0F2F5',
  },
  switchBody: { flex: 1, alignItems: 'flex-end', gap: 2 },
  cardTitle: { fontSize: 14.5, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  cardSub: { fontSize: 11.5, color: '#8696A0', textAlign: 'right', lineHeight: 16 },
  fieldLabel: { fontSize: 12, fontWeight: '700', color: '#54656F', textAlign: 'right', marginBottom: 6 },
  chipsWrap: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  inlineRow: { flexDirection: 'row-reverse', gap: 10 },
  twoCol: { flexDirection: 'row-reverse', gap: 10 },
  input: {
    backgroundColor: '#F4F6F7',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    color: '#111B21',
    borderWidth: 1,
    borderColor: '#E2E8EA',
  },
  multiline: { minHeight: 76, textAlignVertical: 'top' },
  timeInput: {
    backgroundColor: '#F4F6F7',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    fontWeight: '700',
    color: '#111B21',
    borderWidth: 1,
    borderColor: '#E2E8EA',
  },
  saveBtn: {
    backgroundColor: Colors.primary,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 4,
  },
  saveBtnText: { color: '#FFFFFF', fontSize: 14.5, fontWeight: '800' },
  logCard: { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 12, gap: 4, borderWidth: 1, borderColor: '#E6EAEE' },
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

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  card: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  switchRow: { borderBottomColor: ChatDark.hairline },
  cardTitle: { color: ChatDark.text },
  cardSub: { color: ChatDark.meta },
  fieldLabel: { color: ChatDark.textSub },
  input: { backgroundColor: ChatDark.surfaceAlt, color: ChatDark.text, borderColor: ChatDark.hairline },
  timeInput: { backgroundColor: ChatDark.surfaceAlt, color: ChatDark.text, borderColor: ChatDark.hairline },
  logCard: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  logFrom: { color: ChatDark.text },
  logTime: { color: ChatDark.meta },
  logIn: { color: ChatDark.textSub },
  emptyText: { color: ChatDark.meta },
  replyText: { color: ChatDark.text },
});
