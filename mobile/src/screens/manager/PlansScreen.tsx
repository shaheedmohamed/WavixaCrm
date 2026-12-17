import React, { useCallback, useEffect, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import {
  Alert,
  Linking,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, ChatDark} from '../../constants/theme';
import { EmptyState, LoadingCenter, ManagerHeader, Pill } from './managerUi';
import { CrmPlan, getPlans, PlansData, purchaseAddon, subscribePlan } from '../../services/managerService';
import { t, tf, useDirStyles } from '../../services/i18n';

const featureList = (p: CrmPlan): string[] => {
  if (Array.isArray(p.features)) return p.features.filter((f): f is string => typeof f === 'string');
  if (p.features && typeof p.features === 'object') return Object.entries(p.features).filter(([, v]) => !!v).map(([k]) => k);
  return [];
};

export const PlansScreen: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const dl = useDirStyles(baseDl);
  const st = useDirStyles(baseSt);
  const [data, setData] = useState<PlansData | null>(null);
  const dark = useDarkMode();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [period, setPeriod] = useState<'monthly' | 'yearly'>('monthly');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (initial = false) => {
    if (initial) setLoading(true);
    try { setData(await getPlans()); } catch { /* keep old */ }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    Promise.resolve().then(() => load(true));
  }, [load]);

  const subscribe = (plan: CrmPlan) =>
    Alert.alert(t('تأكيد الاشتراك'), tf('الاشتراك في باقة "{}"؟', plan.name_ar || plan.name), [
      { text: t('إلغاء'), style: 'cancel' },
      {
        text: t('اشتراك'), onPress: async () => {
          setBusy(true);
          try {
            const r = await subscribePlan({ plan_id: plan.id, billing_period: period });
            Alert.alert(r.message || (r.success ? t('تم الاشتراك') : t('تعذر الاشتراك')));
            void load();
          } catch (e) { Alert.alert(t('فشل الاشتراك'), e instanceof Error ? e.message : t('تواصل مع الدعم')); }
          setBusy(false);
        },
      },
    ]);

  const buyAddon = (key: string, name: string) =>
    Alert.alert(t('شراء إضافة'), tf('شراء "{}"؟', name), [
      { text: t('إلغاء'), style: 'cancel' },
      {
        text: t('شراء'), onPress: async () => {
          setBusy(true);
          try {
            const r = await purchaseAddon({ addon: key });
            Alert.alert(r.message || t('تم'));
            void load();
          } catch { Alert.alert(t('فشل الشراء')); }
          setBusy(false);
        },
      },
    ]);

  const plans = period === 'monthly' ? (data?.monthly ?? []) : (data?.yearly ?? []);
  const addonList = Array.isArray(data?.addons)
    ? data.addons
    : Object.entries(data?.addons ?? {}).map(([key, v]) => ({ key, ...v }));

  const renderPlan = (p: CrmPlan) => {
    const feats = featureList(p).slice(0, 6);
    return (
      <View key={p.id} style={[st.planCard, dark && dl.planCard]}>
        <View style={st.planHead}>
          <View style={st.priceWrap}>
            <Text style={st.price}>{p.price} <Text style={[st.currency, dark && dl.currency]}>{p.currency || 'EGP'}</Text></Text>
            <Text style={[st.period, dark && dl.period]}>{period === 'monthly' ? t('/ شهريًا') : t('/ سنويًا')}</Text>
          </View>
          <Text style={[st.planName, dark && dl.planName]}>{p.name_ar || p.name}</Text>
        </View>
        {(p.description_ar || p.description) ? (
          <Text style={[st.planDesc, dark && dl.planDesc]}>{p.description_ar || p.description}</Text>
        ) : null}
        <View style={st.limitsRow}>
          {p.max_devices != null && (
            <View style={[st.limitChip, dark && dl.limitChip]}><Text style={[st.limitText, dark && dl.limitText]}>{p.max_devices} {t('أجهزة')}</Text></View>
          )}
          {p.max_agents != null && (
            <View style={[st.limitChip, dark && dl.limitChip]}><Text style={[st.limitText, dark && dl.limitText]}>{p.max_agents} {t('موظفين')}</Text></View>
          )}
        </View>
        {feats.map((f) => (
          <View key={f} style={st.featRow}>
            <Text style={[st.featText, dark && dl.featText]} numberOfLines={1}>{f}</Text>
            <Ionicons name="checkmark-circle" size={16} color={Colors.primary} />
          </View>
        ))}
        <TouchableOpacity style={[st.subBtn, busy && { opacity: 0.6 }]} disabled={busy} onPress={() => subscribe(p)}>
          <Text style={st.subBtnText}>{t('اشترك الآن')}</Text>
        </TouchableOpacity>
      </View>
    );
  };

  return (
    <View style={[st.safeArea, dark && dl.safeArea]}>
      <ManagerHeader title={t('الباقات والاشتراك')} sub={t('خطط أسعار CareBot')} icon="diamond" onBack={onBack} />
      {loading ? <LoadingCenter /> : (
        <ScrollView
          contentContainerStyle={st.wrap}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} colors={[Colors.primary]} />}
        >
          {data?.current && (
            <View style={st.currentCard}>
              <Ionicons name="ribbon" size={22} color={Colors.primary} />
              <View style={{ flex: 1, alignItems: 'flex-end' }}>
                <Text style={[st.currentTitle, dark && dl.currentTitle]}>{data.current.plan_name || t('اشتراكك الحالي')}</Text>
                <Text style={[st.currentMeta, dark && dl.currentMeta]}>
                  {[
                    data.current.devices_used != null && data.current.max_devices != null ? tf('أجهزة: {}/{}', data.current.devices_used, data.current.max_devices) : null,
                    data.current.agents_used != null && data.current.max_agents != null ? tf('موظفين: {}/{}', data.current.agents_used, data.current.max_agents) : null,
                  ].filter(Boolean).join('  •  ') || t('تفاصيل الاشتراك')}
                </Text>
              </View>
            </View>
          )}

          <View style={st.periodRow}>
            <Pill label={t('شهري')} active={period === 'monthly'} onPress={() => setPeriod('monthly')} />
            <Pill label={t('سنوي')} active={period === 'yearly'} onPress={() => setPeriod('yearly')} />
          </View>

          {plans.length === 0
            ? <EmptyState icon="diamond-outline" title={t('مفيش باقات')} sub={t('الباقات مش متاحة دلوقتي')} />
            : plans.map(renderPlan)}

          {addonList.length > 0 && (
            <>
              <Text style={[st.sectionTitle, dark && dl.sectionTitle]}>{t('الإضافات')}</Text>
              {addonList.map((a, i) => (
                <View key={a.key || i} style={[st.addonCard, dark && dl.addonCard]}>
                  <TouchableOpacity style={[st.addonBtn, dark && dl.addonBtn]} disabled={busy} onPress={() => buyAddon(a.key || '', a.name_ar || a.name || '')}>
                    <Text style={st.addonBtnText}>{t('شراء')}</Text>
                  </TouchableOpacity>
                  <View style={{ flex: 1, alignItems: 'flex-end' }}>
                    <Text style={[st.addonName, dark && dl.addonName]}>{a.name_ar || a.name}</Text>
                    {a.price != null && <Text style={[st.addonMeta, dark && dl.addonMeta]}>{a.price} EGP</Text>}
                  </View>
                  <Ionicons name="add-circle" size={20} color="#6D28D9" />
                </View>
              ))}
            </>
          )}

          {data?.whatsappUrl && (
            <TouchableOpacity style={st.salesCard} onPress={() => void Linking.openURL(data.whatsappUrl!)}>
              <Ionicons name="logo-whatsapp" size={20} color="#25D366" />
              <Text style={st.salesText}>{t('محتاج باقة مخصصة؟ كلم المبيعات واتساب')}</Text>
            </TouchableOpacity>
          )}
        </ScrollView>
      )}
    </View>
  );
};

const baseSt = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  wrap: { padding: 14, gap: 12, paddingBottom: 30 },
  currentCard: { flexDirection: 'row-reverse', alignItems: 'center', gap: 12, backgroundColor: '#FFF', borderRadius: 14, padding: 14, borderWidth: 1, borderColor: Colors.primary + '55' },
  currentTitle: { fontSize: 14.5, fontWeight: '800', color: '#111B21' },
  currentMeta: { fontSize: 12, color: '#667781', marginTop: 3 },
  periodRow: { flexDirection: 'row-reverse', gap: 8, justifyContent: 'center' },
  sectionTitle: { fontSize: 13, fontWeight: '800', color: '#54656F', textAlign: 'right', marginTop: 6 },
  planCard: { backgroundColor: '#FFF', borderRadius: 14, padding: 16, borderWidth: 1, borderColor: '#E6EAEE' },
  planHead: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  planName: { fontSize: 16, fontWeight: '800', color: '#111B21' },
  priceWrap: { alignItems: 'flex-start' },
  price: { fontSize: 18, fontWeight: '800', color: Colors.primary },
  currency: { fontSize: 11, fontWeight: '700', color: '#8696A0' },
  period: { fontSize: 10.5, color: '#8696A0' },
  planDesc: { fontSize: 12, color: '#667781', textAlign: 'right', marginBottom: 8, lineHeight: 18 },
  limitsRow: { flexDirection: 'row-reverse', gap: 8, marginBottom: 10 },
  limitChip: { backgroundColor: '#F0F2F5', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 },
  limitText: { fontSize: 11, fontWeight: '700', color: '#54656F' },
  featRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8, paddingVertical: 3 },
  featText: { flex: 1, fontSize: 12.5, color: '#374151', textAlign: 'right' },
  subBtn: { backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 11, alignItems: 'center', marginTop: 12 },
  subBtnText: { color: '#FFF', fontSize: 14, fontWeight: '800' },
  addonCard: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10, backgroundColor: '#FFF', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#E6EAEE' },
  addonName: { fontSize: 13.5, fontWeight: '700', color: '#111B21' },
  addonMeta: { fontSize: 11.5, color: '#667781', marginTop: 2 },
  addonBtn: { backgroundColor: '#EDE9FE', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 7 },
  addonBtnText: { fontSize: 12, fontWeight: '800', color: '#6D28D9' },
  salesCard: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14, borderRadius: 12, borderWidth: 1, borderColor: '#25D36655', backgroundColor: '#F0FFF6' },
  salesText: { fontSize: 12.5, fontWeight: '700', color: '#0E7C45' },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  currentTitle: { color: ChatDark.text },
  currentMeta: { color: ChatDark.textSub },
  sectionTitle: { color: ChatDark.textSub },
  planCard: { borderColor: ChatDark.hairline },
  planName: { color: ChatDark.text },
  currency: { color: ChatDark.meta },
  period: { color: ChatDark.meta },
  planDesc: { color: ChatDark.textSub },
  limitChip: { backgroundColor: ChatDark.surfaceAlt },
  limitText: { color: ChatDark.textSub },
  featText: { color: ChatDark.text },
  addonCard: { borderColor: ChatDark.hairline },
  addonName: { color: ChatDark.text },
  addonMeta: { color: ChatDark.textSub },
  addonBtn: { backgroundColor: 'rgba(124,58,237,0.18)' },
});
