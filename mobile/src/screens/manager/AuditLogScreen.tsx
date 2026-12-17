import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import {
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AuditLogRow, adminAuditLogs, getAuditLogs } from '../../services/managerService';
import { EmptyState, LoadingCenter, ManagerHeader, Pill, formatDayTime } from './managerUi';
import { Colors, ChatDark} from '../../constants/theme';
import { dirStyles, isRTL, t, tf, useDirStyles } from '../../services/i18n';

interface AuditLogScreenProps {
  onBack: () => void;
  /** admin = platform-wide feed (/admin/audit-logs); owner = own account feed. */
  admin?: boolean;
}

const actionLabels = (): Record<string, string> => ({
  'message.send': t('إرسال رسالة'),
  'message.forward': t('تمرير رسالة'),
  'message.delete': t('حذف رسالة'),
  'message.edit': t('تعديل رسالة'),
  'conversation.resolve': t('إنهاء محادثة'),
  'conversation.reopen': t('إعادة فتح'),
  'conversation.claim': t('استلام محادثة'),
  'conversation.transfer': t('تحويل محادثة'),
  'conversation.assign': t('إسناد محادثة'),
});

export const AuditLogScreen: React.FC<AuditLogScreenProps> = ({ onBack, admin }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const dark = useDarkMode();
  const [actions, setActions] = useState<string[]>([]);
  const [action, setAction] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (mode: 'initial' | 'refresh' | 'more' = 'initial', p = 1, act = action, query = q) => {
    if (mode === 'refresh') setRefreshing(true);
    else if (mode === 'initial') setLoading(true);
    try {
      const fetcher = admin ? adminAuditLogs : getAuditLogs;
      const res = await fetcher({ page: p, action: act ?? undefined, q: query || undefined });
      setLogs((prev) => (mode === 'more' ? [...prev, ...res.logs] : res.logs));
      setActions(res.actions);
      setPage(res.pagination?.current_page ?? 1);
      setLastPage(res.pagination?.last_page ?? 1);
    } catch {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [admin, action, q]);

  useEffect(() => {
    Promise.resolve().then(() => load('initial'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action]);

  const renderLog = useCallback(({ item }: { item: AuditLogRow }) => (
    <View style={[dirStyles(baseStyles).card, dark && dirStyles(baseDl).card]}>
      <View style={dirStyles(baseStyles).cardHead}>
        <Text style={[dirStyles(baseStyles).actor, dark && dirStyles(baseDl).actor]} numberOfLines={1}>{item.actor_name || tf('مستخدم {}', item.actor_id ?? '')}</Text>
        <Text style={[dirStyles(baseStyles).time, dark && dirStyles(baseDl).time]}>{formatDayTime(item.created_at)}</Text>
      </View>
      <Text style={dirStyles(baseStyles).action}>
        {actionLabels()[item.action] ?? item.action}
        {item.conversation_id ? tf(' • محادثة #{}', item.conversation_id) : ''}
      </Text>
      {item.meta ? (
        <Text style={[dirStyles(baseStyles).meta, dark && dirStyles(baseDl).meta]} numberOfLines={2}>
          {Object.entries(item.meta).slice(0, 3).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('  ')}
        </Text>
      ) : null}
    </View>
  ), [dark,]);

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <ManagerHeader
        title={t('سجل التدقيق')}
        sub={admin ? t('كل حسابات المنصة') : t('نشاط حسابك')}
        onBack={onBack}
        icon="document-text"
        iconColor="#DDD6FE"
      />

      <View style={styles.searchWrap}>
        <TextInput
          style={[styles.searchInput, dark && dl.searchInput]}
          value={q}
          onChangeText={setQ}
          onSubmitEditing={() => load('initial')}
          placeholder={t('دوّر باسم اللي عمل الحركة')}
          textAlign={isRTL() ? 'right' : 'left'}
          returnKeyType="search"
        />
        <TouchableOpacity style={styles.searchBtn} onPress={() => load('initial')}>
          <Ionicons name="search" size={18} color="#FFFFFF" />
        </TouchableOpacity>
      </View>

      <View style={styles.filtersRow}>
        <Pill label={t('الكل')} active={action == null} onPress={() => setAction(null)} />
        <FlatList
          horizontal
          data={actions.slice(0, 12)}
          keyExtractor={(a) => a}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 6 }}
          renderItem={({ item }) => (
            <Pill label={actionLabels()[item] ?? item} active={action === item} onPress={() => setAction(item)} />
          )}
        />
      </View>

      {loading ? (
        <LoadingCenter label={t('جاري تحميل السجل...')} />
      ) : logs.length === 0 ? (
        <EmptyState icon="document-text-outline" title={t('السجل فاضي')} sub={t('مفيش حركات مسجلة بالفلاتر دي')} />
      ) : (
        <FlatList
          data={logs}
          keyExtractor={(l) => String(l.id)}
          renderItem={renderLog}
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          onEndReached={() => page < lastPage && load('more', page + 1)}
          onEndReachedThreshold={0.4}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load('refresh')} colors={[Colors.primary]} tintColor={Colors.primary} />}
        />
      )}
    </View>
  );
};

const baseStyles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  searchWrap: { flexDirection: 'row-reverse', gap: 8, paddingHorizontal: 14, paddingTop: 12 },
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
  filtersRow: { flexDirection: 'row-reverse', gap: 6, paddingHorizontal: 14, paddingVertical: 10 },
  listContent: { paddingHorizontal: 12, paddingBottom: 24 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 12, gap: 4 },
  cardHead: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center' },
  actor: { fontSize: 13.5, fontWeight: '800', color: '#111B21' },
  time: { fontSize: 10.5, color: '#8696A0' },
  action: { fontSize: 12.5, fontWeight: '700', color: Colors.primaryDark, textAlign: 'right' },
  meta: { fontSize: 11, color: '#8696A0', textAlign: 'right' },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  searchInput: { backgroundColor: ChatDark.surface, color: ChatDark.text, borderColor: ChatDark.hairline },
  card: { backgroundColor: ChatDark.surface },
  actor: { color: ChatDark.text },
  time: { color: ChatDark.meta },
  meta: { color: ChatDark.meta },
});
