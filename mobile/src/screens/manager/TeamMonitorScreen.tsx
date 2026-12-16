import React, { useCallback, useEffect, useState } from 'react';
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
  AgentConversationRow,
  AgentPerfMember,
  ManagerAgent,
  getAgentConversations,
  getAgentPerformance,
  getAgents,
  releaseAgentConversations,
  transferConversation,
} from '../../services/managerService';
import { Conversation } from '../../types/crm';
import { EmptyState, LoadingCenter, ManagerHeader, Pill, StatChip, formatDayTime, formatSeconds } from './managerUi';
import { Colors, ChatDark} from '../../constants/theme';

type Period = 'today' | '7d' | '30d' | 'all';
const PERIODS: { key: Period; label: string }[] = [
  { key: 'today', label: 'اليوم' },
  { key: '7d', label: '7 أيام' },
  { key: '30d', label: '30 يوم' },
  { key: 'all', label: 'الكل' },
];

interface TeamMonitorScreenProps {
  onBack: () => void;
  onOpenConversation?: (conversation: Conversation) => void;
}

export const TeamMonitorScreen: React.FC<TeamMonitorScreenProps> = ({ onBack, onOpenConversation }) => {
  const [period, setPeriod] = useState<Period>('today');
  const dark = useDarkMode();
  const [members, setMembers] = useState<AgentPerfMember[]>([]);
  const [totals, setTotals] = useState<{ messages_sent: number; conversations_open: number; awaiting_reply: number; resolved: number; avg_response_seconds: number | null } | null>(null);
  const [agents, setAgents] = useState<ManagerAgent[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [convos, setConvos] = useState<Record<number, AgentConversationRow[]>>({});
  const [transferConv, setTransferConv] = useState<AgentConversationRow | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (mode: 'initial' | 'refresh', p: Period) => {
    if (mode === 'refresh') setRefreshing(true);
    else setLoading(true);
    try {
      const [perf, agentRows] = await Promise.all([getAgentPerformance(p), getAgents()]);
      setMembers(perf.members);
      setTotals(perf.totals);
      setAgents(agentRows);
    } catch {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    Promise.resolve().then(() => load('initial', period));
  }, [load, period]);

  const toggleExpand = useCallback(async (id: number) => {
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(id);
    if (!convos[id]) {
      try {
        const rows = await getAgentConversations(id);
        setConvos((prev) => ({ ...prev, [id]: rows }));
      } catch {}
    }
  }, [expandedId, convos]);

  const doRelease = useCallback((member: AgentPerfMember) => {
    Alert.alert('فك المحادثات', `هتشيل ${member.conversations_open} محادثة من ${member.name} وترجعها للانتظار. متأكد؟`, [
      { text: 'إلغاء', style: 'cancel' },
      {
        text: 'فك',
        style: 'destructive',
        onPress: async () => {
          try {
            await releaseAgentConversations(member.id);
            load('refresh', period);
          } catch {
            Alert.alert('خطأ', 'معرفناش نفك المحادثات — جرّب تاني');
          }
        },
      },
    ]);
  }, [load, period]);

  const doTransfer = useCallback(async (agentId: number) => {
    if (!transferConv) return;
    setBusy(true);
    try {
      await transferConversation(transferConv.id, agentId);
      setTransferConv(null);
      setConvos({});
      load('refresh', period);
    } catch {
      Alert.alert('خطأ', 'التحويل فشل — الموظف ممكن يكون وصل للحد الأقصى');
    } finally {
      setBusy(false);
    }
  }, [transferConv, load, period]);

  const renderMember = useCallback(({ item }: { item: AgentPerfMember }) => {
    const expanded = expandedId === item.id;
    const held = convos[item.id] ?? [];
    return (
      <View style={[styles.card, dark && dl.card]}>
        <TouchableOpacity style={styles.cardHead} activeOpacity={0.7} onPress={() => toggleExpand(item.id)}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{(item.name || '؟').slice(0, 2)}</Text>
            {item.last_activity_at && Date.now() - new Date(item.last_activity_at).getTime() < 5 * 60 * 1000 ? (
              <View style={styles.onlineDot} />
            ) : null}
          </View>
          <View style={styles.cardHeadBody}>
            <Text style={[styles.memberName, dark && dl.memberName]} numberOfLines={1}>{item.name}</Text>
            <Text style={[styles.memberMeta, dark && dl.memberMeta]} numberOfLines={1}>
              {item.last_activity_at ? `آخر نشاط ${formatDayTime(item.last_activity_at)}` : 'مفيش نشاط'}
            </Text>
          </View>
          <View style={[styles.openBadge, dark && dl.openBadge, item.awaiting_reply > 0 && (dark ? dl.openBadgeHot : styles.openBadgeHot)]}>
            <Text style={[styles.openBadgeText, dark && dl.openBadgeText, item.awaiting_reply > 0 && styles.openBadgeTextHot]}>
              {item.awaiting_reply > 0 ? `${item.awaiting_reply} مستني` : `${item.conversations_open} مفتوحة`}
            </Text>
          </View>
          <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={dark ? ChatDark.meta : '#8696A0'} />
        </TouchableOpacity>

        <View style={styles.statsRow}>
          <StatChip label="رسايل" value={item.messages_sent} />
          <StatChip label="مفتوحة" value={item.conversations_open} />
          <StatChip label="متوسط رد" value={formatSeconds(item.avg_response_seconds)} />
          <StatChip label="تحويلات" value={`${item.transfers_in}/${item.transfers_out}`} />
        </View>

        {expanded ? (
          <View style={[styles.expandBox, dark && dl.expandBox]}>
            <TouchableOpacity style={styles.releaseBtn} onPress={() => doRelease(item)}>
              <Ionicons name="exit-outline" size={15} color="#FFFFFF" />
              <Text style={styles.releaseBtnText}>فك المحادثات</Text>
            </TouchableOpacity>
            {held.length === 0 ? (
              <Text style={[styles.noConvText, dark && dl.noConvText]}>مفيش محادثات مفتوحة عنده</Text>
            ) : (
              held.map((c) => (
                <View key={c.id} style={styles.convRow}>
                  <TouchableOpacity
                    style={styles.convBody}
                    onPress={() => onOpenConversation?.(c as unknown as Conversation)}
                  >
                    <Text style={[styles.convTitle, dark && dl.convTitle]} numberOfLines={1}>
                      {c.contact_name || (c.contact_phone ? `+${c.contact_phone}` : 'محادثة')}
                    </Text>
                    <Text style={[styles.convSub, dark && dl.convSub]} numberOfLines={1}>{c.last_message || ''}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.transferBtn} onPress={() => setTransferConv(c)}>
                    <Ionicons name="swap-horizontal" size={16} color={Colors.primary} />
                    <Text style={styles.transferBtnText}>نقل</Text>
                  </TouchableOpacity>
                </View>
              ))
            )}
          </View>
        ) : null}
      </View>
    );
  }, [expandedId, convos, onOpenConversation, doRelease, toggleExpand, dark]);

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <ManagerHeader
        title="مراقبة الفريق"
        sub={totals ? `${totals.conversations_open} محادثة مفتوحة دلوقتي` : 'أداء الفريق المباشر'}
        onBack={onBack}
        icon="pulse"
        iconColor="#5EEAD4"
      />

      <View style={styles.pillsRow}>
        {PERIODS.map((p) => (
          <Pill key={p.key} label={p.label} active={period === p.key} onPress={() => setPeriod(p.key)} />
        ))}
      </View>

      {totals ? (
        <View style={styles.totalsRow}>
          <StatChip label="رسايل" value={totals.messages_sent} color={Colors.primary} />
          <StatChip label="مفتوحة" value={totals.conversations_open} color="#1D4ED8" />
          <StatChip label="مستنية" value={totals.awaiting_reply} color={totals.awaiting_reply > 0 ? '#DC2626' : '#111B21'} />
          <StatChip label="محلولة" value={totals.resolved} />
          <StatChip label="متوسط رد" value={formatSeconds(totals.avg_response_seconds)} />
        </View>
      ) : null}

      {loading ? (
        <LoadingCenter label="جاري تحميل أداء الفريق..." />
      ) : members.length === 0 ? (
        <EmptyState icon="people-outline" title="مفيش أعضاء في الفريق" sub="ضيف موظفين من شاشة «الموظفون» في لوحة المدير" />
      ) : (
        <FlatList
          data={members}
          keyExtractor={(m) => String(m.id)}
          renderItem={renderMember}
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load('refresh', period)} colors={[Colors.primary]} tintColor={Colors.primary} />}
        />
      )}

      <Modal visible={!!transferConv} transparent animationType="fade" onRequestClose={() => setTransferConv(null)}>
        <View style={styles.modalWrap}>
          <View style={[styles.modalCard, dark && dl.modalCard]}>
            <Text style={[styles.modalTitle, dark && dl.modalTitle]}>نقل المحادثة لـ</Text>
            <FlatList
              data={agents}
              keyExtractor={(a) => String(a.id)}
              style={{ maxHeight: 320 }}
              renderItem={({ item: a }) => (
                <TouchableOpacity style={styles.agentRow} disabled={busy} onPress={() => doTransfer(a.id)}>
                  <View style={styles.agentAvatar}>
                    <Text style={styles.agentAvatarText}>{(a.name || '؟').slice(0, 2)}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.agentName, dark && dl.agentName]}>{a.name}</Text>
                    <Text style={[styles.agentMeta, dark && dl.agentMeta]}>
                      {a.active_chats ?? 0}/{a.max_active_chats ?? '∞'} محادثة{a.is_full ? ' — ممتلئ' : ''}
                    </Text>
                  </View>
                  {a.is_full ? <Ionicons name="alert-circle" size={16} color="#DC2626" /> : null}
                </TouchableOpacity>
              )}
            />
            <TouchableOpacity style={[styles.modalCancel, dark && dl.modalCancel]} onPress={() => setTransferConv(null)}>
              <Text style={[styles.modalCancelText, dark && dl.modalCancelText]}>إلغاء</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  pillsRow: {
    flexDirection: 'row-reverse',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  totalsRow: {
    flexDirection: 'row-reverse',
    gap: 6,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  listContent: { paddingHorizontal: 12, paddingBottom: 24, gap: 10 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  cardHead: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10 },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: Colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  onlineDot: {
    position: 'absolute',
    bottom: -1,
    left: -1,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#25D366',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  avatarText: { fontSize: 15, fontWeight: '800', color: Colors.primaryDark },
  cardHeadBody: { flex: 1, gap: 2 },
  memberName: { fontSize: 15, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  memberMeta: { fontSize: 11, color: '#8696A0', textAlign: 'right' },
  openBadge: {
    backgroundColor: '#F4F6F7',
    borderRadius: 12,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  openBadgeHot: { backgroundColor: '#FEE2E2' },
  openBadgeText: { fontSize: 11, fontWeight: '700', color: '#54656F' },
  openBadgeTextHot: { color: '#DC2626' },
  statsRow: { flexDirection: 'row-reverse', gap: 6 },
  expandBox: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E9EDEF',
    paddingTop: 10,
    gap: 8,
  },
  releaseBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#DC2626',
    borderRadius: 10,
    paddingVertical: 9,
  },
  releaseBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  noConvText: { fontSize: 12, color: '#8696A0', textAlign: 'center', paddingVertical: 8 },
  convRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F1F4F5',
  },
  convBody: { flex: 1, gap: 2 },
  convTitle: { fontSize: 13.5, fontWeight: '700', color: '#111B21', textAlign: 'right' },
  convSub: { fontSize: 11.5, color: '#8696A0', textAlign: 'right' },
  transferBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    backgroundColor: Colors.primaryLight,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  transferBtnText: { fontSize: 12, fontWeight: '700', color: Colors.primaryDark },
  modalWrap: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    gap: 8,
  },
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
  modalCancel: {
    marginTop: 8,
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#F4F6F7',
  },
  modalCancelText: { fontSize: 14, fontWeight: '700', color: '#54656F' },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const dl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  card: { backgroundColor: ChatDark.surface },
  memberName: { color: ChatDark.text },
  memberMeta: { color: ChatDark.meta },
  openBadge: { backgroundColor: ChatDark.surfaceAlt },
  openBadgeHot: { backgroundColor: 'rgba(239,68,68,0.16)' },
  openBadgeText: { color: ChatDark.textSub },
  expandBox: { borderTopColor: ChatDark.hairline },
  noConvText: { color: ChatDark.meta },
  convTitle: { color: ChatDark.text },
  convSub: { color: ChatDark.meta },
  modalCard: { backgroundColor: ChatDark.surface },
  modalTitle: { color: ChatDark.text },
  agentName: { color: ChatDark.text },
  agentMeta: { color: ChatDark.meta },
  modalCancel: { backgroundColor: ChatDark.surfaceAlt },
  modalCancelText: { color: ChatDark.textSub },
});
