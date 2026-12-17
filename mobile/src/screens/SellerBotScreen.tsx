import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAppChrome } from '../context/ChromeContext';
import { useDarkMode } from '../hooks/useDarkMode';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  FlatList,
  TextInput,
  ActivityIndicator,
  Switch,
  Modal,
  Alert,
} from 'react-native';
import { KeyboardSafeView } from '../components/KeyboardSafeView';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { sellerBotService } from '../services/sellerBotService';
import {
  SellerBotCoachMessage,
  SellerBotKnowledgeItem,
  SellerBotKnowledgeKind,
  SellerBotOrder,
  SellerBotSessionDevice,
  SellerBotSettings,
} from '../types/crm';
import { Colors, ChatDark} from '../constants/theme';
import { isRTL, t, tf, useDirStyles } from '../services/i18n';

interface SellerBotScreenProps {
  onBack: () => void;
}

type TabKey = 'coach' | 'knowledge' | 'orders' | 'settings';

const buildTabs = (): { key: TabKey; label: string; icon: string }[] => 
  [{ key: 'coach', label: t('تدريب البياع'), icon: 'chat-question-outline' },
  { key: 'knowledge', label: t('المعرفة'), icon: 'brain' },
  { key: 'orders', label: t('الطلبات'), icon: 'receipt' },
  { key: 'settings', label: t('الإعدادات'), icon: 'cog-outline' },
];

const kindLabels = (): Record<string, string> => ({
  fact: t('معلومة'),
  faq: t('سؤال شائع'),
  policy: t('سياسة'),
  tactic: t('أسلوب بيع'),
  product: t('منتج'),
});

const orderStatus = (): Record<string, { label: string; color: string; bg: string }> => ({
  pending_confirmation: { label: t('بانتظار التأكيد'), color: '#B45309', bg: '#FEF3C7' },
  confirmed: { label: t('مؤكد'), color: '#047857', bg: '#D1FAE5' },
  submitted: { label: t('اتبعت للمتجر'), color: '#1D4ED8', bg: '#DBEAFE' },
  submit_failed: { label: t('فشل إرسال المتجر'), color: '#B91C1C', bg: '#FEE2E2' },
  cancelled: { label: t('ملغي'), color: '#6B7280', bg: '#F3F4F6' },
});

export const SellerBotScreen: React.FC<SellerBotScreenProps> = ({ onBack }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  const [tab, setTab] = useState<TabKey>('coach');
  const [settings, setSettings] = useState<SellerBotSettings | null>(null);
  const [sessions, setSessions] = useState<SellerBotSessionDevice[]>([]);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const { setHeader } = useAppChrome();

  useEffect(() => {
    setHeader({
      title: t('البياع'),
      sub: settings?.is_enabled ? t('شغال وبيبيع دلوقتي 🟢') : t('شاتبوت مبيعات تريندات'),
      onBack,
    });
    return () => setHeader(null);
  }, [settings?.is_enabled, onBack, setHeader]);

  useEffect(() => {
    sellerBotService
      .getSettings()
      .then((res) => {
        setSettings(res.settings?.[0] ?? null);
        setSessions(res.sessions ?? []);
      })
      .catch(() => {})
      .finally(() => setSettingsLoaded(true));
  }, []);

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>

      <View style={[styles.tabsBar, dark && dl.tabsBar]}>
        {buildTabs().map((t) => (
          <TouchableOpacity
            key={t.key}
            style={[styles.tabBtn, tab === t.key && styles.tabBtnActive]}
            onPress={() => setTab(t.key)}
          >
            <MaterialCommunityIcons
              name={t.icon as never}
              size={16}
              color={tab === t.key ? '#FFFFFF' : Colors.textSecondary}
            />
            <Text style={[styles.tabLabel, dark && dl.tabLabel, tab === t.key && styles.tabLabelActive]}>
              {t.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <View style={{ flex: 1 }}>
        <View style={{ display: tab === 'coach' ? 'flex' : 'none', flex: 1 }}>
          <CoachTab />
        </View>
        <View style={{ display: tab === 'knowledge' ? 'flex' : 'none', flex: 1 }}>
          <KnowledgeTab />
        </View>
        <View style={{ display: tab === 'orders' ? 'flex' : 'none', flex: 1 }}>
          <OrdersTab />
        </View>
        <View style={{ display: tab === 'settings' ? 'flex' : 'none', flex: 1 }}>
          <SettingsTab
            loaded={settingsLoaded}
            settings={settings}
            sessions={sessions}
            onSaved={(s) => setSettings(s)}
          />
        </View>
      </View>
    </View>
  );
};

// ── Coach chat ──────────────────────────────────────────────────────────

const CoachTab: React.FC = () => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const dark = useDarkMode();
  const [messages, setMessages] = useState<SellerBotCoachMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const listRef = useRef<FlatList<SellerBotCoachMessage>>(null);
  const nextId = useRef(-1);

  useEffect(() => {
    sellerBotService
      .coachHistory()
      .then((res) => setMessages(res.messages ?? []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || sending) return;
    setSending(true);
    setInput('');

    const ownerMsg: SellerBotCoachMessage = {
      id: nextId.current--,
      role: 'owner',
      content: text,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, ownerMsg]);
    setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 60);

    try {
      const res = await sellerBotService.coachSend(text);
      const botMsg: SellerBotCoachMessage = {
        id: nextId.current--,
        role: 'bot',
        content: res.reply,
        learned: res.learned,
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, botMsg]);
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 60);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: nextId.current--,
          role: 'bot',
          content: t('حصل خطأ أثناء التواصل — جرب تاني.'),
          created_at: new Date().toISOString(),
        },
      ]);
    } finally {
      setSending(false);
    }
  }, [input, sending]);

  return (
    <KeyboardSafeView style={{ flex: 1 }}>
      <View style={styles.coachHint}>
        <MaterialCommunityIcons name="school-outline" size={15} color={Colors.primaryDark} />
        <Text style={styles.coachHintText}>
          {t('علّم البياع هنا — ابعتله معلومات أو تعليمات وهو هيحفظها في قاعدة معرفته ويعتمد عليها مع العملاء')}
        </Text>
      </View>

      {loading ? (
        <View style={styles.centerLoading}>
          <ActivityIndicator size="large" color={Colors.primary} />
        </View>
      ) : (
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(m) => String(m.id)}
          contentContainerStyle={{ padding: 12, paddingBottom: 8 }}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <MaterialCommunityIcons name="robot-happy-outline" size={44} color={Colors.textMuted} />
              <Text style={[styles.emptyText, dark && dl.emptyText]}>
                {t('أهلاً! أنا البياع 🏪')}{'\n'}{t('ابعتلي أي معلومة عن المنتجات أو العروض أو سياسات البيع وهحفظها عندي.')}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <View
              style={[
                styles.bubble,
                item.role === 'owner' ? styles.bubbleOut : styles.bubbleIn,
              ]}
            >
              <Text style={[styles.bubbleText, dark && dl.bubbleText]}>{item.content}</Text>
              {item.role === 'bot' && item.learned?.length ? (
                <View style={styles.learnedChip}>
                  <Ionicons name="checkmark-done" size={12} color={Colors.primaryDark} />
                  <Text style={styles.learnedText}>
                    {t('حفظ:')} {item.learned.map((l) => l.title).join(t('، '))}
                  </Text>
                </View>
              ) : null}
            </View>
          )}
        />
      )}

      <View style={[styles.inputBar, dark && dl.inputBar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        <TouchableOpacity
          style={[styles.sendBtn, (!input.trim() || sending) && { opacity: 0.5 }]}
          onPress={send}
          disabled={!input.trim() || sending}
        >
          {sending ? (
            <ActivityIndicator size="small" color="#FFF" />
          ) : (
            <Ionicons name="send" size={20} color="#FFFFFF" style={isRTL() ? { transform: [{ scaleX: -1 }] } : undefined} />
          )}
        </TouchableOpacity>
        <TextInput
          style={[styles.input, dark && dl.input]}
          placeholder={t('اكتب معلومة أو تعليمات للبياع…')}
          placeholderTextColor={Colors.textMuted}
          value={input}
          onChangeText={setInput}
          multiline
          textAlign={isRTL() ? 'right' : 'left'}
        />
      </View>
    </KeyboardSafeView>
  );
};

// ── Knowledge base ──────────────────────────────────────────────────────

const KnowledgeTab: React.FC = () => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  const [items, setItems] = useState<SellerBotKnowledgeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [editItem, setEditItem] = useState<Partial<SellerBotKnowledgeItem> | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    sellerBotService
      .listKnowledge()
      .then((res) => setItems(res.items?.data ?? []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  const toggle = (item: SellerBotKnowledgeItem) => {
    setItems((prev) =>
      prev.map((i) => (i.id === item.id ? { ...i, is_enabled: !i.is_enabled } : i)),
    );
    sellerBotService
      .saveKnowledge({ id: item.id, title: item.title, content: item.content, kind: item.kind, is_enabled: !item.is_enabled })
      .catch(() => load());
  };

  const remove = (item: SellerBotKnowledgeItem) => {
    Alert.alert(t('حذف المعلومة'), tf('تحذف "{}" من معرفة البياع؟', item.title), [
      { text: t('إلغاء'), style: 'cancel' },
      {
        text: t('حذف'),
        style: 'destructive',
        onPress: () => {
          setItems((prev) => prev.filter((i) => i.id !== item.id));
          sellerBotService.deleteKnowledge(item.id).catch(() => load());
        },
      },
    ]);
  };

  const save = () => {
    if (!editItem?.title?.trim() || !editItem?.content?.trim()) return;
    setSaving(true);
    sellerBotService
      .saveKnowledge({
        id: editItem.id,
        kind: editItem.kind || 'fact',
        title: editItem.title.trim(),
        content: editItem.content.trim(),
        is_enabled: editItem.is_enabled ?? true,
      })
      .then(() => {
        setEditItem(null);
        load();
      })
      .catch(() => Alert.alert(t('خطأ'), t('مش قادر أحفظ — جرب تاني')))
      .finally(() => setSaving(false));
  };

  return (
    <View style={{ flex: 1 }}>
      {loading ? (
        <View style={styles.centerLoading}>
          <ActivityIndicator size="large" color={Colors.primary} />
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(i) => String(i.id)}
          contentContainerStyle={{ padding: 12, paddingBottom: 90 }}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <MaterialCommunityIcons name="brain" size={44} color={Colors.textMuted} />
              <Text style={[styles.emptyText, dark && dl.emptyText]}>
                {t('قاعدة معرفة البياع فاضية — علّمه من تاب «تدريب البياع» أو ضيف معلومة يدوياً من الزرار تحت.')}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <View style={styles.knowCard}>
              <View style={{ flexDirection: isRTL() ? 'row-reverse' : 'row', alignItems: 'center', gap: 8 }}>
                <View style={[styles.kindChip, dark && dl.kindChip]}>
                  <Text style={styles.kindChipText}>{kindLabels()[item.kind] ?? item.kind}</Text>
                </View>
                <Text style={[styles.knowTitle, dark && dl.knowTitle]} numberOfLines={1}>{item.title}</Text>
                <Switch
                  value={item.is_enabled}
                  onValueChange={() => toggle(item)}
                  trackColor={{ false: '#D1D5DB', true: Colors.primaryLight }}
                  thumbColor={item.is_enabled ? Colors.primary : '#9CA3AF'}
                  style={isRTL() ? { transform: [{ scaleX: -1 }] } : undefined}
                />
              </View>
              <Text style={[styles.knowContent, dark && dl.knowContent]} numberOfLines={3}>{item.content}</Text>
              <View style={{ flexDirection: isRTL() ? 'row-reverse' : 'row', gap: 14, marginTop: 8 }}>
                <TouchableOpacity onPress={() => setEditItem(item)} style={{ flexDirection: isRTL() ? 'row-reverse' : 'row', alignItems: 'center', gap: 4 }}>
                  <Ionicons name="pencil" size={14} color={Colors.info} />
                  <Text style={{ color: Colors.info, fontSize: 12 }}>{t('تعديل')}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => remove(item)} style={{ flexDirection: isRTL() ? 'row-reverse' : 'row', alignItems: 'center', gap: 4 }}>
                  <Ionicons name="trash-outline" size={14} color={Colors.danger} />
                  <Text style={{ color: Colors.danger, fontSize: 12 }}>{t('حذف')}</Text>
                </TouchableOpacity>
                {item.source === 'coach' && (
                  <Text style={{ color: Colors.textMuted, fontSize: 11 }}>{t('اتعلمتها من التدريب')}</Text>
                )}
              </View>
            </View>
          )}
        />
      )}

      <TouchableOpacity style={styles.fab} onPress={() => setEditItem({ kind: 'fact', is_enabled: true })}>
        <Ionicons name="add" size={26} color="#FFF" />
      </TouchableOpacity>

      <Modal visible={!!editItem} transparent animationType="slide" onRequestClose={() => setEditItem(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={[styles.modalTitle, dark && dl.modalTitle]}>{editItem?.id ? t('تعديل معلومة') : t('معلومة جديدة للبياع')}</Text>
            <TextInput
              style={[styles.modalInput, dark && dl.modalInput]}
              placeholder={t('العنوان (مثال: سياسة الاستبدال)')}
              placeholderTextColor={Colors.textMuted}
              value={editItem?.title ?? ''}
              onChangeText={(t) => setEditItem((p) => ({ ...p, title: t }))}
              textAlign={isRTL() ? 'right' : 'left'}
            />
            <TextInput
              style={[styles.modalInput, dark && dl.modalInput, { height: 110, textAlignVertical: 'top' }]}
              placeholder={t('المحتوى بالتفصيل — البياع هيعتمد عليه مع العملاء')}
              placeholderTextColor={Colors.textMuted}
              value={editItem?.content ?? ''}
              onChangeText={(t) => setEditItem((p) => ({ ...p, content: t }))}
              multiline
              textAlign={isRTL() ? 'right' : 'left'}
            />
            <View style={styles.kindRow}>
              {(Object.keys(kindLabels()) as SellerBotKnowledgeKind[]).map((k) => (
                <TouchableOpacity
                  key={k}
                  style={[styles.kindPick, dark && dl.kindPick, editItem?.kind === k && styles.kindPickActive]}
                  onPress={() => setEditItem((p) => ({ ...p, kind: k }))}
                >
                  <Text style={[styles.kindPickText, dark && dl.kindPickText, editItem?.kind === k && { color: '#FFF' }]}>
                    {kindLabels()[k]}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
              <TouchableOpacity style={styles.modalSave} onPress={save} disabled={saving}>
                {saving ? <ActivityIndicator size="small" color="#FFF" /> : <Text style={styles.modalSaveText}>{t('حفظ')}</Text>}
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalCancel, dark && dl.modalCancel]} onPress={() => setEditItem(null)}>
                <Text style={[styles.modalCancelText, dark && dl.modalCancelText]}>{t('إلغاء')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

// ── Orders ──────────────────────────────────────────────────────────────

const OrdersTab: React.FC = () => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  const [orders, setOrders] = useState<SellerBotOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(() => {
    sellerBotService
      .listOrders()
      .then((res) => setOrders(res.orders?.data ?? []))
      .catch(() => {})
      .finally(() => {
        setLoading(false);
        setRefreshing(false);
      });
  }, []);

  useEffect(load, [load]);

  return (
    <FlatList
      data={orders}
      keyExtractor={(o) => String(o.id)}
      refreshing={refreshing}
      onRefresh={() => {
        setRefreshing(true);
        load();
      }}
      contentContainerStyle={{ padding: 12 }}
      ListEmptyComponent={
        loading ? (
          <View style={styles.centerLoading}>
            <ActivityIndicator size="large" color={Colors.primary} />
          </View>
        ) : (
          <View style={styles.emptyWrap}>
            <MaterialCommunityIcons name="receipt" size={44} color={Colors.textMuted} />
            <Text style={[styles.emptyText, dark && dl.emptyText]}>{t('مفيش طلبات لسه — أول ما البياع يقفل بيع هتلاقيه هنا.')}</Text>
          </View>
        )
      }
      renderItem={({ item }) => {
        const st = orderStatus()[item.status] ?? orderStatus().pending_confirmation;
        const itemsList = (item.items ?? []).map((i) => `${i.name} ×${i.qty}`).join(t('، '));
        return (
          <View style={styles.orderCard}>
            <View style={{ flexDirection: isRTL() ? 'row-reverse' : 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={[styles.orderId, dark && dl.orderId]}>{t('طلب #')}{item.id}</Text>
              <View style={[styles.statusChip, { backgroundColor: st.bg }]}>
                <Text style={[styles.statusText, { color: st.color }]}>{st.label}</Text>
              </View>
            </View>
            <Text style={[styles.orderCustomer, dark && dl.orderCustomer]} numberOfLines={1}>
              {item.customer_name || t('عميل')} — {item.customer_phone || item.customer_jid?.split('@')[0]}
            </Text>
            {itemsList ? <Text style={[styles.orderItems, dark && dl.orderItems]} numberOfLines={2}>{itemsList}</Text> : null}
            <View style={{ flexDirection: isRTL() ? 'row-reverse' : 'row', justifyContent: 'space-between', marginTop: 6 }}>
              <Text style={styles.orderTotal}>
                {item.total != null ? tf('{} {}', item.total, item.currency || t('جنيه')) : '—'}
              </Text>
              {item.store_order_id ? (
                <Text style={styles.orderStore}>{t('متجر #')}{item.store_order_id}</Text>
              ) : null}
            </View>
            {item.address ? <Text style={[styles.orderAddress, dark && dl.orderAddress]} numberOfLines={2}>📍 {item.address}</Text> : null}
          </View>
        );
      }}
    />
  );
};

// ── Settings ────────────────────────────────────────────────────────────

const SettingsTab: React.FC<{
  loaded: boolean;
  settings: SellerBotSettings | null;
  sessions: SellerBotSessionDevice[];
  onSaved: (s: SellerBotSettings) => void;
}> = ({ loaded, settings, sessions, onSaved }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  const [form, setForm] = useState<Partial<SellerBotSettings> & { session_id?: number; store_api_key?: string }>({});
  const [seeded, setSeeded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);

  // Seed the form once settings/sessions arrive — render-phase adjustment
  // instead of an effect so the state update doesn't cascade renders.
  if (!seeded && (settings || sessions.length)) {
    setSeeded(true);
    setForm(settings ? { ...settings } : { session_id: sessions[0].id, store_slug: 'trendat', currency: t('جنيه') });
  }

  const set = (k: string, v: unknown) => setForm((p) => ({ ...p, [k]: v }));

  const save = () => {
    if (!form.session_id) {
      Alert.alert(t('اختار جهاز'), t('لازم تختار رقم الواتساب اللي البياع هيشتغل عليه'));
      return;
    }
    setSaving(true);
    sellerBotService
      .saveSettings(form as never)
      .then((res) => {
        onSaved(res.settings);
        Alert.alert(t('تم'), t('إعدادات البياع اتحفظت ✅'));
      })
      .catch(() => Alert.alert(t('خطأ'), t('مش قادر أحفظ الإعدادات')))
      .finally(() => setSaving(false));
  };

  const testStore = () => {
    setTesting(true);
    setTestResult(null);
    sellerBotService
      .testStore(form.session_id)
      .then((res) => setTestResult((res.ok ? '✅ ' : '❌ ') + (res.message || '')))
      .catch(() => setTestResult(t('❌ فشل الاتصال')))
      .finally(() => setTesting(false));
  };

  if (!loaded) {
    return (
      <View style={styles.centerLoading}>
        <ActivityIndicator size="large" color={Colors.primary} />
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: 40 }}>
      <View style={styles.setCard}>
        <View style={{ flexDirection: isRTL() ? 'row-reverse' : 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={[styles.setTitle, dark && dl.setTitle]}>{t('تفعيل البياع')}</Text>
          <Switch
            value={!!form.is_enabled}
            onValueChange={(v) => set('is_enabled', v)}
            trackColor={{ false: '#D1D5DB', true: Colors.primaryLight }}
            thumbColor={form.is_enabled ? Colors.primary : '#9CA3AF'}
          />
        </View>
        <Text style={[styles.setHint, dark && dl.setHint]}>{t('لما يتفعل، البياع يرد على كل رسايل العملاء على الرقم المختار — والرد التلقائي العادي بيسكتله.')}</Text>
      </View>

      <View style={styles.setCard}>
        <Text style={[styles.setTitle, dark && dl.setTitle]}>{t('رقم الواتساب')}</Text>
        {sessions.length === 0 ? (
          <Text style={[styles.setHint, dark && dl.setHint]}>{t('مفيش أجهزة واتساب متصلة — وصّل جهاز الأول.')}</Text>
        ) : (
          sessions.map((s) => (
            <TouchableOpacity
              key={s.id}
              style={[styles.sessionRow, dark && dl.sessionRow, form.session_id === s.id && styles.sessionRowActive]}
              onPress={() => set('session_id', s.id)}
            >
              <Ionicons
                name={form.session_id === s.id ? 'radio-button-on' : 'radio-button-off'}
                size={18}
                color={form.session_id === s.id ? Colors.primary : Colors.textMuted}
              />
              <Text style={[styles.sessionText, dark && dl.sessionText]}>
                {s.phone_number || tf('جهاز #{}', s.id)} {s.device_name ? `• ${s.device_name}` : ''}
              </Text>
              <View style={[styles.sessionDot, { backgroundColor: s.status === 'connected' ? '#22C55E' : '#EF4444' }]} />
            </TouchableOpacity>
          ))
        )}
      </View>

      <View style={styles.setCard}>
        <Text style={[styles.setTitle, dark && dl.setTitle]}>{t('ربط متجر تريندات (SuqLive)')}</Text>
        <Text style={[styles.setHint, dark && dl.setHint]}>{t('البياع يقرأ المنتجات والأسعار من الـ API ده — قراءة فقط، من غير أي تعديل.')}</Text>
        <Field label={t('رابط المتجر')} value={form.store_base_url ?? ''} onChange={(v) => set('store_base_url', v)} placeholder="https://suqlive.example.com" />
        <Field
          label={settings?.store_api_key_set ? t('مفتاح الـ API (محفوظ — سيبه فاضي لو مش عايز تغيره)') : t('مفتاح الـ API')}
          value={form.store_api_key ?? ''}
          onChange={(v) => set('store_api_key', v)}
          placeholder="sk-…"
          secure
        />
        <Field label={t('مسار المنتجات')} value={form.store_products_path ?? ''} onChange={(v) => set('store_products_path', v)} placeholder="/api/bot/products" />
        <Field label={t('مسار إنشاء الطلب (اختياري)')} value={form.store_order_path ?? ''} onChange={(v) => set('store_order_path', v)} placeholder="/api/bot/orders" />
        <Field label={t('مسار تسعير الطلب (اختياري)')} value={form.store_quote_path ?? ''} onChange={(v) => set('store_quote_path', v)} placeholder="/api/bot/quote" />
        <Field label={t('المتجر (slug)')} value={form.store_slug ?? 'trendat'} onChange={(v) => set('store_slug', v)} placeholder="trendat" />
        <TouchableOpacity style={styles.testBtn} onPress={testStore} disabled={testing}>
          {testing ? <ActivityIndicator size="small" color={Colors.primaryDark} /> : <Text style={styles.testBtnText}>{t('اختبار الاتصال بالمتجر')}</Text>}
        </TouchableOpacity>
        {testResult ? <Text style={[styles.testResult, dark && dl.testResult]}>{testResult}</Text> : null}
      </View>

      <View style={styles.setCard}>
        <Text style={[styles.setTitle, dark && dl.setTitle]}>{t('شخصية البياع (اختياري)')}</Text>
        <TextInput
          style={[styles.modalInput, dark && dl.modalInput, { height: 90, textAlignVertical: 'top' }]}
          placeholder={t('تعليمات إضافية لشخصية البياع — مثال: كلم العميل بالعامية، ركّز على عروض الجملة…')}
          placeholderTextColor={Colors.textMuted}
          value={form.persona ?? ''}
          onChangeText={(t) => set('persona', t)}
          multiline
          textAlign={isRTL() ? 'right' : 'left'}
        />
        <Field label={t('موديل الذكاء الاصطناعي')} value={form.ai_model ?? ''} onChange={(v) => set('ai_model', v)} placeholder="google/gemini-2.5-flash" />
        <Field label={t('العملة')} value={form.currency ?? t('جنيه')} onChange={(v) => set('currency', v)} placeholder={t('جنيه')} />
      </View>

      <TouchableOpacity style={styles.saveBtn} onPress={save} disabled={saving}>
        {saving ? <ActivityIndicator size="small" color="#FFF" /> : <Text style={styles.saveBtnText}>{t('حفظ الإعدادات')}</Text>}
      </TouchableOpacity>
    </ScrollView>
  );
};

const Field: React.FC<{
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  secure?: boolean;
}> = ({ label, value, onChange, placeholder, secure }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  return (
  <View style={{ marginTop: 10 }}>
    <Text style={[styles.fieldLabel, dark && dl.fieldLabel]}>{label}</Text>
    <TextInput
      style={[styles.fieldInput, dark && dl.fieldInput]}
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={Colors.textMuted}
      secureTextEntry={secure}
      autoCapitalize="none"
      textAlign={isRTL() ? 'right' : 'left'}
    />
  </View>
  );
};

const baseStyles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#ECE5DD' },
  header: {
    backgroundColor: Colors.headerBg,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingBottom: 12,
    gap: 8,
  },
  backBtn: { padding: 4 },
  headerTitle: { color: '#FFF', fontSize: 18, fontWeight: '800', textAlign: 'right' },
  headerSub: { color: '#B9D8CE', fontSize: 11.5, textAlign: 'right', marginTop: 1 },
  tabsBar: {
    flexDirection: 'row-reverse',
    backgroundColor: '#FFF',
    borderBottomWidth: 1,
    borderBottomColor: Colors.divider,
    paddingHorizontal: 4,
  },
  tabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 11,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabBtnActive: { borderBottomColor: Colors.primary },
  tabLabel: { fontSize: 11.5, color: Colors.textSecondary, fontWeight: '600' },
  tabLabelActive: { color: Colors.primaryDark, fontWeight: '800' },
  centerLoading: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 60 },
  emptyWrap: { alignItems: 'center', paddingTop: 70, paddingHorizontal: 30 },
  emptyText: { color: Colors.textMuted, fontSize: 13, textAlign: 'center', marginTop: 12, lineHeight: 20 },

  // coach
  coachHint: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F0F9F4',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#D9EDE2',
  },
  coachHintText: { flex: 1, color: Colors.primaryDark, fontSize: 11.5, textAlign: 'right', lineHeight: 16 },
  bubble: { maxWidth: '82%', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, marginVertical: 3 },
  bubbleOut: { alignSelf: 'flex-end', backgroundColor: Colors.bubbleOutgoing, borderTopLeftRadius: 4 },
  bubbleIn: { alignSelf: 'flex-start', backgroundColor: '#FFF', borderTopRightRadius: 4, elevation: 1 },
  bubbleText: { fontSize: 14, color: Colors.textPrimary, textAlign: 'right', lineHeight: 20 },
  learnedChip: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    marginTop: 5,
    backgroundColor: Colors.primaryLight,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
    alignSelf: 'flex-start',
  },
  learnedText: { fontSize: 10.5, color: Colors.primaryDark, fontWeight: '700' },
  inputBar: {
    flexDirection: 'row-reverse',
    alignItems: 'flex-end',
    gap: 8,
    backgroundColor: '#F0F2F5',
    paddingHorizontal: 10,
    paddingTop: 8,
  },
  input: {
    flex: 1,
    backgroundColor: '#FFF',
    borderRadius: 22,
    paddingHorizontal: 14,
    paddingVertical: 9,
    maxHeight: 110,
    fontSize: 14,
    color: Colors.textPrimary,
  },
  sendBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // knowledge
  knowCard: {
    backgroundColor: '#FFF',
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    elevation: 1,
  },
  kindChip: { backgroundColor: '#EDE9FE', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2 },
  kindChipText: { fontSize: 10.5, color: '#6D28D9', fontWeight: '700' },
  knowTitle: { flex: 1, fontSize: 14, fontWeight: '700', color: Colors.textPrimary, textAlign: 'right' },
  knowContent: { fontSize: 12.5, color: Colors.textSecondary, textAlign: 'right', marginTop: 6, lineHeight: 18 },
  fab: {
    position: 'absolute',
    bottom: 20,
    left: 18,
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 5,
  },
  modalOverlay: { flex: 1, backgroundColor: Colors.overlay, justifyContent: 'flex-end' },
  modalCard: { backgroundColor: '#FFF', borderTopLeftRadius: 18, borderTopRightRadius: 18, padding: 16, paddingBottom: 28 },
  modalTitle: { fontSize: 15, fontWeight: '800', color: Colors.textPrimary, textAlign: 'right', marginBottom: 10 },
  modalInput: {
    borderWidth: 1,
    borderColor: Colors.inputBorder,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13.5,
    color: Colors.textPrimary,
    marginTop: 8,
    backgroundColor: '#FAFBFC',
  },
  kindRow: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6, marginTop: 10 },
  kindPick: {
    borderWidth: 1,
    borderColor: Colors.inputBorder,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  kindPickActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  kindPickText: { fontSize: 11.5, color: Colors.textSecondary, fontWeight: '600' },
  modalSave: { flex: 1, backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 11, alignItems: 'center' },
  modalSaveText: { color: '#FFF', fontWeight: '800', fontSize: 14 },
  modalCancel: { flex: 1, backgroundColor: Colors.surfaceVariant, borderRadius: 10, paddingVertical: 11, alignItems: 'center' },
  modalCancelText: { color: Colors.textSecondary, fontWeight: '700', fontSize: 14 },

  // orders
  orderCard: { backgroundColor: '#FFF', borderRadius: 12, padding: 12, marginBottom: 8, elevation: 1 },
  orderId: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary },
  statusChip: { borderRadius: 8, paddingHorizontal: 9, paddingVertical: 3 },
  statusText: { fontSize: 11, fontWeight: '800' },
  orderCustomer: { fontSize: 12.5, color: Colors.textSecondary, textAlign: 'right', marginTop: 5 },
  orderItems: { fontSize: 12.5, color: Colors.textPrimary, textAlign: 'right', marginTop: 4 },
  orderTotal: { fontSize: 13.5, fontWeight: '800', color: Colors.primaryDark },
  orderStore: { fontSize: 11, color: Colors.info, fontWeight: '600' },
  orderAddress: { fontSize: 12, color: Colors.textSecondary, textAlign: 'right', marginTop: 4 },

  // settings
  setCard: { backgroundColor: '#FFF', borderRadius: 12, padding: 14, marginBottom: 10, elevation: 1 },
  setTitle: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary, textAlign: 'right' },
  setHint: { fontSize: 11.5, color: Colors.textMuted, textAlign: 'right', marginTop: 6, lineHeight: 17 },
  sessionRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: Colors.inputBorder,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 10,
    marginTop: 8,
  },
  sessionRowActive: { borderColor: Colors.primary, backgroundColor: Colors.primaryLight },
  sessionText: { flex: 1, fontSize: 13, color: Colors.textPrimary, textAlign: 'right', fontWeight: '600' },
  sessionDot: { width: 9, height: 9, borderRadius: 5 },
  fieldLabel: { fontSize: 11.5, color: Colors.textSecondary, textAlign: 'right', fontWeight: '600' },
  fieldInput: {
    borderWidth: 1,
    borderColor: Colors.inputBorder,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    color: Colors.textPrimary,
    marginTop: 4,
    backgroundColor: '#FAFBFC',
  },
  testBtn: {
    marginTop: 12,
    borderWidth: 1,
    borderColor: Colors.primary,
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: 'center',
  },
  testBtnText: { color: Colors.primaryDark, fontWeight: '800', fontSize: 13 },
  testResult: { fontSize: 12, textAlign: 'center', marginTop: 8, color: Colors.textPrimary },
  saveBtn: { backgroundColor: Colors.primary, borderRadius: 12, paddingVertical: 13, alignItems: 'center', marginTop: 6 },
  saveBtnText: { color: '#FFF', fontWeight: '800', fontSize: 15 },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  tabsBar: { borderBottomColor: ChatDark.hairline },
  tabLabel: { color: ChatDark.textSub },
  emptyText: { color: ChatDark.meta },
  bubbleText: { color: ChatDark.text },
  inputBar: { backgroundColor: ChatDark.surfaceAlt },
  input: { color: ChatDark.text },
  kindChip: { backgroundColor: 'rgba(124,58,237,0.18)' },
  knowTitle: { color: ChatDark.text },
  knowContent: { color: ChatDark.textSub },
  modalTitle: { color: ChatDark.text },
  modalInput: { borderColor: ChatDark.hairline, color: ChatDark.text, backgroundColor: ChatDark.insetBg },
  kindPick: { borderColor: ChatDark.hairline },
  kindPickText: { color: ChatDark.textSub },
  modalCancel: { backgroundColor: ChatDark.surfaceAlt },
  modalCancelText: { color: ChatDark.textSub },
  orderId: { color: ChatDark.text },
  orderCustomer: { color: ChatDark.textSub },
  orderItems: { color: ChatDark.text },
  orderAddress: { color: ChatDark.textSub },
  setTitle: { color: ChatDark.text },
  setHint: { color: ChatDark.meta },
  sessionRow: { borderColor: ChatDark.hairline },
  sessionText: { color: ChatDark.text },
  fieldLabel: { color: ChatDark.textSub },
  fieldInput: { borderColor: ChatDark.hairline, color: ChatDark.text, backgroundColor: ChatDark.insetBg },
  testResult: { color: ChatDark.text },
});
