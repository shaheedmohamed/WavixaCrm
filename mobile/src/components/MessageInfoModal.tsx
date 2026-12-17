import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  Pressable,
} from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Message } from '../types/crm';
import { ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { t, useDirStyles } from '../services/i18n';

const toDate = (v: string | number | null | undefined): Date | null => {
  if (v == null) return null;
  const d = typeof v === 'number' ? new Date(v > 1e11 ? v : v * 1000) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

const fmtTime = (d: Date) =>
  `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;

const fmtDay = (d: Date) =>
  `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;

const fmtStamp = (d: Date | null) => (d ? `${fmtTime(d)} — ${fmtDay(d)}` : '—');

const statusLabel = (): Record<string, string> => ({
  pending: t('قيد الإرسال (لم يخرج من التطبيق بعد)'),
  queued: t('في طابور الإرسال (لم يخرج من الخادم بعد)'),
  processing: t('جاري الإرسال إلى واتساب'),
  retrying: t('جاري إعادة المحاولة'),
  ambiguous: t('معلّق — جاري التحقق من الوصول لواتساب'),
  sent: t('تم الإرسال لخادم واتساب (في انتظار وصوله لهاتف العميل)'),
  delivered: t('تم التوصيل لهاتف العميل'),
  read: t('تمت القراءة'),
  failed: t('فشل الإرسال'),
});

/**
 * WhatsApp "Message info" — per-message delivery timeline so the agent can
 * see exactly when the customer's device received it and when it was read.
 * Outgoing messages only (incoming rows have no delivery semantics).
 */
export const MessageInfoModal: React.FC<{
  message: Message | null;
  onClose: () => void;
}> = ({ message, onClose }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const dark = useDarkMode();
  if (!message) return null;

  const sentAt =
    toDate(message.sent_at as any) ?? toDate(message.timestamp as any) ?? toDate(message.created_at as any);
  const deliveredAt = toDate(message.delivered_at as any);
  const readAt = toDate(message.read_at as any);
  const status = String(message.status || 'pending');
  const reachedServer = ['sent', 'delivered', 'read'].includes(status);

  const rows = [
    {
      icon: <Ionicons name="checkmark" size={22} color={reachedServer ? (dark ? ChatDark.meta : '#8696A0') : (dark ? ChatDark.hairline : '#C6CDD2')} />,
      label: t('وصل لخادم واتساب'),
      time: reachedServer ? fmtStamp(sentAt) : '—',
      active: reachedServer,
    },
    {
      icon: <Ionicons name="checkmark-done" size={22} color={readAt || deliveredAt ? (dark ? ChatDark.meta : '#8696A0') : (dark ? ChatDark.hairline : '#C6CDD2')} />,
      label: t('تم التوصيل'),
      time: fmtStamp(deliveredAt),
      active: !!deliveredAt,
    },
    {
      icon: <Ionicons name="checkmark-done" size={22} color={readAt ? '#53BDEB' : (dark ? ChatDark.hairline : '#C6CDD2')} />,
      label: t('تمت القراءة'),
      time: fmtStamp(readAt),
      active: !!readAt,
    },
  ];

  const previewText =
    message.message ||
    ({ image: t('📷 صورة'), video: t('🎥 فيديو'), audio: t('🎵 صوت'), voice: t('🎵 تسجيل صوتي'), document: t('📄 ملف'), sticker: t('ملصق') } as Record<string, string>)[
      String(message.message_type)
    ] ||
    t('رسالة');

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          style={[styles.sheet, dark && dl.sheet, { paddingBottom: Math.max(insets.bottom, 14) + 8 }]}
          onPress={() => {}}
        >
          <View style={[styles.grabber, dark && dl.grabber]} />
          <Text style={[styles.title, dark && dl.title]}>{t('معلومات الرسالة')}</Text>

          {/* Mini bubble preview */}
          <View style={styles.bubbleWrap}>
            <View style={[styles.bubble, dark && dl.bubble]}>
              <Text style={[styles.bubbleText, dark && dl.bubbleText]} numberOfLines={4}>
                {previewText}
              </Text>
            </View>
          </View>

          {rows.map((r) => (
            <View key={r.label} style={[styles.row, dark && dl.row]}>
              <View style={styles.rowTexts}>
                <Text style={[styles.rowLabel, dark && dl.rowLabel]}>{r.label}</Text>
                <Text style={[styles.rowTime, dark && dl.rowTime, !r.active && (dark ? dl.rowTimeDim : styles.rowTimeDim)]}>
                  {r.time}
                </Text>
              </View>
              {r.icon}
            </View>
          ))}

          {(status === 'failed' || status === 'ambiguous') && (
            <View style={styles.failedRow}>
              <MaterialCommunityIcons
                name={status === 'ambiguous' ? 'clock-alert-outline' : 'alert-circle-outline'}
                size={18}
                color={status === 'ambiguous' ? '#D97706' : '#EF4444'}
              />
              <Text style={[styles.failedText, status === 'ambiguous' && { color: '#D97706' }]}>
                {message.error_message ||
                  (status === 'ambiguous'
                    ? t('الرسالة في انتظار التأكد من خادم واتساب')
                    : t('فشل الإرسال — الرسالة لم تصل لخادم واتساب'))}
              </Text>
            </View>
          )}

          {message.revoked_at ? (
            <View style={styles.failedRow}>
              <MaterialCommunityIcons name="delete-outline" size={18} color={dark ? ChatDark.meta : '#8696A0'} />
              <Text style={[styles.failedText, { color: dark ? ChatDark.meta : '#8696A0' }]}>
                {t('حُذفت للجميع')} {fmtStamp(toDate(message.revoked_at as any))}
              </Text>
            </View>
          ) : null}

          <View style={[styles.statusLine, dark && dl.statusLine]}>
            <Text style={[styles.statusText, dark && dl.statusText]}>
              {t('الحالة الحالية:')} {statusLabel()[status] || status}
            </Text>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 18,
    paddingTop: 10,
    maxHeight: '75%',
  },
  grabber: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#D7DEE2',
    marginBottom: 12,
  },
  title: {
    fontSize: 16,
    fontWeight: '800',
    color: '#111B21',
    textAlign: 'center',
    marginBottom: 14,
  },
  bubbleWrap: {
    alignItems: 'flex-start',
    marginBottom: 16,
  },
  bubble: {
    backgroundColor: '#D9FDD3',
    borderRadius: 12,
    borderTopLeftRadius: 4,
    paddingHorizontal: 12,
    paddingVertical: 9,
    maxWidth: '85%',
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  bubbleText: {
    fontSize: 14.5,
    color: '#111B21',
    lineHeight: 20,
    textAlign: 'right',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E9EDEF',
  },
  rowTexts: { flex: 1 },
  rowLabel: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#111B21',
    textAlign: 'right',
  },
  rowTime: {
    fontSize: 12.5,
    color: '#54656F',
    marginTop: 3,
    textAlign: 'right',
  },
  rowTimeDim: { color: '#B7C0C6' },
  failedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
  },
  failedText: {
    fontSize: 13,
    color: '#EF4444',
    textAlign: 'right',
    flex: 1,
  },
  statusLine: {
    marginTop: 8,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E9EDEF',
  },
  statusText: {
    fontSize: 12.5,
    color: '#8696A0',
    textAlign: 'center',
  },
});


// «الوضع الداكن» — الميني بابل بياخد لون الفقاعة الصادرة الداكنة زي الشات.
const baseDl = StyleSheet.create({
  sheet: { backgroundColor: ChatDark.surface },
  grabber: { backgroundColor: ChatDark.hairline },
  title: { color: ChatDark.text },
  bubble: { backgroundColor: ChatDark.bubbleOut },
  bubbleText: { color: ChatDark.text },
  row: { borderTopColor: ChatDark.hairline },
  rowLabel: { color: ChatDark.text },
  rowTime: { color: ChatDark.textSub },
  rowTimeDim: { color: ChatDark.hairline },
  statusLine: { borderTopColor: ChatDark.hairline },
  statusText: { color: ChatDark.meta },
});
