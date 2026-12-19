import React from 'react';
import {
  Linking,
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
import { closeLinkConfirm, linkHost, usePendingLink } from '../services/linkConfirm';
import { t, useDirStyles } from '../services/i18n';

/**
 * The «هل فعلاً ترغب بفتح اللينك؟» sheet — mounted once in the root layout.
 * Any user-content link tap anywhere in the app funnels here through
 * requestOpenUrl(); the destination host is spelled out loud («facebook.com»)
 * with the full href underneath so a disguised link can't hide behind anchor
 * text, and only «فتح الرابط» performs the actual Linking.openURL.
 */
export const LinkConfirmHost: React.FC = () => {
  const styles = useDirStyles(baseStyles);
  const dl = useDirStyles(baseDl);
  const dark = useDarkMode();
  const pending = usePendingLink();

  const confirm = () => {
    const url = pending?.url;
    closeLinkConfirm();
    if (url) Linking.openURL(url).catch(() => {});
  };

  return (
    <Modal visible={!!pending} transparent animationType="fade" onRequestClose={closeLinkConfirm}>
      <TouchableWithoutFeedback onPress={closeLinkConfirm}>
        <View style={styles.overlay}>
          <TouchableWithoutFeedback>
            <View style={[styles.sheet, dark && dl.sheet]}>
              <View style={[styles.grabber, dark && dl.grabber]} />

              <View style={[styles.iconWrap, dark && dl.iconWrap]}>
                <Ionicons name="link" size={30} color="#0EA5E9" />
              </View>
              <Text style={[styles.title, dark && dl.title]}>{t('فتح رابط خارجي؟')}</Text>
              <Text style={[styles.sub, dark && dl.sub]}>
                {t('الرابط ده هيفتح في المتصفح بره التطبيق — افتحه بس لو واثق في المصدر')}
              </Text>

              {pending ? (
                <View style={[styles.urlCard, dark && dl.urlCard]}>
                  <View style={styles.urlHostRow}>
                    <Ionicons name="globe-outline" size={17} color={dark ? '#53BDEB' : '#027EB5'} />
                    <Text style={[styles.urlHost, dark && dl.urlHost]} numberOfLines={1}>
                      {linkHost(pending.url)}
                    </Text>
                  </View>
                  <Text style={[styles.urlFull, dark && dl.urlFull]} numberOfLines={2}>
                    {pending.url}
                  </Text>
                </View>
              ) : null}

              <TouchableOpacity style={styles.primaryBtn} activeOpacity={0.8} onPress={confirm}>
                <Ionicons name="open-outline" size={19} color="#FFFFFF" />
                <Text style={styles.primaryBtnTitle}>{t('فتح الرابط')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.cancelBtn, dark && dl.cancelBtn]}
                activeOpacity={0.75}
                onPress={closeLinkConfirm}
              >
                <Text style={[styles.cancelBtnTitle, dark && dl.cancelBtnTitle]}>{t('إلغاء')}</Text>
              </TouchableOpacity>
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
    width: 60,
    height: 60,
    borderRadius: 30,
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
  },
  urlCard: {
    alignSelf: 'stretch',
    backgroundColor: '#F4F6F7',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 5,
    marginTop: 4,
    marginBottom: 6,
  },
  urlHostRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 7,
  },
  urlHost: {
    flex: 1,
    fontSize: 16,
    fontWeight: '800',
    color: '#027EB5',
    textAlign: 'right',
  },
  urlFull: {
    fontSize: 11.5,
    color: '#8696A0',
    textAlign: 'right',
    lineHeight: 16,
  },
  primaryBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    alignSelf: 'stretch',
    backgroundColor: Colors.primary,
    borderRadius: 14,
    paddingVertical: 13,
  },
  primaryBtnTitle: { fontSize: 15.5, fontWeight: '800', color: '#FFFFFF' },
  cancelBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'stretch',
    borderRadius: 14,
    paddingVertical: 12,
    backgroundColor: '#F4F6F7',
  },
  cancelBtnTitle: { fontSize: 15, fontWeight: '700', color: '#54656F' },
});

// «الوضع الداكن»
const baseDl = StyleSheet.create({
  sheet: { backgroundColor: ChatDark.surface },
  grabber: { backgroundColor: ChatDark.hairline },
  iconWrap: { backgroundColor: ChatDark.surfaceAlt },
  title: { color: ChatDark.text },
  sub: { color: ChatDark.textSub },
  urlCard: { backgroundColor: ChatDark.surfaceAlt },
  urlHost: { color: '#53BDEB' },
  urlFull: { color: ChatDark.meta },
  cancelBtn: { backgroundColor: ChatDark.surfaceAlt },
  cancelBtnTitle: { color: ChatDark.textSub },
});
