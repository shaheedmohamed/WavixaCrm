import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import {
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { DailyReport, getDailyReport } from '../../services/managerService';
import { LoadingCenter, ManagerHeader, StatChip, formatSeconds } from './managerUi';
import { Colors, ChatDark} from '../../constants/theme';
import { t, tf, useDirStyles } from '../../services/i18n';

interface DailyReportScreenProps {
  onBack: () => void;
}

const dateStr = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const DailyReportScreen: React.FC<DailyReportScreenProps> = ({ onBack }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const [dayOffset, setDayOffset] = useState(0);
  const dark = useDarkMode();
  const [report, setReport] = useState<DailyReport | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (offset: number) => {
    setLoading(true);
    try {
      const d = new Date();
      d.setDate(d.getDate() - offset);
      setReport(await getDailyReport(offset === 0 ? undefined : dateStr(d)));
    } catch {
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    Promise.resolve().then(() => load(dayOffset));
  }, [load, dayOffset]);

  const dayLabel = dayOffset === 0 ? t('اليوم') : dayOffset === 1 ? t('أمس') : report?.date ?? '';

  /** Format the report as a WhatsApp-ready message and open the share sheet —
   *  the manager can forward it to the team lead or owner in one tap. */
  const shareReport = useCallback(() => {
    if (!report) return;
    const lines = [
      tf('📊 تقرير CareBot — {}', report.date),
      '',
      tf('📩 واردة: {}  |  📤 صادرة: {}', report.received, report.sent),
      tf('✅ محلولة: {}  |  ⏳ مفتوحة: {}', report.resolved, report.open),
      report.peak_hour != null ? tf('🔥 ذروة الضغط: {} {}', report.peak_hour > 12 ? report.peak_hour - 12 : report.peak_hour, report.peak_hour >= 12 ? t('م') : t('ص')) : '',
      report.avg_handle_seconds != null ? tf('⏱ متوسط مدة الحل: {}', formatSeconds(report.avg_handle_seconds)) : '',
      '',
      t('🏆 ترتيب الفريق:'),
      ...report.ranking.slice(0, 5).map((r, i) => tf('{}. {} — {} رسالة، {} محلولة', i + 1, r.name, r.messages_sent, r.resolved)),
    ].filter((l) => l !== '');
    Share.share({ message: lines.join('\n') }).catch(() => {});
  }, [report]);

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <ManagerHeader
        title={t('تقرير اليوم')}
        sub={t('ملخص أداء الفريق')}
        onBack={onBack}
        icon="bar-chart"
        iconColor="#C4B5FD"
        right={
          report ? (
            <TouchableOpacity style={styles.shareBtn} onPress={shareReport} hitSlop={8}>
              <Ionicons name="share-social" size={20} color="#FFFFFF" />
            </TouchableOpacity>
          ) : undefined
        }
      />

      <View style={styles.dayNav}>
        <TouchableOpacity style={[styles.dayBtn, dark && dl.dayBtn]} onPress={() => setDayOffset((o) => o + 1)}>
          <Ionicons name="chevron-back" size={16} color={Colors.primaryDark} />
          <Text style={styles.dayBtnText}>{t('اللي قبله')}</Text>
        </TouchableOpacity>
        <Text style={[styles.dayLabel, dark && dl.dayLabel]}>{dayLabel}{report?.date ? ` • ${report.date}` : ''}</Text>
        <TouchableOpacity
          style={[styles.dayBtn, dark && dl.dayBtn, dayOffset === 0 && { opacity: 0.35 }]}
          disabled={dayOffset === 0}
          onPress={() => setDayOffset((o) => Math.max(0, o - 1))}
        >
          <Text style={styles.dayBtnText}>{t('اللي بعده')}</Text>
          <Ionicons name="chevron-forward" size={16} color={Colors.primaryDark} />
        </TouchableOpacity>
      </View>

      {loading || !report ? (
        <LoadingCenter label={t('جاري حساب التقرير...')} />
      ) : (
        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <View style={[styles.card, dark && dl.card]}>
            <Text style={[styles.cardTitle, dark && dl.cardTitle]}>{t('الحجم اليومي')}</Text>
            <View style={styles.statsRow}>
              <StatChip label={t('واردة')} value={report.received} color="#1D4ED8" />
              <StatChip label={t('صادرة')} value={report.sent} color={Colors.primary} />
              <StatChip label={t('محلولة')} value={report.resolved} />
              <StatChip label={t('مفتوحة')} value={report.open} color="#D97706" />
            </View>
            <View style={styles.statsRow}>
              <StatChip
                label={t('ذروة الضغط')}
                value={report.peak_hour != null ? tf('{} {}', report.peak_hour > 12 ? report.peak_hour - 12 : report.peak_hour, report.peak_hour >= 12 ? t('م') : t('ص')) : '—'}
              />
              <StatChip label={t('متوسط مدة الحل')} value={formatSeconds(report.avg_handle_seconds)} />
            </View>
          </View>

          <View style={[styles.card, dark && dl.card]}>
            <Text style={[styles.cardTitle, dark && dl.cardTitle]}>{t('ترتيب الفريق (بالرسايل المبعوتة)')}</Text>
            {report.ranking.length === 0 ? (
              <Text style={[styles.emptyText, dark && dl.emptyText]}>{t('مفيش نشاط النهارده')}</Text>
            ) : (
              report.ranking.map((r, i) => (
                <View key={r.id} style={styles.rankRow}>
                  <View style={[styles.rankBadge, dark && dl.rankBadge, i === 0 && styles.rankBadgeTop]}>
                    <Text style={[styles.rankBadgeText, dark && dl.rankBadgeText, i === 0 && styles.rankBadgeTextTop]}>{i + 1}</Text>
                  </View>
                  <Text style={[styles.rankName, dark && dl.rankName]} numberOfLines={1}>{r.name}</Text>
                  <Text style={[styles.rankStat, dark && dl.rankStat]}>{r.messages_sent} {t('رسالة •')} {r.resolved} {t('محلولة')}</Text>
                </View>
              ))
            )}
          </View>
        </ScrollView>
      )}
    </View>
  );
};

const baseStyles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  shareBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayNav: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  dayBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: '#E2E8EA',
  },
  dayBtnText: { fontSize: 12.5, fontWeight: '700', color: Colors.primaryDark },
  dayLabel: { fontSize: 14, fontWeight: '800', color: '#111B21' },
  body: { paddingHorizontal: 14, paddingBottom: 30, gap: 12 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 14, padding: 14, gap: 10 },
  cardTitle: { fontSize: 14.5, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  statsRow: { flexDirection: 'row-reverse', gap: 6 },
  emptyText: { fontSize: 12.5, color: '#8696A0', textAlign: 'center', paddingVertical: 12 },
  rankRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F1F4F5',
  },
  rankBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#F4F6F7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankBadgeTop: { backgroundColor: '#FBBF24' },
  rankBadgeText: { fontSize: 12, fontWeight: '800', color: '#54656F' },
  rankBadgeTextTop: { color: '#78350F' },
  rankName: { flex: 1, fontSize: 14, fontWeight: '700', color: '#111B21', textAlign: 'right' },
  rankStat: { fontSize: 11.5, color: '#8696A0' },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  dayBtn: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  dayLabel: { color: ChatDark.text },
  card: { backgroundColor: ChatDark.surface },
  cardTitle: { color: ChatDark.text },
  emptyText: { color: ChatDark.meta },
  rankBadge: { backgroundColor: ChatDark.surfaceAlt },
  rankBadgeText: { color: ChatDark.textSub },
  rankName: { color: ChatDark.text },
  rankStat: { color: ChatDark.meta },
});
