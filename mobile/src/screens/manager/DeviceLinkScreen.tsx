import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useDarkMode } from '../../hooks/useDarkMode';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { Colors, ChatDark} from '../../constants/theme';
import { ManagerHeader } from './managerUi';
import { getDeviceStatus, initDevice, LinkedDeviceInit } from '../../services/managerService';
import { isRTL, t, useDirStyles } from '../../services/i18n';

type Phase = 'form' | 'linking' | 'connected';

// The pairing code binds to the WhatsApp account of the number typed here —
// it MUST be the full international digits. Users type Egyptian numbers in
// local shape (0102…) or drop the country code entirely; both register the
// code against a nonexistent account → WhatsApp says "Couldn't link device".
const normalizePairPhone = (raw: string): string => {
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0') && d.length === 11) d = '20' + d.slice(1);
  if (d.length === 10 && d.startsWith('1')) d = '20' + d;
  return d;
};

export const DeviceLinkScreen: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const dl = useDirStyles(baseDl);
  const s = useDirStyles(baseS);
  const [phase, setPhase] = useState<Phase>('form');
  const dark = useDarkMode();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [device, setDevice] = useState<LinkedDeviceInit | null>(null);
  const [status, setStatus] = useState('pending');
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (timer.current) { clearInterval(timer.current); timer.current = null; }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const start = async (usePhone: boolean) => {
    if (busy) return;
    const normalizedPhone = usePhone ? normalizePairPhone(phone) : '';
    if (usePhone && normalizedPhone.length < 11) {
      Alert.alert(t('رقم غير مكتمل'), t('اكتب الرقم بالكود الدولي كاملًا بدون + — مثال: 201024520482'));
      return;
    }
    setBusy(true);
    try {
      const res = await initDevice({
        device_name: name.trim() || undefined,
        phone_number: normalizedPhone || undefined,
      });
      if (!res.device) {
        Alert.alert(t('تعذر إنشاء الجهاز'), res.message || t('حاول مرة أخرى'));
        return;
      }
      setDevice(res.device);
      setStatus(res.device.status || 'pending');
      setPhase('linking');
      timer.current = setInterval(async () => {
        try {
          const s = await getDeviceStatus(res.device!.id);
          setStatus(s.status);
          if (s.qr || s.pairingCode) {
            setDevice((prev) => prev ? { ...prev, qr: s.qr ?? prev.qr, pairingCode: s.pairingCode ?? prev.pairingCode } : prev);
          }
          if (s.status === 'connected') {
            stopPolling();
            setPhase('connected');
          }
        } catch { /* keep polling */ }
      }, 3000);
    } catch (e) {
      Alert.alert(t('خطأ'), e instanceof Error ? e.message : t('تعذر الاتصال بالسيرفر'));
    } finally {
      setBusy(false);
    }
  };

  const qrUri = device?.qr
    ? (device.qr.startsWith('data:') ? device.qr : `data:image/png;base64,${device.qr}`)
    : null;

  return (
    <View style={[s.safeArea, dark && dl.safeArea]}>
      <ManagerHeader title={t('ربط رقم واتساب')} sub={phase === 'linking' ? t('امسح الكود من تليفونك') : t('إضافة جهاز جديد')} icon="qr-code" onBack={() => { stopPolling(); onBack(); }} />
      <ScrollView contentContainerStyle={s.wrap}>

        {phase === 'form' && (
          <View style={[s.card, dark && dl.card]}>
            <Text style={[s.label, dark && dl.label]}>{t('اسم الجهاز (اختياري)')}</Text>
            <TextInput
              style={[s.input, dark && dl.input]}
              value={name}
              onChangeText={setName}
              placeholder={t('مثال: جهاز المبيعات')}
              placeholderTextColor="#9AA5AB"
              textAlign={isRTL() ? 'right' : 'left'}
            />
            <Text style={[s.label, dark && dl.label, { marginTop: 14 }]}>{t('رقم التليفون (لكود الربط — اختياري)')}</Text>
            <TextInput
              style={[s.input, dark && dl.input]}
              value={phone}
              onChangeText={setPhone}
              placeholder={t('بالكود الدولي — مثال: 201024520482')}
              placeholderTextColor="#9AA5AB"
              keyboardType="phone-pad"
              textAlign={isRTL() ? 'right' : 'left'}
            />
            <TouchableOpacity style={[s.primaryBtn, busy && { opacity: 0.6 }]} onPress={() => start(false)} disabled={busy}>
              {busy ? <ActivityIndicator color="#FFF" /> : <Text style={s.primaryBtnText}>{t('إنشاء QR للربط')}</Text>}
            </TouchableOpacity>
            {phone.trim().length >= 8 ? (
              <TouchableOpacity style={[s.altBtn, dark && dl.altBtn]} onPress={() => start(true)} disabled={busy}>
                <Text style={[s.altBtnText, dark && dl.altBtnText]}>{t('الربط بكود تليفون بدلًا من QR')}</Text>
              </TouchableOpacity>
            ) : null}
            <Text style={[s.hint, dark && dl.hint]}>{t('هيتم إنشاء جهاز جديد وعرض كود الربط — امسحه من واتساب')} {`<`} {t('الأجهزة المرتبطة')}</Text>
          </View>
        )}

        {phase === 'linking' && device && (
          <View style={[s.card, dark && dl.card]}>
            <View style={s.statusRow}>
              <Text style={[s.statusText, dark && dl.statusText]}>{status === 'pending' ? t('في انتظار المسح...') : status}</Text>
              <ActivityIndicator size="small" color={Colors.primary} />
            </View>
            {device.pairingCode ? (
              <View style={s.codeBox}>
                <Text style={[s.codeLabel, dark && dl.codeLabel]}>{t('كود الربط — أدخله في واتساب')}</Text>
                <Text style={[s.codeValue, dark && dl.codeValue]}>{device.pairingCode}</Text>
                <TouchableOpacity
                  style={s.copyBtn}
                  onPress={() => { void Clipboard.setStringAsync(device.pairingCode!); Alert.alert(t('تم النسخ')); }}
                >
                  <Ionicons name="copy-outline" size={16} color={Colors.primary} />
                  <Text style={s.copyText}>{t('نسخ الكود')}</Text>
                </TouchableOpacity>
              </View>
            ) : qrUri ? (
              <View style={s.qrBox}>
                <Image source={{ uri: qrUri }} style={s.qr} contentFit="contain" />
                <Text style={[s.qrHint, dark && dl.qrHint]}>{t('واتساب ← الأجهزة المرتبطة ← ربط جهاز ← امسح الكود')}</Text>
              </View>
            ) : (
              <View style={s.qrBox}>
                <ActivityIndicator size="large" color={Colors.primary} />
                <Text style={[s.qrHint, dark && dl.qrHint]}>{t('جاري تجهيز كود الربط...')}</Text>
              </View>
            )}
            <TouchableOpacity
              style={[s.altBtn, dark && dl.altBtn]}
              onPress={() => { stopPolling(); setPhase('form'); setDevice(null); }}
            >
              <Text style={[s.altBtnText, dark && dl.altBtnText]}>{t('إلغاء والرجوع')}</Text>
            </TouchableOpacity>
          </View>
        )}

        {phase === 'connected' && device && (
          <View style={[s.card, dark && dl.card, { alignItems: 'center' }]}>
            <View style={s.doneIcon}>
              <Ionicons name="checkmark" size={40} color="#FFF" />
            </View>
            <Text style={[s.doneTitle, dark && dl.doneTitle]}>{t('تم الربط بنجاح')}</Text>
            <Text style={[s.doneSub, dark && dl.doneSub]}>{device.device_name} {t('— الجهاز متصل وبيجهّز المحادثات')}</Text>
            <TouchableOpacity style={s.primaryBtn} onPress={() => { stopPolling(); onBack(); }}>
              <Text style={s.primaryBtnText}>{t('العودة للأجهزة')}</Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>
    </View>
  );
};

const baseS = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F0F2F5' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E6EAEE',
  },
  primaryBtn: {
    marginTop: 14,
    backgroundColor: Colors.primary,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryBtnText: { color: '#FFF', fontSize: 14, fontWeight: '800' },
  wrap: { padding: 14, gap: 12 },
  label: { fontSize: 12.5, fontWeight: '700', color: '#54656F', textAlign: 'right', marginBottom: 6 },
  input: {
    backgroundColor: '#F4F6F7',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8EA',
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#111B21',
  },
  hint: { fontSize: 11.5, color: '#8696A0', textAlign: 'center', marginTop: 12, lineHeight: 17 },
  altBtn: { marginTop: 10, paddingVertical: 11, alignItems: 'center', borderRadius: 10, borderWidth: 1, borderColor: '#E2E8EA' },
  altBtnText: { fontSize: 13, fontWeight: '700', color: '#54656F' },
  statusRow: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 },
  statusText: { fontSize: 13, fontWeight: '700', color: '#54656F' },
  qrBox: { alignItems: 'center', paddingVertical: 10, gap: 12 },
  qr: { width: 240, height: 240, borderRadius: 12, backgroundColor: '#FFF' },
  qrHint: { fontSize: 12, color: '#8696A0', textAlign: 'center', lineHeight: 18 },
  codeBox: { alignItems: 'center', paddingVertical: 16, gap: 10 },
  codeLabel: { fontSize: 12.5, color: '#667781', fontWeight: '600' },
  codeValue: { fontSize: 30, fontWeight: '800', color: '#111B21', letterSpacing: 2 },
  copyBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8, paddingHorizontal: 16, borderRadius: 18, backgroundColor: '#E8F5F0' },
  copyText: { fontSize: 12.5, fontWeight: '700', color: Colors.primary },
  doneIcon: { width: 72, height: 72, borderRadius: 36, backgroundColor: '#25D366', alignItems: 'center', justifyContent: 'center', marginVertical: 10 },
  doneTitle: { fontSize: 17, fontWeight: '800', color: '#111B21' },
  doneSub: { fontSize: 12.5, color: '#667781', marginTop: 6, marginBottom: 16, textAlign: 'center' },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  card: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  label: { color: ChatDark.textSub },
  input: { backgroundColor: ChatDark.surfaceAlt, borderColor: ChatDark.hairline, color: ChatDark.text },
  hint: { color: ChatDark.meta },
  altBtn: { borderColor: ChatDark.hairline },
  altBtnText: { color: ChatDark.textSub },
  statusText: { color: ChatDark.textSub },
  qrHint: { color: ChatDark.meta },
  codeLabel: { color: ChatDark.textSub },
  codeValue: { color: ChatDark.text },
  doneTitle: { color: ChatDark.text },
  doneSub: { color: ChatDark.textSub },
});
