import React from 'react';
import { View, Text, StyleSheet, Modal, TouchableOpacity, Pressable } from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { t, useDirStyles } from '../services/i18n';

export type AttachmentKind = 'gallery' | 'camera' | 'document' | 'paste';

interface AttachmentSheetProps {
  visible: boolean;
  onClose: () => void;
  onSelect: (kind: AttachmentKind) => void;
  /** Clipboard currently holds an image → offer a paste shortcut. */
  hasClipboardImage?: boolean;
}

/** WhatsApp-style attach sheet — gallery, camera, document. */
export const AttachmentSheet: React.FC<AttachmentSheetProps> = ({ visible, onClose, onSelect, hasClipboardImage }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const dark = useDarkMode();

  const items: { kind: AttachmentKind; icon: React.ReactNode; label: string; bg: string }[] = [
    {
      kind: 'gallery',
      icon: <Ionicons name="images" size={26} color="#FFFFFF" />,
      label: t('صور وفيديو'),
      bg: '#7C5CFC',
    },
    {
      kind: 'camera',
      icon: <Ionicons name="camera" size={26} color="#FFFFFF" />,
      label: t('كاميرا'),
      bg: '#00A884',
    },
    {
      kind: 'document',
      icon: <MaterialCommunityIcons name="file-document" size={26} color="#FFFFFF" />,
      label: t('مستند'),
      bg: '#3B82F6',
    },
    ...(hasClipboardImage
      ? [{
          kind: 'paste' as AttachmentKind,
          icon: <Ionicons name="clipboard" size={24} color="#FFFFFF" />,
          label: t('لصق صورة'),
          bg: '#F59E0B',
        }]
      : []),
  ];

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <View style={[styles.sheet, dark && dl.sheet, { paddingBottom: Math.max(insets.bottom, 12) + 8 }]}>
          <View style={styles.row}>
            {items.map((item) => (
              <TouchableOpacity
                key={item.kind}
                style={styles.item}
                onPress={() => {
                  onSelect(item.kind);
                }}
                activeOpacity={0.7}
              >
                <View style={[styles.iconCircle, { backgroundColor: item.bg }]}>
                  {item.icon}
                </View>
                <Text style={[styles.label, dark && dl.label]}>{item.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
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
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingTop: 18,
    paddingHorizontal: 24,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-around',
  },
  item: {
    alignItems: 'center',
    width: 84,
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    marginTop: 7,
    fontSize: 12,
    color: '#111B21',
    fontWeight: '600',
  },
});


// «الوضع الداكن»
const baseDl = StyleSheet.create({
  sheet: { backgroundColor: ChatDark.surface },
  label: { color: ChatDark.text },
});
