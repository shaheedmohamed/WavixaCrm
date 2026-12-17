import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import {
  Alert,
  FlatList,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { KeyboardSafeView } from '../../components/KeyboardSafeView';
import { Ionicons } from '@expo/vector-icons';
import {
  AgentPayload,
  CrmGroup,
  ManagerAgent,
  ManagerDevice,
  createAgent,
  deleteAgent,
  getAgents,
  getDevices,
  getGroups,
  updateAgent,
} from '../../services/managerService';
import { EmptyState, LoadingCenter, ManagerHeader } from './managerUi';
import { Colors, ChatDark} from '../../constants/theme';
import { dirStyles, isRTL, t, tf, useDirStyles } from '../../services/i18n';

interface AgentsScreenProps {
  onBack: () => void;
}

const emptyForm: AgentPayload = { name: '', email: '', password: '', assigned_sessions: [], group_id: null, max_active_chats: null };

export const AgentsScreen: React.FC<AgentsScreenProps> = ({ onBack }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const [agents, setAgents] = useState<ManagerAgent[]>([]);
  const dark = useDarkMode();
  const [groups, setGroups] = useState<CrmGroup[]>([]);
  const [devices, setDevices] = useState<ManagerDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState<ManagerAgent | 'new' | null>(null);
  const [form, setForm] = useState<AgentPayload>(emptyForm);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    if (mode === 'refresh') setRefreshing(true);
    else setLoading(true);
    try {
      const [a, g, d] = await Promise.all([getAgents(), getGroups(), getDevices()]);
      setAgents(a);
      setGroups(g);
      setDevices(d);
    } catch {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    Promise.resolve().then(() => load('initial'));
  }, [load]);

  const openEdit = useCallback((agent: ManagerAgent | 'new') => {
    setEditing(agent);
    setForm(
      agent === 'new'
        ? { ...emptyForm }
        : {
            name: agent.name,
            email: agent.email,
            password: '',
            assigned_sessions: agent.assigned_sessions ?? [],
            group_id: agent.group_id ?? null,
            status: agent.status ?? 'active',
            max_active_chats: agent.max_active_chats ?? null,
          }
    );
  }, []);

  const save = useCallback(async () => {
    if (!form.name.trim() || !form.email.trim()) {
      Alert.alert(t('بيانات ناقصة'), t('الاسم والإيميل مطلوبين'));
      return;
    }
    if (editing === 'new' && !(form.password ?? '').trim()) {
      Alert.alert(t('بيانات ناقصة'), t('الباسورد مطلوب للعضو الجديد'));
      return;
    }
    setSaving(true);
    try {
      const payload: AgentPayload = {
        ...form,
        password: form.password?.trim() ? form.password : undefined,
        max_active_chats: form.max_active_chats || null,
      };
      if (editing === 'new') await createAgent(payload);
      else if (editing) await updateAgent(editing.id, payload);
      setEditing(null);
      load('refresh');
    } catch {
      Alert.alert(t('خطأ'), t('الحفظ فشل — اتأكد من البيانات (الإيميل ممكن يكون متاخد)'));
    } finally {
      setSaving(false);
    }
  }, [editing, form, load]);

  const doDelete = useCallback((agent: ManagerAgent) => {
    Alert.alert(t('حذف العضو'), tf('هتشيل {} خالص وترجع محادثاته للانتظار. متأكد؟', agent.name), [
      { text: t('إلغاء'), style: 'cancel' },
      {
        text: t('حذف'),
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteAgent(agent.id);
            load('refresh');
          } catch {
            Alert.alert(t('خطأ'), t('الحذف فشل'));
          }
        },
      },
    ]);
  }, [load]);

  const toggleSession = useCallback((id: number) => {
    setForm((f) => {
      const cur = f.assigned_sessions ?? [];
      return { ...f, assigned_sessions: cur.includes(id) ? cur.filter((s) => s !== id) : [...cur, id] };
    });
  }, []);

  const renderAgent = useCallback(({ item }: { item: ManagerAgent }) => (
    <View style={[dirStyles(baseStyles).card, dark && dirStyles(baseDl).card]}>
      <View style={[dirStyles(baseStyles).avatar, dark && dirStyles(baseDl).avatar]}>
        <Text style={dirStyles(baseStyles).avatarText}>{(item.name || t('؟')).slice(0, 2)}</Text>
      </View>
      <View style={dirStyles(baseStyles).cardBody}>
        <Text style={[dirStyles(baseStyles).agentName, dark && dirStyles(baseDl).agentName]} numberOfLines={1}>{item.name}</Text>
        <Text style={[dirStyles(baseStyles).agentMeta, dark && dirStyles(baseDl).agentMeta]} numberOfLines={1}>{item.email}</Text>
        <Text style={[dirStyles(baseStyles).agentMeta, dark && dirStyles(baseDl).agentMeta]} numberOfLines={1}>
          {item.group_name || t('من غير جروب')} • {item.active_chats ?? 0}/{item.max_active_chats ?? '∞'} {t('محادثة')}
          {item.status === 'inactive' ? t(' • موقوف') : ''}
        </Text>
      </View>
      <TouchableOpacity style={dirStyles(baseStyles).iconBtn} onPress={() => openEdit(item)} hitSlop={8}>
        <Ionicons name="create-outline" size={19} color={Colors.primary} />
      </TouchableOpacity>
      <TouchableOpacity style={dirStyles(baseStyles).iconBtn} onPress={() => doDelete(item)} hitSlop={8}>
        <Ionicons name="trash-outline" size={19} color="#DC2626" />
      </TouchableOpacity>
    </View>
  ), [openEdit, doDelete, dark,]);

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <ManagerHeader
        title={t('الموظفون')}
        sub={tf('{} عضو في الفريق', agents.length)}
        onBack={onBack}
        icon="people"
        iconColor="#93C5FD"
        right={
          <TouchableOpacity style={styles.addBtn} onPress={() => openEdit('new')} hitSlop={8}>
            <Ionicons name="add" size={24} color="#FFFFFF" />
          </TouchableOpacity>
        }
      />

      {loading ? (
        <LoadingCenter label={t('جاري تحميل الفريق...')} />
      ) : agents.length === 0 ? (
        <EmptyState icon="people-outline" title={t('مفيش موظفين لسه')} sub={t('اضغط + فوق عشان تضيف أول عضو')} />
      ) : (
        <FlatList
          data={agents}
          keyExtractor={(a) => String(a.id)}
          renderItem={renderAgent}
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} colors={[Colors.primary]} tintColor={Colors.primary} />}
        />
      )}

      <Modal visible={!!editing} transparent animationType="slide" onRequestClose={() => setEditing(null)}>
        <KeyboardSafeView style={styles.modalWrap}>
          <View style={[styles.modalCard, dark && dl.modalCard]}>
            <Text style={[styles.modalTitle, dark && dl.modalTitle]}>{editing === 'new' ? t('عضو جديد') : t('تعديل العضو')}</Text>
            <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 460 }}>
              <Text style={[styles.fieldLabel, dark && dl.fieldLabel]}>{t('الاسم')}</Text>
              <TextInput style={[styles.input, dark && dl.input]} value={form.name} onChangeText={(t) => setForm((f) => ({ ...f, name: t }))} placeholder={t('اسم الموظف')} textAlign={isRTL() ? 'right' : 'left'} />
              <Text style={[styles.fieldLabel, dark && dl.fieldLabel]}>{t('الإيميل')}</Text>
              <TextInput style={[styles.input, dark && dl.input]} value={form.email} onChangeText={(t) => setForm((f) => ({ ...f, email: t }))} placeholder="email@example.com" keyboardType="email-address" autoCapitalize="none" textAlign={isRTL() ? 'right' : 'left'} />
              <Text style={[styles.fieldLabel, dark && dl.fieldLabel]}>{editing === 'new' ? t('الباسورد') : t('باسورد جديد (اتركه فاضي لو مش هتغيره)')}</Text>
              <TextInput style={[styles.input, dark && dl.input]} value={form.password} onChangeText={(t) => setForm((f) => ({ ...f, password: t }))} placeholder="••••••" secureTextEntry textAlign={isRTL() ? 'right' : 'left'} />
              <Text style={[styles.fieldLabel, dark && dl.fieldLabel]}>{t('حد المحادثات المفتوحة')}</Text>
              <TextInput
                style={[styles.input, dark && dl.input]}
                value={form.max_active_chats != null ? String(form.max_active_chats) : ''}
                onChangeText={(t) => setForm((f) => ({ ...f, max_active_chats: t ? parseInt(t, 10) || null : null }))}
                placeholder={t('5 (الافتراضي)')}
                keyboardType="number-pad"
                textAlign={isRTL() ? 'right' : 'left'}
              />
              <Text style={[styles.fieldLabel, dark && dl.fieldLabel]}>{t('الجروب')}</Text>
              <View style={styles.chipsWrap}>
                <TouchableOpacity
                  style={[styles.chip, dark && dl.chip, form.group_id == null && styles.chipActive]}
                  onPress={() => setForm((f) => ({ ...f, group_id: null }))}
                >
                  <Text style={[styles.chipText, dark && dl.chipText, form.group_id == null && styles.chipTextActive]}>{t('من غير جروب')}</Text>
                </TouchableOpacity>
                {groups.map((g) => (
                  <TouchableOpacity
                    key={g.id}
                    style={[styles.chip, dark && dl.chip, form.group_id === g.id && styles.chipActive]}
                    onPress={() => setForm((f) => ({ ...f, group_id: g.id }))}
                  >
                    <Text style={[styles.chipText, dark && dl.chipText, form.group_id === g.id && styles.chipTextActive]}>{g.name}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={[styles.fieldLabel, dark && dl.fieldLabel]}>{t('الأجهزة المسموح بيها')}</Text>
              <View style={styles.chipsWrap}>
                {devices.map((d) => {
                  const on = (form.assigned_sessions ?? []).includes(d.id);
                  return (
                    <TouchableOpacity key={d.id} style={[styles.chip, dark && dl.chip, on && styles.chipActive]} onPress={() => toggleSession(d.id)}>
                      <Text style={[styles.chipText, dark && dl.chipText, on && styles.chipTextActive]}>
                        {d.device_name || d.phone_number || tf('جهاز {}', d.id)}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
                {devices.length === 0 ? <Text style={[styles.agentMeta, dark && dl.agentMeta]}>{t('مفيش أجهزة')}</Text> : null}
              </View>
              {editing !== 'new' && editing ? (
                <TouchableOpacity
                  style={[styles.chip, dark && dl.chip, form.status === 'inactive' && styles.chipDanger, { alignSelf: 'flex-end', marginTop: 10 }]}
                  onPress={() => setForm((f) => ({ ...f, status: f.status === 'inactive' ? 'active' : 'inactive' }))}
                >
                  <Text style={[styles.chipText, dark && dl.chipText, form.status === 'inactive' && { color: '#FFFFFF' }]}>
                    {form.status === 'inactive' ? t('موقوف — اضغط للتفعيل') : t('شغال — اضغط للإيقاف')}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </ScrollView>
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.saveBtn} disabled={saving} onPress={save}>
                <Text style={styles.saveBtnText}>{saving ? t('جاري الحفظ...') : t('حفظ')}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.cancelBtn, dark && dl.cancelBtn]} onPress={() => setEditing(null)}>
                <Text style={[styles.cancelBtnText, dark && dl.cancelBtnText]}>{t('إلغاء')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardSafeView>
      </Modal>
    </View>
  );
};

const baseStyles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  addBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listContent: { paddingHorizontal: 12, paddingTop: 12, paddingBottom: 24 },
  card: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#DBEAFE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 15, fontWeight: '800', color: '#1D4ED8' },
  cardBody: { flex: 1, gap: 2 },
  agentName: { fontSize: 15, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  agentMeta: { fontSize: 11.5, color: '#8696A0', textAlign: 'right' },
  iconBtn: { padding: 6 },
  modalWrap: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 18,
    gap: 4,
  },
  modalTitle: { fontSize: 17, fontWeight: '800', color: '#111B21', textAlign: 'right', marginBottom: 8 },
  fieldLabel: { fontSize: 12, fontWeight: '700', color: '#54656F', textAlign: 'right', marginTop: 10, marginBottom: 5 },
  input: {
    backgroundColor: '#F4F6F7',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#111B21',
  },
  chipsWrap: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 16,
    backgroundColor: '#F4F6F7',
    borderWidth: 1,
    borderColor: '#E2E8EA',
  },
  chipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  chipDanger: { backgroundColor: '#DC2626', borderColor: '#DC2626' },
  chipText: { fontSize: 12, fontWeight: '700', color: '#54656F' },
  chipTextActive: { color: '#FFFFFF' },
  modalActions: { flexDirection: 'row-reverse', gap: 10, marginTop: 14 },
  saveBtn: {
    flex: 1,
    backgroundColor: Colors.primary,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  saveBtnText: { color: '#FFFFFF', fontSize: 14.5, fontWeight: '800' },
  cancelBtn: {
    flex: 1,
    backgroundColor: '#F4F6F7',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  cancelBtnText: { color: '#54656F', fontSize: 14.5, fontWeight: '700' },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  card: { backgroundColor: ChatDark.surface },
  avatar: { backgroundColor: 'rgba(59,130,246,0.18)' },
  agentName: { color: ChatDark.text },
  agentMeta: { color: ChatDark.meta },
  modalCard: { backgroundColor: ChatDark.surface },
  modalTitle: { color: ChatDark.text },
  fieldLabel: { color: ChatDark.textSub },
  input: { backgroundColor: ChatDark.surfaceAlt, color: ChatDark.text },
  chip: { backgroundColor: ChatDark.surfaceAlt, borderColor: ChatDark.hairline },
  chipText: { color: ChatDark.textSub },
  cancelBtn: { backgroundColor: ChatDark.surfaceAlt },
  cancelBtnText: { color: ChatDark.textSub },
});
