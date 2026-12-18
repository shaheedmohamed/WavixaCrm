import React from 'react';
import {
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { getLangPref, resolveSystemLang, setLang, t, tf, useDirStyles, type LangPref } from '../services/i18n';

/** Language picker — bottom sheet matching SupportModal. Selecting a row calls
 *  setLang() which persists + notifies; RootShell's key={lang} remount flips
 *  the whole app live (no restart needed). «حسب نظام الجهاز» is the default —
 *  it resolves from the device locale at every cold start. */
interface LanguagePickerModalProps {
  visible: boolean;
  onClose: () => void;
}

const langOptions = (): { lang: LangPref; label: string; sub: string; icon: string }[] => [
  {
    lang: 'system',
    label: t('حسب نظام الجهاز'),
    sub: tf('لغة الجهاز — حاليًا: {}', resolveSystemLang() === 'ar' ? t('العربية') : 'English'),
    icon: 'phone-portrait-outline',
  },
  { lang: 'ar', label: 'العربية', sub: t('واجهة عربية · اتجاه RTL'), icon: 'language' },
  { lang: 'en', label: 'English', sub: t('واجهة إنجليزية · اتجاه LTR'), icon: 'globe-outline' },
];

export const LanguagePickerModal: React.FC<LanguagePickerModalProps> = ({ visible, onClose }) => {
  const styles = useDirStyles(baseStyles);
  const dl = useDirStyles(baseDl);
  const dark = useDarkMode();
  const current = getLangPref();

  const pick = (next: LangPref) => {
    onClose();
    if (next !== getLangPref()) void setLang(next);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.overlay}>
          <TouchableWithoutFeedback>
            <View style={[styles.sheet, dark && dl.sheet]}>
              <View style={[styles.grabber, dark && dl.grabber]} />

              <View style={[styles.iconWrap, dark && dl.iconWrap]}>
                <Ionicons name="language" size={34} color="#0369A1" />
              </View>
              <Text style={[styles.title, dark && dl.title]}>{t('اللغة / Language')}</Text>
              <Text style={[styles.sub, dark && dl.sub]}>
                {t('اختار لغة التطبيق — التبديل بيحصل فورًا من غير إعادة تشغيل')}
              </Text>

              {langOptions().map((o) => {
                const active = current === o.lang;
                return (
                  <TouchableOpacity
                    key={o.lang}
                    style={[styles.option, dark && dl.option, active && styles.optionActive, active && dark && dl.optionActive]}
                    activeOpacity={0.75}
                    onPress={() => pick(o.lang)}
                  >
                    <View style={[styles.optionIcon, { backgroundColor: active ? '#E0F2FE' : dark ? ChatDark.surfaceAlt : '#F4F6F7' }]}>
                      <Ionicons name={o.icon as never} size={20} color={active ? '#0369A1' : dark ? ChatDark.meta : '#8696A0'} />
                    </View>
                    <View style={styles.optionText}>
                      <Text style={[styles.optionLabel, dark && dl.optionLabel]}>{o.label}</Text>
                      <Text style={[styles.optionSub, dark && dl.optionSub]}>{o.sub}</Text>
                    </View>
                    <Ionicons
                      name={active ? 'checkmark-circle' : 'ellipse-outline'}
                      size={24}
                      color={active ? Colors.primary : dark ? ChatDark.hairline : '#D1D5DB'}
                    />
                  </TouchableOpacity>
                );
              })}
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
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
    gap: 8,
  },
  grabber: {
    width: 42,
    height: 5,
    borderRadius: 3,
    backgroundColor: '#E2E8EA',
    marginBottom: 8,
  },
  iconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#E0F2FE',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  title: { fontSize: 19, fontWeight: '800', color: '#111B21' },
  sub: {
    fontSize: 13,
    color: '#54656F',
    textAlign: 'center',
    lineHeight: 19,
    paddingHorizontal: 12,
    marginBottom: 8,
  },
  option: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 12,
    alignSelf: 'stretch',
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: '#E5E7EB',
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  optionActive: {
    borderColor: Colors.primary,
    backgroundColor: Colors.primaryLight,
  },
  optionIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionText: { flex: 1, gap: 1 },
  optionLabel: { fontSize: 15, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  optionSub: { fontSize: 11.5, color: '#8696A0', textAlign: 'right' },
});

// «الوضع الداكن»
const baseDl = StyleSheet.create({
  sheet: { backgroundColor: ChatDark.surface },
  grabber: { backgroundColor: ChatDark.hairline },
  iconWrap: { backgroundColor: ChatDark.surfaceAlt },
  title: { color: ChatDark.text },
  sub: { color: ChatDark.textSub },
  option: { borderColor: ChatDark.hairline },
  optionActive: { backgroundColor: 'rgba(0,168,132,0.14)', borderColor: '#00A884' },
  optionLabel: { color: ChatDark.text },
  optionSub: { color: ChatDark.meta },
});
