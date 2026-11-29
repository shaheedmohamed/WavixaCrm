import React, { useCallback, useState } from 'react';
import {
  Image,
  Linking,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Application from 'expo-application';
import { useAuth } from '../context/AuthContext';
import { Colors } from '../constants/theme';

/** App support entry-point — the single place every "تواصل مع الدعم" affordance
 *  opens. WhatsApp first (this IS a WhatsApp product), direct call second,
 *  copy-number third. The wa.me text ships the account + build info so
 *  support doesn't have to ask for it. */
const SUPPORT_PHONE_LOCAL = '01024520482';
const SUPPORT_PHONE_INTL = '201024520482';

interface SupportModalProps {
  visible: boolean;
  onClose: () => void;
}

export const SupportModal: React.FC<SupportModalProps> = ({ visible, onClose }) => {
  const { user } = useAuth();
  const [copied, setCopied] = useState(false);

  const openWhatsApp = useCallback(() => {
    const version = Application.nativeApplicationVersion ?? '';
    const build = Application.nativeBuildVersion ?? '';
    const text = [
      'أهلًا فريق دعم CareBot 👋',
      'محتاج مساعدة في التطبيق.',
      '',
      `الحساب: ${user?.email ?? '—'}`,
      version ? `الإصدار: ${version} (${build})` : '',
    ].filter(Boolean).join('\n');
    const url = `https://wa.me/${SUPPORT_PHONE_INTL}?text=${encodeURIComponent(text)}`;
    Linking.openURL(url).catch(() => {});
    onClose();
  }, [user, onClose]);

  const callSupport = useCallback(() => {
    Linking.openURL(`tel:+${SUPPORT_PHONE_INTL}`).catch(() => {});
    onClose();
  }, [onClose]);

  const copyNumber = useCallback(async () => {
    try {
      await Clipboard.setStringAsync(SUPPORT_PHONE_LOCAL);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  }, []);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.overlay}>
          <TouchableWithoutFeedback>
            <View style={styles.sheet}>
              <View style={styles.grabber} />

              <View style={styles.logoWrap}>
                <Image source={require('../../assets/logo.png')} style={styles.logo} />
              </View>
              <Text style={styles.title}>دعم CareBot</Text>
              <Text style={styles.sub}>
                فريق الدعم جاهز يساعدك — ابعتلنا وهنرد عليك في أقرب وقت
              </Text>

              <TouchableOpacity style={styles.primaryBtn} activeOpacity={0.8} onPress={openWhatsApp}>
                <MaterialCommunityIcons name="whatsapp" size={22} color="#FFFFFF" />
                <View style={styles.btnTextWrap}>
                  <Text style={styles.primaryBtnTitle}>راسلنا على واتساب</Text>
                  <Text style={styles.primaryBtnSub}>رسالتك هتوصل جاهزة ببيانات حسابك</Text>
                </View>
                <Ionicons name="chevron-back" size={17} color="rgba(255,255,255,0.75)" />
              </TouchableOpacity>

              <View style={styles.secondaryRow}>
                <TouchableOpacity style={styles.secondaryBtn} activeOpacity={0.75} onPress={callSupport}>
                  <Ionicons name="call" size={18} color={Colors.primaryDark} />
                  <Text style={styles.secondaryBtnText}>اتصال مباشر</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.secondaryBtn} activeOpacity={0.75} onPress={copyNumber}>
                  <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={18} color={copied ? '#059669' : Colors.primaryDark} />
                  <Text style={[styles.secondaryBtnText, copied && { color: '#059669' }]}>
                    {copied ? 'اتنسخ' : 'نسخ الرقم'}
                  </Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.phoneLine}>
                رقم الدعم: <Text style={styles.phoneNumber}>0102 452 0482</Text>
              </Text>
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 22,
    paddingBottom: 34,
    paddingTop: 10,
    alignItems: 'center',
    gap: 10,
  },
  grabber: {
    width: 42,
    height: 5,
    borderRadius: 3,
    backgroundColor: '#E2E8EA',
    marginBottom: 6,
  },
  logoWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#F4F6F7',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    marginTop: 4,
  },
  logo: { width: 68, height: 68, borderRadius: 34 },
  title: { fontSize: 19, fontWeight: '800', color: '#111B21' },
  sub: {
    fontSize: 13,
    color: '#54656F',
    textAlign: 'center',
    lineHeight: 19,
    paddingHorizontal: 12,
  },
  primaryBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#25D366',
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 13,
    alignSelf: 'stretch',
    marginTop: 10,
  },
  btnTextWrap: { flex: 1, gap: 1 },
  primaryBtnTitle: { color: '#FFFFFF', fontSize: 15, fontWeight: '800', textAlign: 'right' },
  primaryBtnSub: { color: 'rgba(255,255,255,0.8)', fontSize: 11, textAlign: 'right' },
  secondaryRow: {
    flexDirection: 'row-reverse',
    gap: 10,
    alignSelf: 'stretch',
  },
  secondaryBtn: {
    flex: 1,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    backgroundColor: Colors.primaryLight,
    borderRadius: 12,
    paddingVertical: 12,
  },
  secondaryBtnText: { fontSize: 13.5, fontWeight: '700', color: Colors.primaryDark },
  phoneLine: { fontSize: 12, color: '#8696A0', marginTop: 6 },
  phoneNumber: { fontWeight: '800', color: '#111B21', letterSpacing: 0.5 },
});
