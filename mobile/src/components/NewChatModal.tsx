import React, { useState, useEffect } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { KeyboardSafeView } from './KeyboardSafeView';
import { chatService } from '../services/chatService';
import { SessionDevice } from '../types/crm';
import { Colors, ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { isRTL, t, tf, useDirStyles } from '../services/i18n';

interface NewChatModalProps {
  visible: boolean;
  onClose: () => void;
  onChatStarted: (conversation: any) => void;
}

export const NewChatModal: React.FC<NewChatModalProps> = ({
  visible,
  onClose,
  onChatStarted,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState('');
  const [devices, setDevices] = useState<SessionDevice[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<number | undefined>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (visible) {
      Promise.resolve().then(() => {
        setPhone('');
        setMessage('');
        setError('');
        chatService.getDevices().then((res) => {
          if (res.success && res.devices?.length) {
            const connected = res.devices.filter((d) => d.status === 'connected');
            setDevices(connected.length ? connected : res.devices);
            if (connected.length) {
              setSelectedSessionId(connected[0].id);
            }
          }
        }).catch(() => {});
      });
    }
  }, [visible]);

  const handleStart = async () => {
    const cleanPhone = phone.trim().replace(/[^\d+]/g, '');
    if (!cleanPhone) {
      setError(t('يرجى إدخال رقم الهاتف بشكل صحيح'));
      return;
    }

    setLoading(true);
    setError('');

    try {
      const res = await chatService.startConversation(cleanPhone, selectedSessionId, message.trim() || undefined);
      if (res.success && res.conversation) {
        onClose();
        onChatStarted(res.conversation);
      } else {
        setError(res.message || t('تعذر بدء المحادثة'));
      }
    } catch (err: any) {
      setError(err.response?.data?.message || t('حدث خطأ أثناء الاتصال بالخادم'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardSafeView style={styles.overlay}>
        <View style={[styles.sheet, dark && dl.sheet]}>
          <View style={[styles.header, dark && dl.header]}>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={22} color={dark ? ChatDark.text : '#111B21'} />
            </TouchableOpacity>
            <Text style={[styles.title, dark && dl.title]}>{t('محادثة جديدة')}</Text>
            <View style={{ width: 32 }} />
          </View>

          {error ? <Text style={[styles.errorText, dark && dl.errorText]}>{error}</Text> : null}

          <ScrollView style={styles.content}>
            <Text style={[styles.label, dark && dl.label]}>{t('رقم هاتف العميل (مع مفتاح الدولة):')}</Text>
            <TextInput
              style={[styles.input, dark && dl.input]}
              placeholder={t('مثال: +201012345678')}
              placeholderTextColor={dark ? ChatDark.meta : '#8696A0'}
              keyboardType="phone-pad"
              value={phone}
              onChangeText={setPhone}
              textAlign={isRTL() ? 'right' : 'left'}
            />

            {devices.length > 1 && (
              <View style={styles.section}>
                <Text style={[styles.label, dark && dl.label]}>{t('الإرسال عبر جهاز:')}</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.deviceRow}>
                  {devices.map((d) => {
                    const isSelected = selectedSessionId === d.id;
                    return (
                      <TouchableOpacity
                        key={d.id}
                        style={[styles.deviceChip, dark && dl.deviceChip, isSelected && styles.deviceChipActive]}
                        onPress={() => setSelectedSessionId(d.id)}
                      >
                        <Text style={[styles.deviceChipText, dark && dl.deviceChipText, isSelected && styles.deviceChipTextActive]}>
                          {d.device_name || tf('جهاز {}', d.id)}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            )}

            <Text style={[styles.label, dark && dl.label]}>{t('الرسالة الأولى (اختياري):')}</Text>
            <TextInput
              style={[styles.input, styles.textArea, dark && dl.input]}
              placeholder={t('اكتب رسالتك للعميل...')}
              placeholderTextColor={dark ? ChatDark.meta : '#8696A0'}
              multiline
              numberOfLines={3}
              value={message}
              onChangeText={setMessage}
              textAlign={isRTL() ? 'right' : 'left'}
            />
          </ScrollView>

          <View style={styles.footer}>
            <TouchableOpacity
              style={[styles.submitBtn, loading && styles.submitBtnDisabled]}
              onPress={handleStart}
              disabled={loading}
              activeOpacity={0.8}
            >
              {loading ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <Text style={styles.submitBtnText}>{t('بدء المحادثة')}</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardSafeView>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    maxHeight: '85%',
    paddingBottom: 24,
  },
  header: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#F0F2F5',
  },
  closeBtn: {
    padding: 4,
  },
  title: {
    fontSize: 16,
    fontWeight: '800',
    color: '#111B21',
  },
  content: {
    padding: 16,
  },
  label: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#54656F',
    marginBottom: 6,
    textAlign: 'right',
  },
  input: {
    backgroundColor: '#F8FAFB',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 13,
    color: '#111B21',
    marginBottom: 14,
  },
  textArea: {
    height: 80,
    textAlignVertical: 'top',
  },
  section: {
    marginBottom: 12,
  },
  deviceRow: {
    flexDirection: 'row-reverse',
    marginTop: 4,
  },
  deviceChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 14,
    backgroundColor: '#F0F2F5',
    marginLeft: 8,
  },
  deviceChipActive: {
    backgroundColor: Colors.primary,
  },
  deviceChipText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#54656F',
  },
  deviceChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  errorText: {
    color: '#EF4444',
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 14,
    paddingVertical: 8,
    marginHorizontal: 16,
    marginTop: 10,
    borderRadius: 8,
    fontSize: 12,
    textAlign: 'right',
  },
  footer: {
    paddingHorizontal: 16,
    marginTop: 8,
  },
  submitBtn: {
    backgroundColor: Colors.primary,
    borderRadius: 14,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitBtnDisabled: {
    opacity: 0.7,
  },
  submitBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
});


// «الوضع الداكن»
const baseDl = StyleSheet.create({
  sheet: { backgroundColor: ChatDark.surface },
  header: { borderBottomColor: ChatDark.hairline },
  title: { color: ChatDark.text },
  label: { color: ChatDark.textSub },
  input: { backgroundColor: ChatDark.insetBg, borderColor: ChatDark.hairline, color: ChatDark.text },
  deviceChip: { backgroundColor: ChatDark.surfaceAlt },
  deviceChipText: { color: ChatDark.textSub },
  errorText: { backgroundColor: 'rgba(239,68,68,0.16)' },
});
