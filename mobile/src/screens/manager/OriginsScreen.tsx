import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import {
  FlatList,
  Linking,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  LocatedContact,
  MessageOrigins,
  SharedPin,
  getMessageOrigins,
} from '../../services/managerService';
import { EmptyState, LoadingCenter, ManagerHeader, Pill, StatChip, formatDayTime } from './managerUi';
import { Colors, ChatDark} from '../../constants/theme';
import { t, tf, useDirStyles } from '../../services/i18n';

interface OriginsScreenProps {
  onBack: () => void;
}

const countryNames = (): Record<string, string> => ({
  EG: t('مصر'), SA: t('السعودية'), AE: t('الإمارات'), KW: t('الكويت'), QA: t('قطر'),
  BH: t('البحرين'), OM: t('عمان'), JO: t('الأردن'), LB: t('لبنان'), IQ: t('العراق'),
  MA: t('المغرب'), DZ: t('الجزائر'), TN: t('تونس'), LY: t('ليبيا'), SD: t('السودان'),
  YE: t('اليمن'), PS: t('فلسطين'), SY: t('سوريا'), TR: t('تركيا'), US: t('أمريكا'),
  GB: t('بريطانيا'), DE: t('ألمانيا'), FR: t('فرنسا'), IN: t('الهند'), PK: t('باكستان'),
});

const DAY_OPTIONS = [7, 30, 90];
const MAX_SECTION_ROWS = 12;

const countryName = (code?: string | null) =>
  code ? (countryNames()[code] ?? code) : t('غير معروف');

const openMap = (lat?: number | null, lng?: number | null) => {
  if (lat == null || lng == null) return;
  Linking.openURL(`https://www.google.com/maps?q=${lat},${lng}`).catch(() => {});
};

const MapButton: React.FC<{ lat?: number | null; lng?: number | null }> = ({ lat, lng }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  if (lat == null || lng == null) return null;
  return (
    <TouchableOpacity style={[styles.mapBtn, dark && dl.mapBtn]} onPress={() => openMap(lat, lng)} activeOpacity={0.7}>
      <Ionicons name="map-outline" size={12} color="#0369A1" />
      <Text style={styles.mapBtnText}>{t('خريطة')}</Text>
    </TouchableOpacity>
  );
};

const LocatedRow: React.FC<{ c: LocatedContact }> = ({ c }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  return (
  <View style={styles.cardRow}>
    <View style={styles.cardBody}>
      <Text style={[styles.cardTitle, dark && dl.cardTitle]} numberOfLines={1}>{c.contact_name || '—'}</Text>
      {c.contact_phone ? (
        <Text style={[styles.cardSub, dark && dl.cardSub]} numberOfLines={1}>+{c.contact_phone}</Text>
      ) : null}
      {c.business_address ? (
        <Text style={[styles.cardAddr, dark && dl.cardAddr]} numberOfLines={2}>{c.business_address}</Text>
      ) : null}
      {c.business_latitude != null && c.business_longitude != null ? (
        <Text style={[styles.cardCoords, dark && dl.cardCoords]}>
          {Number(c.business_latitude).toFixed(5)}, {Number(c.business_longitude).toFixed(5)}
        </Text>
      ) : null}
    </View>
    <View style={styles.cardSide}>
      {c.contact_country ? (
        <Text style={[styles.cardCountry, dark && dl.cardCountry]} numberOfLines={1}>{countryName(c.contact_country)}</Text>
      ) : null}
      <MapButton lat={c.business_latitude} lng={c.business_longitude} />
    </View>
  </View>
  );
};

const PinRow: React.FC<{ p: SharedPin }> = ({ p }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  return (
  <View style={styles.cardRow}>
    <Ionicons name="location" size={18} color="#E11D48" style={styles.pinIcon} />
    <View style={styles.cardBody}>
      <Text style={[styles.cardTitle, dark && dl.cardTitle]} numberOfLines={1}>{p.from ? `+${p.from}` : '—'}</Text>
      {p.message ? (
        <Text style={[styles.cardAddr, dark && dl.cardAddr]} numberOfLines={1}>{p.message}</Text>
      ) : null}
      {p.created_at ? (
        <Text style={[styles.cardCoords, dark && dl.cardCoords]}>{formatDayTime(p.created_at)}</Text>
      ) : null}
    </View>
    <MapButton lat={p.latitude} lng={p.longitude} />
  </View>
  );
};

export const OriginsScreen: React.FC<OriginsScreenProps> = ({ onBack }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const [days, setDays] = useState(30);
  const dark = useDarkMode();
  const [data, setData] = useState<MessageOrigins | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (mode: 'initial' | 'refresh', d: number) => {
    if (mode === 'refresh') setRefreshing(true);
    else setLoading(true);
    try {
      setData(await getMessageOrigins(d));
    } catch {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    Promise.resolve().then(() => load('initial', days));
  }, [load, days]);

  const totals = data?.totals;
  const tracked = totals?.with_country ?? 0;

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <ManagerHeader
        title={t('خريطة العملاء')}
        sub={tf('آخر {} يوم • {} رسالة واردة', days, totals?.incoming_messages ?? 0)}
        onBack={onBack}
        icon="earth"
        iconColor="#9CA3AF"
      />

      <View style={styles.pillsRow}>
        {DAY_OPTIONS.map((d) => (
          <Pill key={d} label={tf('{} يوم', d)} active={days === d} onPress={() => setDays(d)} />
        ))}
      </View>

      {data && totals ? (
        <View style={styles.statsRow}>
          <StatChip label={t('دولة')} value={data.by_country.length} color={Colors.primary} />
          <StatChip label={t('معروفة البلد')} value={totals.with_country} />
          <StatChip label={t('عناوين مسجلة')} value={totals.located_contacts} color="#1D4ED8" />
          <StatChip label={t('دبابيس')} value={totals.shared_pins} color="#7C3AED" />
        </View>
      ) : null}

      {loading ? (
        <LoadingCenter label={t('جاري تحميل التوزيع...')} />
      ) : !data || data.by_country.length === 0 ? (
        <EmptyState icon="earth-outline" title={t('مفيش بيانات جغرافية')} sub={t('الدولة بتتستنتج من كود تليفون المرسل — لسه مفيش رسايل متتبعة في الفترة دي')} />
      ) : (
        <FlatList
          data={data.by_country}
          keyExtractor={(c, i) => `${c.sender_country ?? 'xx'}-${i}`}
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={() => <View style={{ height: 6 }} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load('refresh', days)} colors={[Colors.primary]} tintColor={Colors.primary} />}
          renderItem={({ item, index }) => {
            const pct = tracked > 0 ? item.messages / tracked : 0;
            return (
              <View style={[styles.row, dark && dl.row]}>
                <Text style={[styles.rank, dark && dl.rank]}>{index + 1}</Text>
                <View style={styles.rowBody}>
                  <View style={styles.rowHead}>
                    <Text style={[styles.country, dark && dl.country]}>{countryName(item.sender_country)}</Text>
                    <Text style={[styles.count, dark && dl.count]}>{item.messages} ({Math.round(pct * 100)}%)</Text>
                  </View>
                  <View style={styles.barTrack}>
                    <View style={[styles.barFill, { width: `${Math.max(4, pct * 100)}%` }]} />
                  </View>
                </View>
              </View>
            );
          }}
          ListFooterComponent={
            data.located.length > 0 || data.pins.length > 0 ? (
              <View>
                {data.located.length > 0 ? (
                  <View style={[styles.section, dark && dl.section]}>
                    <View style={styles.sectionHead}>
                      <Ionicons name="business-outline" size={14} color="#1D4ED8" />
                      <Text style={[styles.sectionTitle, dark && dl.sectionTitle]}>{t('عناوين دقيقة معروفة')}</Text>
                      <Text style={[styles.sectionSub, dark && dl.sectionSub]}>{t('من بروفايل واتساب أعمال')}</Text>
                    </View>
                    {data.located.slice(0, MAX_SECTION_ROWS).map((c) => (
                      <LocatedRow key={c.id} c={c} />
                    ))}
                    {data.located.length > MAX_SECTION_ROWS ? (
                      <Text style={[styles.moreNote, dark && dl.moreNote]}>+{data.located.length - MAX_SECTION_ROWS} {t('جهة أخرى — القائمة الكاملة على لوحة الويب')}</Text>
                    ) : null}
                  </View>
                ) : null}

                {data.pins.length > 0 ? (
                  <View style={[styles.section, dark && dl.section]}>
                    <View style={styles.sectionHead}>
                      <Ionicons name="location" size={14} color="#7C3AED" />
                      <Text style={[styles.sectionTitle, dark && dl.sectionTitle]}>{t('مواقع شاركها العملاء')}</Text>
                      <Text style={[styles.sectionSub, dark && dl.sectionSub]}>{t('أدق مكان متوفر — واتساب مش بيبعت IP أو GPS')}</Text>
                    </View>
                    {data.pins.slice(0, MAX_SECTION_ROWS).map((p) => (
                      <PinRow key={p.id} p={p} />
                    ))}
                    {data.pins.length > MAX_SECTION_ROWS ? (
                      <Text style={[styles.moreNote, dark && dl.moreNote]}>+{data.pins.length - MAX_SECTION_ROWS} {t('دبوس آخر — القائمة الكاملة على لوحة الويب')}</Text>
                    ) : null}
                  </View>
                ) : null}
              </View>
            ) : undefined
          }
        />
      )}
    </View>
  );
};

const baseStyles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  pillsRow: { flexDirection: 'row-reverse', gap: 8, paddingHorizontal: 14, paddingVertical: 10 },
  statsRow: { flexDirection: 'row-reverse', gap: 6, paddingHorizontal: 14, paddingBottom: 10 },
  listContent: { paddingHorizontal: 12, paddingBottom: 24 },
  row: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  rank: { width: 22, fontSize: 13, fontWeight: '800', color: '#8696A0', textAlign: 'center' },
  rowBody: { flex: 1, gap: 6 },
  rowHead: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center' },
  country: { fontSize: 14, fontWeight: '800', color: '#111B21' },
  count: { fontSize: 11.5, color: '#8696A0', fontWeight: '600' },
  barTrack: {
    height: 7,
    borderRadius: 4,
    backgroundColor: '#F1F4F5',
    overflow: 'hidden',
    alignItems: 'flex-end',
  },
  barFill: { height: 7, borderRadius: 4, backgroundColor: Colors.primary },
  section: {
    marginTop: 14,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingVertical: 6,
  },
  sectionHead: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 6,
  },
  sectionTitle: { fontSize: 13, fontWeight: '800', color: '#111B21' },
  sectionSub: { flex: 1, fontSize: 10, color: '#8696A0', textAlign: 'right' },
  cardRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#EEF1F3',
  },
  pinIcon: { alignSelf: 'flex-start', marginTop: 3 },
  cardBody: { flex: 1, alignItems: 'flex-end', gap: 2 },
  cardTitle: { fontSize: 13, fontWeight: '800', color: '#111B21' },
  cardSub: { fontSize: 11, color: '#8696A0', fontWeight: '600' },
  cardAddr: { fontSize: 11.5, color: '#54656F', textAlign: 'right', lineHeight: 16 },
  cardCoords: { fontSize: 10.5, color: '#8696A0', fontWeight: '600' },
  cardSide: { alignItems: 'flex-end', gap: 6 },
  cardCountry: { fontSize: 11, color: '#54656F', fontWeight: '700' },
  mapBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#E0F2FE',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  mapBtnText: { fontSize: 11, fontWeight: '800', color: '#0369A1' },
  moreNote: {
    fontSize: 10.5,
    color: '#8696A0',
    textAlign: 'center',
    paddingVertical: 10,
  },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  row: { backgroundColor: ChatDark.surface },
  rank: { color: ChatDark.meta },
  country: { color: ChatDark.text },
  count: { color: ChatDark.meta },
  section: { backgroundColor: ChatDark.surface },
  sectionTitle: { color: ChatDark.text },
  sectionSub: { color: ChatDark.meta },
  cardTitle: { color: ChatDark.text },
  cardSub: { color: ChatDark.meta },
  cardAddr: { color: ChatDark.textSub },
  cardCoords: { color: ChatDark.meta },
  cardCountry: { color: ChatDark.textSub },
  mapBtn: { backgroundColor: 'rgba(59,130,246,0.18)' },
  moreNote: { color: ChatDark.meta },
});
