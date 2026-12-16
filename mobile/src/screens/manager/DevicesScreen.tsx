import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import {
  Alert,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  ManagerDevice,
  deleteDevice,
  disconnectDevice,
  getDevices,
  reconnectDevice,
  syncDeviceHistory,
  updateDevice,
} from '../../services/managerService';
import { EmptyState, LoadingCenter, ManagerHeader, formatDayTime } from './managerUi';
import { DeviceLinkScreen } from './DeviceLinkScreen';
import { Colors, ChatDark} from '../../constants/theme';

interface DevicesScreenProps {
  onBack: () => void;
}

const statusMeta = (s: string): { label: string; color: string; icon: 'checkmark-circle' | 'alert-circle' | 'time' } => {
  if (s === 'connected') return { label: 'متصل', color: '#059669', icon: 'checkmark-circle' };
  if (s === 'connecting' || s === 'qr') return { label: 'بيحاول يتصل', color: '#D97706', icon: 'time' };
  return { label: 'مقطوع', color: '#DC2626', icon: 'alert-circle' };
};

export const DevicesScreen: React.FC<DevicesScreenProps> = ({ onBack }) => {
  const [devices, setDevices] = useState<ManagerDevice[]>([]);
  const dark = useDarkMode();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [linking, setLinking] = useState(false);

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    if (mode === 'refresh') setRefreshing(true);
    else setLoading(true);
    try {
      setDevices(await getDevices());
    } catch {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    Promise.resolve().then(() => load('initial'));
  }, [load]);

  const act = useCallback(async (id: number, fn: () => Promise<unknown>, failMsg: string) => {
    setBusyId(id);
    try {
      await fn();
      load('refresh');
    } catch {
      Alert.alert('خطأ', failMsg);
    } finally {
      setBusyId(null);
    }
  }, [load]);

  const doDelete = useCallback((d: ManagerDevice) => {
    Alert.alert('حذف الجهاز', `هتفصل وتحذف ${d.device_name || d.phone_number || 'الجهاز'} خالص. متأكد؟`, [
      { text: 'إلغاء', style: 'cancel' },
      { text: 'حذف', style: 'destructive', onPress: () => act(d.id, () => deleteDevice(d.id), 'الحذف فشل') },
    ]);
  }, [act]);

  const saveRename = useCallback(() => {
    if (renamingId == null) return;
    const id = renamingId;
    const name = renameText.trim();
    setRenamingId(null);
    if (name) act(id, () => updateDevice(id, { device_name: name }), 'تغيير الاسم فشل');
  }, [renamingId, renameText, act]);

  const renderDevice = useCallback(({ item }: { item: ManagerDevice }) => {
    const meta = statusMeta(item.status);
    const busy = busyId === item.id;
    return (
      <View style={[styles.card, dark && dl.card]}>
        <View style={styles.cardHead}>
          <View style={[styles.iconWrap, { backgroundColor: meta.color + '1A' }]}>
            <Ionicons name={meta.icon} size={22} color={meta.color} />
          </View>
          <View style={styles.cardBody}>
            <Text style={[styles.deviceName, dark && dl.deviceName]} numberOfLines={1}>{item.device_name || 'جهاز واتساب'}</Text>
            <Text style={[styles.deviceMeta, dark && dl.deviceMeta]} numberOfLines={1}>
              {item.phone_number ? `+${item.phone_number}` : '—'} • <Text style={{ color: meta.color }}>{meta.label}</Text>
            </Text>
            <Text style={[styles.deviceMeta, dark && dl.deviceMeta]} numberOfLines={1}>
              {item.last_activity_at ? `آخر نشاط ${formatDayTime(item.last_activity_at)}` : 'مفيش نشاط'}
            </Text>
          </View>
        </View>

        {renamingId === item.id ? (
          <View style={styles.renameRow}>
            <TextInput
              style={[styles.renameInput, dark && dl.renameInput]}
              value={renameText}
              onChangeText={setRenameText}
              placeholder="اسم الجهاز"
              textAlign="right"
              autoFocus
              onSubmitEditing={saveRename}
            />
            <TouchableOpacity style={styles.renameSave} onPress={saveRename}>
              <Text style={styles.renameSaveText}>حفظ</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        <View style={[styles.actionsRow, dark && dl.actionsRow]}>
          <TouchableOpacity style={[styles.action, dark && dl.action]} disabled={busy} onPress={() => act(item.id, () => reconnectDevice(item.id), 'إعادة الاتصال فشلت')}>
            <Ionicons name="refresh" size={14} color={Colors.primaryDark} />
            <Text style={styles.actionText}>إعادة اتصال</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.action, dark && dl.action]} disabled={busy} onPress={() => act(item.id, () => syncDeviceHistory(item.id), 'المزامنة فشلت')}>
            <Ionicons name="sync" size={14} color={Colors.primaryDark} />
            <Text style={styles.actionText}>مزامنة</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.action, dark && dl.action]} disabled={busy} onPress={() => { setRenamingId(item.id); setRenameText(item.device_name || ''); }}>
            <Ionicons name="create-outline" size={14} color={Colors.primaryDark} />
            <Text style={styles.actionText}>إعادة تسمية</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.action, dark && dl.action]} disabled={busy} onPress={() => act(item.id, () => disconnectDevice(item.id), 'الفصل فشل')}>
            <Ionicons name="power" size={14} color="#D97706" />
            <Text style={[styles.actionText, { color: '#B45309' }]}>فصل</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.action, dark && dl.action]} disabled={busy} onPress={() => doDelete(item)}>
            <Ionicons name="trash-outline" size={14} color="#DC2626" />
            <Text style={[styles.actionText, { color: '#DC2626' }]}>حذف</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }, [busyId, renamingId, renameText, act, doDelete, saveRename, dark]);

  if (linking) return <DeviceLinkScreen onBack={() => { setLinking(false); void load('refresh'); }} />;

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <ManagerHeader
        title="أجهزة الواتساب"
        sub={`${devices.filter((d) => d.status === 'connected').length} متصل من ${devices.length}`}
        onBack={onBack}
        icon="phone-portrait"
        iconColor="#6EE7B7"
        right={
          <TouchableOpacity onPress={() => setLinking(true)} hitSlop={8} style={styles.addBtn}>
            <Ionicons name="add" size={26} color="#FFF" />
          </TouchableOpacity>
        }
      />
      {loading ? (
        <LoadingCenter label="جاري تحميل الأجهزة..." />
      ) : devices.length === 0 ? (
        <EmptyState icon="phone-portrait-outline" title="مفيش أجهزة" sub="اضغط + لربط أول جهاز واتساب" />
      ) : (
        <FlatList
          data={devices}
          keyExtractor={(d) => String(d.id)}
          renderItem={renderDevice}
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={() => <View style={{ height: 10 }} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} colors={[Colors.primary]} tintColor={Colors.primary} />}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  listContent: { paddingHorizontal: 12, paddingTop: 12, paddingBottom: 24 },
  addBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  cardHead: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10 },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBody: { flex: 1, gap: 2 },
  deviceName: { fontSize: 15, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  deviceMeta: { fontSize: 11.5, color: '#8696A0', textAlign: 'right' },
  renameRow: { flexDirection: 'row-reverse', gap: 8 },
  renameInput: {
    flex: 1,
    backgroundColor: '#F4F6F7',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13.5,
    color: '#111B21',
  },
  renameSave: {
    backgroundColor: Colors.primary,
    borderRadius: 10,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  renameSaveText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  actionsRow: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E9EDEF',
    paddingTop: 10,
  },
  action: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#F4F6F7',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  actionText: { fontSize: 11.5, fontWeight: '700', color: Colors.primaryDark },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const dl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  card: { backgroundColor: ChatDark.surface },
  deviceName: { color: ChatDark.text },
  deviceMeta: { color: ChatDark.meta },
  renameInput: { backgroundColor: ChatDark.surfaceAlt, color: ChatDark.text },
  actionsRow: { borderTopColor: ChatDark.hairline },
  action: { backgroundColor: ChatDark.surfaceAlt },
});
