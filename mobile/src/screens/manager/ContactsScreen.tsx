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
  CrmContact,
  createContact,
  deleteContact,
  getContacts,
  updateContact,
} from '../../services/managerService';
import { EmptyState, LoadingCenter, ManagerHeader } from './managerUi';
import { Colors, ChatDark} from '../../constants/theme';
import { dirStyles, isRTL, t, tf, useDirStyles } from '../../services/i18n';

interface ContactsScreenProps {
  onBack: () => void;
}

export const ContactsScreen: React.FC<ContactsScreenProps> = ({ onBack }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const [contacts, setContacts] = useState<CrmContact[]>([]);
  const dark = useDarkMode();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState<CrmContact | 'new' | null>(null);
  const [form, setForm] = useState({ name: '', phone: '', email: '', notes: '' });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (mode: 'initial' | 'refresh' | 'more' = 'initial', p = 1, query = search) => {
    if (mode === 'refresh') setRefreshing(true);
    else if (mode === 'initial') setLoading(true);
    try {
      const res = await getContacts({ q: query || undefined, page: p });
      setContacts((prev) => (mode === 'more' ? [...prev, ...res.contacts] : res.contacts));
      setPage(res.pagination?.current_page ?? 1);
      setLastPage(res.pagination?.last_page ?? 1);
    } catch {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [search]);

  useEffect(() => {
    Promise.resolve().then(() => load('initial'));
  }, [load]);

  const openEdit = useCallback((c: CrmContact | 'new') => {
    setEditing(c);
    setForm(c === 'new'
      ? { name: '', phone: '', email: '', notes: '' }
      : { name: c.name, phone: c.phone, email: c.email ?? '', notes: c.notes ?? '' });
  }, []);

  const save = useCallback(async () => {
    if (!form.name.trim() || !form.phone.trim()) {
      Alert.alert(t('بيانات ناقصة'), t('الاسم والتليفون مطلوبين'));
      return;
    }
    setSaving(true);
    try {
      const payload = { name: form.name.trim(), phone: form.phone.trim(), email: form.email.trim() || undefined, notes: form.notes.trim() || undefined };
      if (editing === 'new') await createContact(payload);
      else if (editing) await updateContact(editing.id, payload);
      setEditing(null);
      load('refresh');
    } catch {
      Alert.alert(t('خطأ'), t('الحفظ فشل'));
    } finally {
      setSaving(false);
    }
  }, [editing, form, load]);

  const doDelete = useCallback((c: CrmContact) => {
    Alert.alert(t('حذف جهة الاتصال'), tf('هتشيل {} من الدليل. متأكد؟', c.name), [
      { text: t('إلغاء'), style: 'cancel' },
      {
        text: t('حذف'),
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteContact(c.id);
            load('refresh');
          } catch {
            Alert.alert(t('خطأ'), t('الحذف فشل'));
          }
        },
      },
    ]);
  }, [load]);

  const renderContact = useCallback(({ item }: { item: CrmContact }) => (
    <View style={[dirStyles(baseStyles).card, dark && dirStyles(baseDl).card]}>
      <View style={[dirStyles(baseStyles).avatar, dark && dirStyles(baseDl).avatar]}>
        <Text style={dirStyles(baseStyles).avatarText}>{(item.name || t('؟')).slice(0, 2)}</Text>
      </View>
      <View style={dirStyles(baseStyles).cardBody}>
        <Text style={[dirStyles(baseStyles).contactName, dark && dirStyles(baseDl).contactName]} numberOfLines={1}>{item.name}</Text>
        <Text style={[dirStyles(baseStyles).contactMeta, dark && dirStyles(baseDl).contactMeta]} numberOfLines={1}>
          +{item.phone}{item.email ? ` • ${item.email}` : ''}
        </Text>
        {item.notes ? <Text style={[dirStyles(baseStyles).contactMeta, dark && dirStyles(baseDl).contactMeta]} numberOfLines={1}>{item.notes}</Text> : null}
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
        title={t('جهات الاتصال')}
        sub={t('دليل العملاء — الأسماء بتظهر على المحادثات')}
        onBack={onBack}
        icon="book"
        iconColor="#FDA4AF"
        right={
          <TouchableOpacity style={styles.addBtn} onPress={() => openEdit('new')} hitSlop={8}>
            <Ionicons name="add" size={24} color="#FFFFFF" />
          </TouchableOpacity>
        }
      />

      <View style={styles.searchWrap}>
        <TextInput
          style={[styles.searchInput, dark && dl.searchInput]}
          value={search}
          onChangeText={setSearch}
          onSubmitEditing={() => load('initial')}
          placeholder={t('دوّر بالاسم أو الرقم')}
          textAlign={isRTL() ? 'right' : 'left'}
          returnKeyType="search"
        />
        <TouchableOpacity style={styles.searchBtn} onPress={() => load('initial')}>
          <Ionicons name="search" size={18} color="#FFFFFF" />
        </TouchableOpacity>
      </View>

      {loading ? (
        <LoadingCenter label={t('جاري تحميل الدليل...')} />
      ) : contacts.length === 0 ? (
        <EmptyState icon="book-outline" title={t('الدليل فاضي')} sub={search ? t('مفيش نتايج للبحث ده') : t('اضغط + فوق عشان تضيف أول جهة اتصال')} />
      ) : (
        <FlatList
          data={contacts}
          keyExtractor={(c) => String(c.id)}
          renderItem={renderContact}
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          onEndReached={() => page < lastPage && load('more', page + 1)}
          onEndReachedThreshold={0.4}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} colors={[Colors.primary]} tintColor={Colors.primary} />}
        />
      )}

      <Modal visible={!!editing} transparent animationType="slide" onRequestClose={() => setEditing(null)}>
        <View style={styles.modalWrap}>
          <View style={[styles.modalCard, dark && dl.modalCard]}>
            <Text style={[styles.modalTitle, dark && dl.modalTitle]}>{editing === 'new' ? t('جهة اتصال جديدة') : t('تعديل جهة الاتصال')}</Text>
            <TextInput style={[styles.input, dark && dl.input]} value={form.name} onChangeText={(t) => setForm((f) => ({ ...f, name: t }))} placeholder={t('الاسم')} textAlign={isRTL() ? 'right' : 'left'} />
            <TextInput style={[styles.input, dark && dl.input]} value={form.phone} onChangeText={(t) => setForm((f) => ({ ...f, phone: t }))} placeholder={t('رقم التليفون (بكود الدولة)')} keyboardType="phone-pad" textAlign={isRTL() ? 'right' : 'left'} />
            <TextInput style={[styles.input, dark && dl.input]} value={form.email} onChangeText={(t) => setForm((f) => ({ ...f, email: t }))} placeholder={t('الإيميل (اختياري)')} keyboardType="email-address" autoCapitalize="none" textAlign={isRTL() ? 'right' : 'left'} />
            <TextInput style={[styles.input, dark && dl.input, styles.multiline]} value={form.notes} onChangeText={(t) => setForm((f) => ({ ...f, notes: t }))} placeholder={t('ملاحظات (اختياري)')} multiline textAlign={isRTL() ? 'right' : 'left'} />
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.saveBtn} disabled={saving} onPress={save}>
                <Text style={styles.saveBtnText}>{saving ? t('جاري الحفظ...') : t('حفظ')}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.cancelBtn, dark && dl.cancelBtn]} onPress={() => setEditing(null)}>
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
  searchWrap: { flexDirection: 'row-reverse', gap: 8, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 10 },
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
    backgroundColor: '#FFE4E6',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 15, fontWeight: '800', color: '#9F1239' },
  cardBody: { flex: 1, gap: 2 },
  contactName: { fontSize: 15, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  contactMeta: { fontSize: 11.5, color: '#8696A0', textAlign: 'right' },
  iconBtn: { padding: 6 },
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
  multiline: { minHeight: 70, textAlignVertical: 'top' },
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
  avatar: { backgroundColor: 'rgba(239,68,68,0.16)' },
  contactName: { color: ChatDark.text },
  contactMeta: { color: ChatDark.meta },
  modalCard: { backgroundColor: ChatDark.surface },
  modalTitle: { color: ChatDark.text },
  input: { backgroundColor: ChatDark.surfaceAlt, color: ChatDark.text },
  cancelBtn: { backgroundColor: ChatDark.surfaceAlt },
  cancelBtnText: { color: ChatDark.textSub },
});
