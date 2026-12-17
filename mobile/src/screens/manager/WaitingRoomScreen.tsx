import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import {
  Alert,
  FlatList,
  Modal,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  ManagerAgent,
  assignConversation,
  getAgents,
  getWaitingConversations,
} from '../../services/managerService';
import { chatService } from '../../services/chatService';
import { SwipeableConversationRow } from '../../components/SwipeableConversationRow';
import { Conversation } from '../../types/crm';
import { EmptyState, LoadingCenter, ManagerHeader, formatDayTime } from './managerUi';
import { Colors, ChatDark} from '../../constants/theme';
import { dirStyles, t, tf, useDirStyles } from '../../services/i18n';

interface WaitingRoomScreenProps {
  onBack: () => void;
  onOpenConversation?: (conversation: Conversation) => void;
}

const waitMinutes = (iso?: string | null): number =>
  iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000)) : 0;

const waitMeta = (mins: number): { label: string; color: string; bg: string } => {
  const label = mins < 60 ? tf('{} د', mins) : mins < 1440 ? tf('{} س', Math.floor(mins / 60)) : tf('{} يوم', Math.floor(mins / 1440));
  if (mins >= 30) return { label, color: '#B91C1C', bg: '#FEE2E2' };
  if (mins >= 10) return { label, color: '#B45309', bg: '#FEF3C7' };
  return { label, color: '#047857', bg: '#D1FAE5' };
};

/** Time-window tabs — 24h is the hard cap; nothing older ever shows. */
const winTabs = () => 
  [{ label: t('٢٤ ساعة'), minutes: 1440 },
  { label: t('١٢ ساعة'), minutes: 720 },
  { label: t('٤ ساعات'), minutes: 240 },
  { label: t('ساعة'), minutes: 60 },
];

export const WaitingRoomScreen: React.FC<WaitingRoomScreenProps> = ({ onBack, onOpenConversation }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const [rows, setRows] = useState<Conversation[]>([]);
  const dark = useDarkMode();
  const [agents, setAgents] = useState<ManagerAgent[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pickFor, setPickFor] = useState<Conversation | null>(null);
  const [distributing, setDistributing] = useState(false);
  const [windowMin, setWindowMin] = useState(winTabs()[0].minutes);

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    if (mode === 'refresh') setRefreshing(true);
    else setLoading(true);
    try {
      const [w, a] = await Promise.all([getWaitingConversations(), getAgents()]);
      setRows(
        w.slice().sort((x, y) =>
          (x.last_message_at ? new Date(x.last_message_at).getTime() : 0) -
          (y.last_message_at ? new Date(y.last_message_at).getTime() : 0)
        )
      );
      setAgents(a);
    } catch {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    Promise.resolve().then(() => load('initial'));
  }, [load]);

  /** 24h hard cap + active window tab — computed once here so the count,
   *  the list, and the auto-distribute pool all agree. */
  const filtered = useMemo(
    () => rows.filter((r) => waitMinutes(r.last_message_at) <= windowMin),
    [rows, windowMin],
  );
  const unassignedCount = useMemo(() => filtered.filter((r) => !r.assigned_agent_id).length, [filtered]);

  /** Swipe-away resolve — removes the chat from the waiting room entirely. */
  const doResolve = useCallback(async (conv: Conversation) => {
    setRows((prev) => prev.filter((r) => r.id !== conv.id));
    try {
      await chatService.resolveConversation(conv.id);
    } catch {
      Alert.alert(t('خطأ'), t('الإنهاء فشل — المحادثة رجعت للقايمة'));
      setRows((prev) => (prev.some((r) => r.id === conv.id) ? prev : [...prev, conv]));
    }
  }, []);

  const doAssign = useCallback(async (agentId: number | null) => {
    if (!pickFor) return;
    const conv = pickFor;
    setPickFor(null);
    try {
      await assignConversation(conv.id, agentId);
      load('refresh');
    } catch {
      Alert.alert(t('خطأ'), t('الإسناد فشل — الموظف ممكن يكون وصل للحد الأقصى'));
    }
  }, [pickFor, load]);

  /** Auto-distribute: hand every unassigned waiting chat to the least-loaded
   *  non-full agent, sequential so caps stay honest. */
  const autoDistribute = useCallback(() => {
    const pool = filtered.filter((r) => !r.assigned_agent_id);
    if (pool.length === 0) return;
    Alert.alert(t('توزيع تلقائي'), tf('هيتم توزيع {} محادثة غير مسندة على الفريق حسب الحمل. كمّل؟', pool.length), [
      { text: t('إلغاء'), style: 'cancel' },
      {
        text: t('وزّع'),
        onPress: async () => {
          setDistributing(true);
          try {
            // Live copy of load per agent — updated as we assign so the next
            // pick stays the least-loaded.
            const loadMap = new Map<number, number>();
            agents.forEach((a) => loadMap.set(a.id, a.active_chats ?? 0));
            let assigned = 0;
            for (const conv of pool) {
              const candidate = agents
                .filter((a) => a.status !== 'inactive')
                .filter((a) => {
                  const cap = a.max_active_chats ?? 5;
                  return (loadMap.get(a.id) ?? 0) < cap;
                })
                .sort((a, b) => (loadMap.get(a.id) ?? 0) / (a.max_active_chats ?? 5) - (loadMap.get(b.id) ?? 0) / (b.max_active_chats ?? 5))[0];
              if (!candidate) break;
              try {
                await assignConversation(conv.id, candidate.id);
                loadMap.set(candidate.id, (loadMap.get(candidate.id) ?? 0) + 1);
                assigned++;
              } catch {}
            }
            Alert.alert(t('تم'), tf('اتوزعت {} من {} محادثة{}', assigned, pool.length, assigned < pool.length ? t(' — الباقي الفريق مليان') : ''));
            load('refresh');
          } finally {
            setDistributing(false);
          }
        },
      },
    ]);
  }, [filtered, agents, load]);

  const renderRow = useCallback(({ item }: { item: Conversation }) => {
    const mins = waitMinutes(item.last_message_at);
    const meta = waitMeta(mins);
    const holder = item.assigned_agent?.name;
    const resolveAction = {
      key: 'resolve',
      label: t('إنهاء'),
      icon: 'checkmark-done',
      color: '#FFFFFF',
      bg: '#059669',
      onPress: () => {
        void doResolve(item);
      },
    };
    return (
      <SwipeableConversationRow leftActions={[resolveAction]} rightActions={[resolveAction]}>
      <View style={[dirStyles(baseStyles).card, dark && dirStyles(baseDl).card]}>
        <TouchableOpacity style={dirStyles(baseStyles).cardMain} activeOpacity={0.7} onPress={() => onOpenConversation?.(item)}>
          <View style={dirStyles(baseStyles).rowHead}>
            <Text style={[dirStyles(baseStyles).convTitle, dark && dirStyles(baseDl).convTitle]} numberOfLines={1}>
              {item.contact_name || (item.contact_phone ? `+${item.contact_phone}` : t('محادثة'))}
              {item.is_group ? t('  (مجموعة)') : ''}
            </Text>
            <View style={[dirStyles(baseStyles).waitChip, { backgroundColor: meta.bg }]}>
              <Ionicons name="time" size={11} color={meta.color} />
              <Text style={[dirStyles(baseStyles).waitChipText, { color: meta.color }]}>{meta.label}</Text>
            </View>
          </View>
          <Text style={[dirStyles(baseStyles).convSub, dark && dirStyles(baseDl).convSub]} numberOfLines={1}>{item.last_message || ''}</Text>
          <Text style={[dirStyles(baseStyles).convMeta, dark && dirStyles(baseDl).convMeta]} numberOfLines={1}>
            {holder ? tf('مع {}', holder) : t('غير مسندة')}
            {item.unread_count ? tf(' • {} غير مقروء', item.unread_count) : ''}
            {item.last_message_at ? ` • ${formatDayTime(item.last_message_at)}` : ''}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity style={dirStyles(baseStyles).assignBtn} onPress={() => setPickFor(item)} hitSlop={6}>
          <Ionicons name="person-add" size={14} color="#FFFFFF" />
          <Text style={dirStyles(baseStyles).assignBtnText}>{holder ? t('نقل') : t('إسناد')}</Text>
        </TouchableOpacity>
      </View>
      </SwipeableConversationRow>
    );
  }, [onOpenConversation, doResolve, dark,]);

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <ManagerHeader
        title={t('صالة الانتظار')}
        sub={filtered.length ? tf('{} محادثة مستنية رد', filtered.length) : t('مفيش حد مستني')}
        onBack={onBack}
        icon="hourglass"
        iconColor="#FCA5A5"
      />

      <View style={styles.tabsRow}>
        {winTabs().map((t) => {
          const active = t.minutes === windowMin;
          return (
            <TouchableOpacity
              key={t.minutes}
              style={[styles.tabChip, dark && dl.tabChip, active && styles.tabChipActive]}
              onPress={() => setWindowMin(t.minutes)}
              hitSlop={4}
            >
              <Text style={[styles.tabChipText, dark && dl.tabChipText, active && styles.tabChipTextActive]}>{t.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {unassignedCount > 0 ? (
        <TouchableOpacity style={styles.distributeBar} disabled={distributing} onPress={autoDistribute}>
          <Ionicons name="git-network" size={18} color="#FFFFFF" />
          <Text style={styles.distributeText}>
            {distributing ? t('جاري التوزيع...') : tf('وزّع {} محادثة غير مسندة تلقائيًا', unassignedCount)}
          </Text>
        </TouchableOpacity>
      ) : null}

      {loading ? (
        <LoadingCenter label={t('جاري تحميل صالة الانتظار...')} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon="checkmark-done"
          title={rows.length === 0 ? t('مفيش حد مستني') : t('مفيش حاجة في الفترة دي')}
          sub={rows.length === 0 ? t('كل العملاء مردود عليهم — شغل مظبوط') : t('جرّب فترة أوسع من التابات فوق')}
        />
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(r) => String(r.id)}
          renderItem={renderRow}
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} colors={[Colors.primary]} tintColor={Colors.primary} />}
        />
      )}

      <Modal visible={!!pickFor} transparent animationType="fade" onRequestClose={() => setPickFor(null)}>
        <View style={styles.modalWrap}>
          <View style={[styles.modalCard, dark && dl.modalCard]}>
            <Text style={[styles.modalTitle, dark && dl.modalTitle]}>{pickFor?.assigned_agent_id ? t('نقل المحادثة لـ') : t('إسناد المحادثة لـ')}</Text>
            <FlatList
              data={agents}
              keyExtractor={(a) => String(a.id)}
              style={{ maxHeight: 320 }}
              renderItem={({ item: a }) => (
                <TouchableOpacity style={styles.agentRow} onPress={() => doAssign(a.id)}>
                  <View style={styles.agentAvatar}>
                    <Text style={styles.agentAvatarText}>{(a.name || t('؟')).slice(0, 2)}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.agentName, dark && dl.agentName]}>{a.name}</Text>
                    <Text style={[styles.agentMeta, dark && dl.agentMeta]}>
                      {a.active_chats ?? 0}/{a.max_active_chats ?? '∞'} {t('محادثة')}{a.is_full ? t(' — ممتلئ') : ''}
                    </Text>
                  </View>
                  {a.is_full ? <Ionicons name="alert-circle" size={16} color="#DC2626" /> : null}
                </TouchableOpacity>
              )}
            />
            {pickFor?.assigned_agent_id ? (
              <TouchableOpacity style={[styles.unassignBtn, dark && dl.unassignBtn]} onPress={() => doAssign(null)}>
                <Text style={styles.unassignText}>{t('إرجاع للانتظار (إلغاء الإسناد)')}</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity style={[styles.modalCancel, dark && dl.modalCancel]} onPress={() => setPickFor(null)}>
              <Text style={[styles.modalCancelText, dark && dl.modalCancelText]}>{t('إلغاء')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const baseStyles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  distributeBar: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Colors.primary,
    marginHorizontal: 14,
    marginTop: 12,
    borderRadius: 12,
    paddingVertical: 11,
  },
  distributeText: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '800' },
  tabsRow: {
    flexDirection: 'row-reverse',
    gap: 8,
    paddingHorizontal: 14,
    paddingTop: 12,
  },
  tabChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 16,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E1E6E8',
  },
  tabChipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  tabChipText: { fontSize: 12.5, fontWeight: '700', color: '#54656F' },
  tabChipTextActive: { color: '#FFFFFF' },
  listContent: { paddingHorizontal: 12, paddingTop: 12, paddingBottom: 24 },
  card: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 12,
    gap: 8,
  },
  cardMain: { flex: 1, gap: 3 },
  rowHead: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  convTitle: { flex: 1, fontSize: 14.5, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  waitChip: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 3,
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  waitChipText: { fontSize: 10.5, fontWeight: '800' },
  convSub: { fontSize: 12, color: '#54656F', textAlign: 'right' },
  convMeta: { fontSize: 10.5, color: '#8696A0', textAlign: 'right' },
  assignBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    backgroundColor: Colors.primary,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  assignBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  modalWrap: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', paddingHorizontal: 28 },
  modalCard: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 16, gap: 8 },
  modalTitle: { fontSize: 16, fontWeight: '800', color: '#111B21', textAlign: 'right', marginBottom: 4 },
  agentRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F1F4F5',
  },
  agentAvatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: Colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  agentAvatarText: { fontSize: 12, fontWeight: '800', color: Colors.primaryDark },
  agentName: { fontSize: 14, fontWeight: '700', color: '#111B21', textAlign: 'right' },
  agentMeta: { fontSize: 11, color: '#8696A0', textAlign: 'right' },
  unassignBtn: {
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#FEF3C7',
    marginTop: 4,
  },
  unassignText: { fontSize: 13, fontWeight: '700', color: '#B45309' },
  modalCancel: { alignItems: 'center', paddingVertical: 10, borderRadius: 10, backgroundColor: '#F4F6F7' },
  modalCancelText: { fontSize: 14, fontWeight: '700', color: '#54656F' },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  tabChip: { backgroundColor: ChatDark.surface },
  tabChipText: { color: ChatDark.textSub },
  card: { backgroundColor: ChatDark.surface },
  convTitle: { color: ChatDark.text },
  convSub: { color: ChatDark.textSub },
  convMeta: { color: ChatDark.meta },
  modalCard: { backgroundColor: ChatDark.surface },
  modalTitle: { color: ChatDark.text },
  agentName: { color: ChatDark.text },
  agentMeta: { color: ChatDark.meta },
  unassignBtn: { backgroundColor: 'rgba(245,158,11,0.16)' },
  modalCancel: { backgroundColor: ChatDark.surfaceAlt },
  modalCancelText: { color: ChatDark.textSub },
});
