import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import { FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, ChatDark} from '../../constants/theme';
import { EmptyState, formatSeconds, LoadingCenter, ManagerHeader, Pill, StatChip } from './managerUi';
import { AgentPerformance, AgentPerfMember, getAgentPerformance } from '../../services/managerService';
import { t, useDirStyles } from '../../services/i18n';

type Period = 'today' | '7d' | '30d' | 'all';
const periodOptions = (): { key: Period; label: string }[] => 
  [{ key: 'today', label: t('اليوم') },
  { key: '7d', label: t('٧ أيام') },
  { key: '30d', label: t('٣٠ يوم') },
  { key: 'all', label: t('الكل') },
];

const Stars: React.FC<{ value: number | null }> = ({ value }) => {
  const v = value ?? 0;
  return (
    <View style={{ flexDirection: 'row', gap: 2 }}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Ionicons key={i} name={v >= i - 0.25 ? 'star' : v >= i - 0.75 ? 'star-half' : 'star-outline'} size={16} color="#F59E0B" />
      ))}
    </View>
  );
};

const MemberCard: React.FC<{ m: AgentPerfMember; rank: number }> = ({ m, rank }) => {
  const dl = useDirStyles(baseDl);
  const st = useDirStyles(baseSt);
  const dark = useDarkMode();
  return (
  <View style={[st.card, dark && dl.card]}>
    <View style={st.cardHead}>
      <View style={[st.rankBadge, dark && dl.rankBadge]}>
        <Text style={st.rankText}>{rank}</Text>
      </View>
      <View style={{ flex: 1, alignItems: 'flex-end' }}>
        <Text style={[st.name, dark && dl.name]} numberOfLines={1}>{m.name}</Text>
        <Stars value={m.avg_rating} />
      </View>
      <Text style={st.score}>{m.avg_rating != null ? m.avg_rating.toFixed(1) : '—'}</Text>
    </View>
    <View style={st.chipsRow}>
      <StatChip label={t('رسائل')} value={m.messages_sent} />
      <StatChip label={t('مفتوحة')} value={m.conversations_open} />
      <StatChip label={t('مستنية')} value={m.awaiting_reply} color={m.awaiting_reply > 0 ? '#B91C1C' : '#111B21'} />
      <StatChip label={t('متوسط الرد')} value={formatSeconds(m.avg_response_seconds)} />
    </View>
  </View>
  );
};

export const RatingsScreen: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const dl = useDirStyles(baseDl);
  const st = useDirStyles(baseSt);
  const [period, setPeriod] = useState<Period>('7d');
  const dark = useDarkMode();
  const [perf, setPerf] = useState<AgentPerformance | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (p: Period, initial = false) => {
    if (initial) setLoading(true);
    try { setPerf(await getAgentPerformance(p)); } catch { /* keep old */ }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    Promise.resolve().then(() => load(period, true));
  }, [period, load]);

  const members = [...(perf?.members ?? [])].sort((a, b) => (b.avg_rating ?? -1) - (a.avg_rating ?? -1));

  return (
    <View style={[st.safeArea, dark && dl.safeArea]}>
      <ManagerHeader title={t('تقييمات الموظفين')} sub={t('ترتيب حسب متوسط التقييم')} icon="star" onBack={onBack} />
      <View style={st.periodRow}>
        {periodOptions().map((p) => (
          <Pill key={p.key} label={p.label} active={period === p.key} onPress={() => setPeriod(p.key)} />
        ))}
      </View>
      {loading ? <LoadingCenter /> : (
        <FlatList
          data={members}
          keyExtractor={(m) => String(m.id)}
          renderItem={({ item, index }) => <MemberCard m={item} rank={index + 1} />}
          contentContainerStyle={st.listContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(period); }} colors={[Colors.primary]} />}
          ListEmptyComponent={<EmptyState icon="star-outline" title={t('لا توجد بيانات')} sub={t('لسه مفيش تقييمات في الفترة دي')} />}
        />
      )}
    </View>
  );
};

const baseSt = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  periodRow: { flexDirection: 'row-reverse', gap: 8, paddingHorizontal: 14, paddingVertical: 10 },
  listContent: { paddingHorizontal: 14, gap: 10, paddingBottom: 24 },
  card: { backgroundColor: '#FFF', borderRadius: 14, padding: 12, borderWidth: 1, borderColor: '#E6EAEE' },
  cardHead: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10, marginBottom: 10 },
  rankBadge: { width: 28, height: 28, borderRadius: 14, backgroundColor: '#FEF3C7', alignItems: 'center', justifyContent: 'center' },
  rankText: { fontSize: 13, fontWeight: '800', color: '#B45309' },
  name: { fontSize: 14.5, fontWeight: '800', color: '#111B21', marginBottom: 3 },
  score: { fontSize: 18, fontWeight: '800', color: '#F59E0B', minWidth: 34, textAlign: 'center' },
  chipsRow: { flexDirection: 'row', gap: 6 },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  card: { borderColor: ChatDark.hairline },
  rankBadge: { backgroundColor: 'rgba(245,158,11,0.16)' },
  name: { color: ChatDark.text },
});
