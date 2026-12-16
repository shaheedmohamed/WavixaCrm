import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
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
import * as Clipboard from 'expo-clipboard';
import { Colors, ChatDark} from '../../constants/theme';
import { EmptyState, formatDayTime, LoadingCenter, ManagerHeader, Pill } from './managerUi';
import {
  API_KEY_PERMS,
  CrmApiKey,
  createApiKey,
  deleteApiKey,
  getApiKeys,
  getDevices,
  ManagerDevice,
  regenerateApiKey,
  updateApiKey,
} from '../../services/managerService';

export const ApiKeysScreen: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const [keys, setKeys] = useState<CrmApiKey[]>([]);
  const dark = useDarkMode();
  const [devices, setDevices] = useState<ManagerDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [modal, setModal] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [fName, setFName] = useState('');
  const [fDevice, setFDevice] = useState<number | null>(null);
  const [fPerms, setFPerms] = useState<string[]>(['send_messages']);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (initial = false) => {
    if (initial) setLoading(true);
    try {
      const [k, d] = await Promise.all([getApiKeys(), getDevices().catch(() => [] as ManagerDevice[])]);
      setKeys(k);
      setDevices(d);
    } catch { /* keep old */ }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    Promise.resolve().then(() => load(true));
  }, [load]);

  const togglePerm = (p: string) =>
    setFPerms((prev) => prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]);

  const save = async () => {
    if (!fName.trim()) { Alert.alert('اكتب اسم المفتاح'); return; }
    setSaving(true);
    try {
      const res = await createApiKey({ name: fName.trim(), whatsapp_session_id: fDevice, permissions: fPerms });
      setModal(false);
      setFName(''); setFDevice(null); setFPerms(['send_messages']);
      if (res.key) setNewKey(res.key);
      void load();
    } catch (e) { Alert.alert('فشل الإنشاء', e instanceof Error ? e.message : ''); }
    setSaving(false);
  };

  const act = async (id: number, fn: () => Promise<unknown>, fail: string) => {
    try { await fn(); void load(); } catch { Alert.alert(fail); }
  };

  const doDelete = (k: CrmApiKey) =>
    Alert.alert('حذف المفتاح', `حذف "${k.name}" نهائيًا؟`, [
      { text: 'إلغاء', style: 'cancel' },
      { text: 'حذف', style: 'destructive', onPress: () => void act(k.id, () => deleteApiKey(k.id), 'الحذف فشل') },
    ]);

  const doRegen = (k: CrmApiKey) =>
    Alert.alert('تجديد المفتاح', 'المفتاح القديم هيتلغي فورًا — متأكد؟', [
      { text: 'إلغاء', style: 'cancel' },
      {
        text: 'تجديد', style: 'destructive', onPress: async () => {
          try {
            const r = await regenerateApiKey(k.id);
            if (r.key) setNewKey(r.key);
            void load();
          } catch { Alert.alert('التجديد فشل'); }
        },
      },
    ]);

  const renderKey = ({ item }: { item: CrmApiKey }) => (
    <View style={[st.card, dark && dl.card]}>
      <View style={st.cardHead}>
        <Switch
          value={item.is_active}
          onValueChange={(v) => void act(item.id, () => updateApiKey(item.id, { is_active: v }), 'التحديث فشل')}
          trackColor={{ false: '#D1D5DB', true: Colors.primary }}
          thumbColor="#FFF"
        />
        <View style={{ flex: 1, alignItems: 'flex-end' }}>
          <Text style={[st.keyName, dark && dl.keyName]} numberOfLines={1}>{item.name}</Text>
          <Text style={[st.keyPrefix, dark && dl.keyPrefix]} numberOfLines={1}>{item.prefix}••••••••</Text>
        </View>
        <Ionicons name="key" size={20} color={Colors.primary} />
      </View>
      <View style={st.metaRow}>
        <Text style={[st.meta, dark && dl.meta]} numberOfLines={1}>
          {item.whatsapp_session?.device_name || item.whatsapp_session?.phone_number || 'كل الأجهزة'}
          {item.logs_count != null ? ` • ${item.logs_count} طلب` : ''}
          {item.last_used_at ? ` • آخر استخدام ${formatDayTime(item.last_used_at)}` : ''}
        </Text>
      </View>
      <View style={st.actionsRow}>
        <TouchableOpacity style={[st.action, dark && dl.action]} onPress={doRegen.bind(null, item)}>
          <Ionicons name="refresh" size={14} color={dark ? ChatDark.textSub : '#54656F'} />
          <Text style={[st.actionText, dark && dl.actionText]}>تجديد</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[st.action, dark && dl.action]} onPress={() => doDelete(item)}>
          <Ionicons name="trash-outline" size={14} color="#DC2626" />
          <Text style={[st.actionText, dark && dl.actionText, { color: '#DC2626' }]}>حذف</Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <View style={[st.safeArea, dark && dl.safeArea]}>
      <ManagerHeader
        title="مفاتيح API"
        sub={`${keys.length} مفتاح`}
        icon="key"
        onBack={onBack}
        right={
          <TouchableOpacity onPress={() => setModal(true)} hitSlop={8} style={st.addBtn}>
            <Ionicons name="add" size={26} color="#FFF" />
          </TouchableOpacity>
        }
      />
      {loading ? <LoadingCenter /> : (
        <FlatList
          data={keys}
          keyExtractor={(k) => String(k.id)}
          renderItem={renderKey}
          contentContainerStyle={st.listContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} colors={[Colors.primary]} />}
          ListEmptyComponent={<EmptyState icon="key-outline" title="مفيش مفاتيح" sub="اضغط + لإنشاء أول مفتاح API" />}
        />
      )}

      {/* Create modal */}
      <Modal visible={modal} transparent animationType="slide" onRequestClose={() => setModal(false)}>
        <View style={st.modalOverlay}>
          <View style={st.modalCard}>
            <ScrollView>
              <Text style={[st.modalTitle, dark && dl.modalTitle]}>مفتاح API جديد</Text>
              <TextInput
                style={[st.input, dark && dl.input]}
                value={fName}
                onChangeText={setFName}
                placeholder="اسم المفتاح — مثال: تكامل المتجر"
                placeholderTextColor="#9AA5AB"
                textAlign="right"
              />
              <Text style={[st.label, dark && dl.label]}>الجهاز</Text>
              <View style={st.pillRow}>
                <Pill label="كل الأجهزة" active={fDevice === null} onPress={() => setFDevice(null)} />
                {devices.map((d) => (
                  <Pill key={d.id} label={d.device_name || d.phone_number || `#${d.id}`} active={fDevice === d.id} onPress={() => setFDevice(d.id)} />
                ))}
              </View>
              <Text style={[st.label, dark && dl.label]}>الصلاحيات</Text>
              <View style={st.pillRow}>
                {API_KEY_PERMS.map((p) => (
                  <Pill key={p.key} label={p.label} active={fPerms.includes(p.key)} onPress={() => togglePerm(p.key)} />
                ))}
              </View>
              <TouchableOpacity style={[st.primaryBtn, saving && { opacity: 0.6 }]} onPress={() => void save()} disabled={saving}>
                {saving ? <ActivityIndicator color="#FFF" /> : <Text style={st.primaryBtnText}>إنشاء المفتاح</Text>}
              </TouchableOpacity>
              <TouchableOpacity style={st.cancelBtn} onPress={() => setModal(false)}>
                <Text style={[st.cancelText, dark && dl.cancelText]}>إلغاء</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* New key display modal */}
      <Modal visible={!!newKey} transparent animationType="fade" onRequestClose={() => setNewKey(null)}>
        <View style={st.modalOverlay}>
          <View style={st.modalCard}>
            <Ionicons name="key" size={34} color={Colors.primary} style={{ alignSelf: 'center', marginBottom: 8 }} />
            <Text style={[st.modalTitle, dark && dl.modalTitle]}>المفتاح الجديد — احفظه الآن</Text>
            <Text style={st.warn}>المفتاح الكامل بيظهر مرة واحدة بس — انسخه وخزّنه في مكان آمن</Text>
            <View style={[st.keyBox, dark && dl.keyBox]}>
              <Text style={[st.keyText, dark && dl.keyText]} selectable>{newKey}</Text>
            </View>
            <TouchableOpacity
              style={st.primaryBtn}
              onPress={() => { if (newKey) void Clipboard.setStringAsync(newKey); }}
            >
              <Text style={st.primaryBtnText}>نسخ المفتاح</Text>
            </TouchableOpacity>
            <TouchableOpacity style={st.cancelBtn} onPress={() => setNewKey(null)}>
              <Text style={[st.cancelText, dark && dl.cancelText]}>تم</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const st = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  listContent: { padding: 14, gap: 12 },
  addBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  card: { backgroundColor: '#FFF', borderRadius: 14, padding: 14, borderWidth: 1, borderColor: '#E6EAEE' },
  cardHead: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10 },
  keyName: { fontSize: 14.5, fontWeight: '800', color: '#111B21' },
  keyPrefix: { fontSize: 12, color: '#8696A0', fontFamily: 'monospace' as never, marginTop: 2 },
  metaRow: { marginTop: 8 },
  meta: { fontSize: 11.5, color: '#667781', textAlign: 'right' },
  actionsRow: { flexDirection: 'row-reverse', gap: 10, marginTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#EFF2F5', paddingTop: 10 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 6, paddingHorizontal: 12, borderRadius: 16, backgroundColor: '#F4F6F7' },
  actionText: { fontSize: 12, fontWeight: '700', color: '#54656F' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  modalCard: { backgroundColor: '#FFF', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, maxHeight: '85%' },
  modalTitle: { fontSize: 16, fontWeight: '800', color: '#111B21', textAlign: 'center', marginBottom: 14 },
  input: { backgroundColor: '#F4F6F7', borderRadius: 10, borderWidth: 1, borderColor: '#E2E8EA', paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: '#111B21', marginBottom: 12 },
  label: { fontSize: 12.5, fontWeight: '700', color: '#54656F', textAlign: 'right', marginBottom: 8 },
  pillRow: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  primaryBtn: { backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 12, alignItems: 'center', marginTop: 4 },
  primaryBtnText: { color: '#FFF', fontSize: 14, fontWeight: '800' },
  cancelBtn: { paddingVertical: 12, alignItems: 'center' },
  cancelText: { fontSize: 13.5, fontWeight: '700', color: '#8696A0' },
  warn: { fontSize: 12, color: '#B45309', textAlign: 'center', marginBottom: 12, lineHeight: 18 },
  keyBox: { backgroundColor: '#F4F6F7', borderRadius: 10, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: '#E2E8EA' },
  keyText: { fontSize: 13, color: '#111B21', textAlign: 'center' },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const dl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  card: { borderColor: ChatDark.hairline },
  keyName: { color: ChatDark.text },
  keyPrefix: { color: ChatDark.meta },
  meta: { color: ChatDark.textSub },
  action: { backgroundColor: ChatDark.surfaceAlt },
  actionText: { color: ChatDark.textSub },
  modalTitle: { color: ChatDark.text },
  input: { backgroundColor: ChatDark.surfaceAlt, borderColor: ChatDark.hairline, color: ChatDark.text },
  label: { color: ChatDark.textSub },
  cancelText: { color: ChatDark.meta },
  keyBox: { backgroundColor: ChatDark.surfaceAlt, borderColor: ChatDark.hairline },
  keyText: { color: ChatDark.text },
});
