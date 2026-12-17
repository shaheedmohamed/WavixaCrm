import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import {
  Alert,
  FlatList,
  Modal,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  AdminCustomer,
  AdminOverview,
  adminCreateCustomer,
  adminCustomers,
  adminOverview,
} from '../../services/managerService';
import { EmptyState, LoadingCenter, ManagerHeader, StatChip, formatDayTime } from './managerUi';
import { Colors, ChatDark} from '../../constants/theme';
import { dirStyles, isRTL, t, useDirStyles } from '../../services/i18n';

interface AdminConsoleScreenProps {
  onBack: () => void;
}

export const AdminConsoleScreen: React.FC<AdminConsoleScreenProps> = ({ onBack }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const dark = useDarkMode();
  const [customers, setCustomers] = useState<AdminCustomer[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial', q = search) => {
    if (mode === 'refresh') setRefreshing(true);
    else setLoading(true);
    try {
      const [o, c] = await Promise.all([adminOverview(), adminCustomers({ q: q || undefined })]);
      setOverview(o);
      setCustomers(c.customers);
    } catch {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [search]);

  useEffect(() => {
    Promise.resolve().then(() => load('initial', ''));
  }, [load]);

  const doCreate = useCallback(async () => {
    if (!form.name.trim() || !form.email.trim() || !form.password.trim()) {
      Alert.alert(t('بيانات ناقصة'), t('الاسم والإيميل والباسورد مطلوبين'));
      return;
    }
    setSaving(true);
    try {
      await adminCreateCustomer({ name: form.name.trim(), email: form.email.trim(), password: form.password });
      setAdding(false);
      setForm({ name: '', email: '', password: '' });
      load('refresh');
    } catch {
      Alert.alert(t('خطأ'), t('إنشاء العميل فشل — الإيميل ممكن يكون متاخد'));
    } finally {
      setSaving(false);
    }
  }, [form, load]);

  const renderCustomer = useCallback(({ item }: { item: AdminCustomer }) => (
    <View style={[dirStyles(baseStyles).card, dark && dirStyles(baseDl).card]}>
      <View style={[dirStyles(baseStyles).avatar, dark && dirStyles(baseDl).avatar]}>
        <Text style={dirStyles(baseStyles).avatarText}>{(item.name || t('؟')).slice(0, 2)}</Text>
      </View>
      <View style={dirStyles(baseStyles).cardBody}>
        <Text style={[dirStyles(baseStyles).customerName, dark && dirStyles(baseDl).customerName]} numberOfLines={1}>{item.name}</Text>
        <Text style={[dirStyles(baseStyles).customerMeta, dark && dirStyles(baseDl).customerMeta]} numberOfLines={1}>{item.email}</Text>
        <Text style={[dirStyles(baseStyles).customerMeta, dark && dirStyles(baseDl).customerMeta]} numberOfLines={1}>
          {item.conversations_count ?? 0} {t('محادثة •')} {item.devices_count ?? 0} {t('جهاز •')} {item.agents_count ?? 0} {t('موظف')}
        </Text>
      </View>
      <Text style={[dirStyles(baseStyles).customerDate, dark && dirStyles(baseDl).customerDate]}>{item.created_at ? formatDayTime(item.created_at) : ''}</Text>
    </View>
  ), [dark,]);

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <ManagerHeader
        title={t('كونسول المنصة')}
        sub={t('نظرة كاملة على كل العملاء')}
        onBack={onBack}
        icon="grid"
        iconColor="#FDBA74"
        right={
          <TouchableOpacity style={styles.addBtn} onPress={() => setAdding(true)} hitSlop={8}>
            <Ionicons name="add" size={24} color="#FFFFFF" />
          </TouchableOpacity>
        }
      />

      {overview ? (
        <View style={styles.statsRow}>
          <StatChip label={t('عملاء')} value={overview.customers} color={Colors.primary} />
          <StatChip label={t('موظفين')} value={overview.agents} />
          <StatChip label={t('محادثات')} value={overview.conversations} color="#1D4ED8" />
          <StatChip label={t('أجهزة')} value={overview.devices ?? 0} />
          <StatChip label={t('رسايل اليوم')} value={overview.messages_today ?? 0} color="#7C3AED" />
        </View>
      ) : null}

      <View style={styles.searchWrap}>
        <TextInput
          style={[styles.searchInput, dark && dl.searchInput]}
          value={search}
          onChangeText={setSearch}
          onSubmitEditing={() => load('initial')}
          placeholder={t('دوّر على عميل بالاسم أو الإيميل')}
          textAlign={isRTL() ? 'right' : 'left'}
          returnKeyType="search"
        />
        <TouchableOpacity style={styles.searchBtn} onPress={() => load('initial')}>
          <Ionicons name="search" size={18} color="#FFFFFF" />
        </TouchableOpacity>
      </View>

      {loading ? (
        <LoadingCenter label={t('جاري تحميل العملاء...')} />
      ) : customers.length === 0 ? (
        <EmptyState icon="business-outline" title={t('مفيش عملاء')} sub={search ? t('مفيش نتايج للبحث ده') : t('اضغط + فوق عشان تضيف أول عميل')} />
      ) : (
        <FlatList
          data={customers}
          keyExtractor={(c) => String(c.id)}
          renderItem={renderCustomer}
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} colors={[Colors.primary]} tintColor={Colors.primary} />}
        />
      )}

      <Modal visible={adding} transparent animationType="slide" onRequestClose={() => setAdding(false)}>
        <View style={styles.modalWrap}>
          <View style={[styles.modalCard, dark && dl.modalCard]}>
            <Text style={[styles.modalTitle, dark && dl.modalTitle]}>{t('عميل جديد')}</Text>
            <TextInput style={[styles.input, dark && dl.input]} value={form.name} onChangeText={(t) => setForm((f) => ({ ...f, name: t }))} placeholder={t('اسم العميل / الشركة')} textAlign={isRTL() ? 'right' : 'left'} />
            <TextInput style={[styles.input, dark && dl.input]} value={form.email} onChangeText={(t) => setForm((f) => ({ ...f, email: t }))} placeholder={t('الإيميل')} keyboardType="email-address" autoCapitalize="none" textAlign={isRTL() ? 'right' : 'left'} />
            <TextInput style={[styles.input, dark && dl.input]} value={form.password} onChangeText={(t) => setForm((f) => ({ ...f, password: t }))} placeholder={t('الباسورد')} secureTextEntry textAlign={isRTL() ? 'right' : 'left'} />
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.saveBtn} disabled={saving} onPress={doCreate}>
                <Text style={styles.saveBtnText}>{saving ? t('جاري الإنشاء...') : t('إنشاء')}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.cancelBtn, dark && dl.cancelBtn]} onPress={() => setAdding(false)}>
                <Text style={[styles.cancelBtnText, dark && dl.cancelBtnText]}>{t('إلغاء')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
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
  statsRow: { flexDirection: 'row-reverse', gap: 6, paddingHorizontal: 14, paddingTop: 12 },
  searchWrap: { flexDirection: 'row-reverse', gap: 8, paddingHorizontal: 14, paddingVertical: 10 },
  searchInput: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13.5,
    color: '#111B21',
    borderWidth: 1,
    borderColor: '#E2E8EA',
  },
  searchBtn: {
    backgroundColor: Colors.primary,
    borderRadius: 10,
    width: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listContent: { paddingHorizontal: 12, paddingBottom: 24 },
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
    backgroundColor: '#FFEDD5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 15, fontWeight: '800', color: '#7C2D12' },
  cardBody: { flex: 1, gap: 2 },
  customerName: { fontSize: 15, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  customerMeta: { fontSize: 11.5, color: '#8696A0', textAlign: 'right' },
  customerDate: { fontSize: 10.5, color: '#8696A0' },
  modalWrap: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 18,
    gap: 10,
  },
  modalTitle: { fontSize: 17, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  input: {
    backgroundColor: '#F4F6F7',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 14,
    color: '#111B21',
  },
  modalActions: { flexDirection: 'row-reverse', gap: 10, marginTop: 6 },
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
  searchInput: { backgroundColor: ChatDark.surface, color: ChatDark.text, borderColor: ChatDark.hairline },
  card: { backgroundColor: ChatDark.surface },
  avatar: { backgroundColor: 'rgba(245,158,11,0.16)' },
  customerName: { color: ChatDark.text },
  customerMeta: { color: ChatDark.meta },
  customerDate: { color: ChatDark.meta },
  modalCard: { backgroundColor: ChatDark.surface },
  modalTitle: { color: ChatDark.text },
  input: { backgroundColor: ChatDark.surfaceAlt, color: ChatDark.text },
  cancelBtn: { backgroundColor: ChatDark.surfaceAlt },
  cancelBtnText: { color: ChatDark.textSub },
});
