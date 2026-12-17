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
import { AdminLoginRow, adminLoginHistory } from '../../services/managerService';
import { EmptyState, LoadingCenter, ManagerHeader, Pill, formatDayTime } from './managerUi';
import { Colors, ChatDark} from '../../constants/theme';
import { dirStyles, isRTL, t, tf, useDirStyles } from '../../services/i18n';

interface LoginHistoryScreenProps {
  onBack: () => void;
}

export const LoginHistoryScreen: React.FC<LoginHistoryScreenProps> = ({ onBack }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const [rows, setRows] = useState<AdminLoginRow[]>([]);
  const dark = useDarkMode();
  const [failed24h, setFailed24h] = useState(0);
  const [filter, setFilter] = useState<'all' | 'ok' | 'fail'>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (mode: 'initial' | 'refresh' | 'more' = 'initial', p = 1, f = filter, query = q) => {
    if (mode === 'refresh') setRefreshing(true);
    else if (mode === 'initial') setLoading(true);
    try {
      const res = await adminLoginHistory({
        page: p,
        success: f === 'all' ? undefined : f === 'ok',
        q: query || undefined,
      });
      setRows((prev) => (mode === 'more' ? [...prev, ...res.rows] : res.rows));
      setFailed24h(res.failed_24h);
      setPage(res.pagination?.current_page ?? 1);
      setLastPage(res.pagination?.last_page ?? 1);
    } catch {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [filter, q]);

  useEffect(() => {
    Promise.resolve().then(() => load('initial'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);

  const renderRow = useCallback(({ item }: { item: AdminLoginRow }) => {
    const ok = item.success !== false;
    return (
      <View style={[dirStyles(baseStyles).card, dark && dirStyles(baseDl).card]}>
        <View style={[dirStyles(baseStyles).statusIcon, { backgroundColor: ok ? '#D1FAE5' : '#FEE2E2' }]}>
          <Ionicons name={ok ? 'checkmark' : 'close'} size={16} color={ok ? '#059669' : '#DC2626'} />
        </View>
        <View style={dirStyles(baseStyles).cardBody}>
          <View style={dirStyles(baseStyles).cardHead}>
            <Text style={[dirStyles(baseStyles).name, dark && dirStyles(baseDl).name]} numberOfLines={1}>{item.user_name || item.email || tf('مستخدم {}', item.user_id ?? '')}</Text>
            <Text style={[dirStyles(baseStyles).time, dark && dirStyles(baseDl).time]}>{formatDayTime(item.created_at)}</Text>
          </View>
          <Text style={[dirStyles(baseStyles).meta, dark && dirStyles(baseDl).meta]} numberOfLines={1}>
            {item.email ? `${item.email} • ` : ''}{item.ip || '—'}{item.device ? ` • ${item.device}` : ''}
          </Text>
        </View>
      </View>
    );
  }, [dark,]);

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <ManagerHeader
        title={t('سجل الدخول')}
        sub={failed24h > 0 ? tf('{} محاولة فاشلة آخر 24 ساعة', failed24h) : t('حركة تسجيل الدخول')}
        onBack={onBack}
        icon="shield-checkmark"
        iconColor="#F9A8D4"
      />

      {failed24h > 0 ? (
        <View style={[styles.warnBanner, dark && dl.warnBanner]}>
          <Ionicons name="warning" size={16} color="#B45309" />
          <Text style={styles.warnText}>{failed24h} {t('محاولة دخول فاشلة خلال آخر 24 ساعة — راجعها تحت')}</Text>
        </View>
      ) : null}

      <View style={styles.searchWrap}>
        <TextInput
          style={[styles.searchInput, dark && dl.searchInput]}
          value={q}
          onChangeText={setQ}
          onSubmitEditing={() => load('initial')}
          placeholder={t('دوّر بالإيميل أو الاسم')}
          textAlign={isRTL() ? 'right' : 'left'}
          returnKeyType="search"
        />
        <TouchableOpacity style={styles.searchBtn} onPress={() => load('initial')}>
          <Ionicons name="search" size={18} color="#FFFFFF" />
        </TouchableOpacity>
      </View>

      <View style={styles.pillsRow}>
        <Pill label={t('الكل')} active={filter === 'all'} onPress={() => setFilter('all')} />
        <Pill label={t('ناجحة')} active={filter === 'ok'} onPress={() => setFilter('ok')} />
        <Pill label={t('فاشلة')} active={filter === 'fail'} onPress={() => setFilter('fail')} />
      </View>

      {loading ? (
        <LoadingCenter label={t('جاري تحميل السجل...')} />
      ) : rows.length === 0 ? (
        <EmptyState icon="shield-outline" title={t('السجل فاضي')} sub={t('مفيش حركات دخول بالفلاتر دي')} />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => String(r.id)}
          renderItem={renderRow}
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
  warnBanner: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF3C7',
    marginHorizontal: 14,
    marginTop: 12,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  warnText: { flex: 1, fontSize: 12, fontWeight: '700', color: '#B45309', textAlign: 'right' },
  searchWrap: { flexDirection: 'row-reverse', gap: 8, paddingHorizontal: 14, paddingTop: 10 },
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
  pillsRow: { flexDirection: 'row-reverse', gap: 8, paddingHorizontal: 14, paddingVertical: 10 },
  listContent: { paddingHorizontal: 12, paddingBottom: 24 },
  card: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  statusIcon: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBody: { flex: 1, gap: 2 },
  cardHead: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center' },
  name: { fontSize: 13.5, fontWeight: '800', color: '#111B21', flex: 1, textAlign: 'right' },
  time: { fontSize: 10.5, color: '#8696A0' },
  meta: { fontSize: 11, color: '#8696A0', textAlign: 'right' },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  warnBanner: { backgroundColor: 'rgba(245,158,11,0.16)' },
  searchInput: { backgroundColor: ChatDark.surface, color: ChatDark.text, borderColor: ChatDark.hairline },
  card: { backgroundColor: ChatDark.surface },
  name: { color: ChatDark.text },
  time: { color: ChatDark.meta },
  meta: { color: ChatDark.meta },
});
