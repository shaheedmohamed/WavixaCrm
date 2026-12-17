import React from 'react';
import {
  FlatList,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { SessionDevice } from '../types/crm';
import { t, tf, useDirStyles } from '../services/i18n';

interface DeviceFilterSheetProps {
  visible: boolean;
  devices: SessionDevice[];
  selected: number | null;
  onSelect: (deviceId: number | null) => void;
  onClose: () => void;
}

/**
 * «كل الأجهزة» picker mirroring the web toolbar select — filters the chat
 * list to one WhatsApp device. Selected row gets a primary check; a green
 * dot marks connected devices like the web status pill.
 */
export const DeviceFilterSheet: React.FC<DeviceFilterSheetProps> = ({
  visible,
  devices,
  selected,
  onSelect,
  onClose,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  const pick = (id: number | null) => {
    onSelect(id);
    onClose();
  };

  const renderRow = ({ item }: { item: SessionDevice | null }) => {
    const isAll = item === null;
    const active = selected === (item?.id ?? null);
    const connected = item?.status === 'connected';
    return (
      <TouchableOpacity
        style={[styles.row, dark && active && dl.rowActive, !dark && active && styles.rowActive]}
        activeOpacity={0.7}
        onPress={() => pick(item?.id ?? null)}
      >
        <View style={[styles.rowIcon, dark && dl.rowIcon]}>
          <Ionicons
            name={isAll ? 'phone-portrait-outline' : 'phone-portrait-outline'}
            size={20}
            color={active ? Colors.primary : dark ? ChatDark.meta : '#667781'}
          />
        </View>
        <View style={styles.rowBody}>
          <Text style={[styles.rowTitle, dark && dl.rowTitle, active && styles.rowTitleActive]} numberOfLines={1}>
            {isAll ? t('كل الأجهزة') : item!.device_name || tf('جهاز {}', item!.id)}
          </Text>
          {!isAll && item!.phone_number ? (
            <Text style={[styles.rowSub, dark && dl.rowSub]} numberOfLines={1}>
              +{item!.phone_number}
            </Text>
          ) : null}
        </View>
        {!isAll && (
          <View
            style={[
              styles.statusDot,
              { backgroundColor: connected ? '#22C55E' : '#C4CDD5' },
            ]}
          />
        )}
        {active && <Ionicons name="checkmark-circle" size={20} color={Colors.primary} />}
      </TouchableOpacity>
    );
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={onClose}>
        <View style={[styles.sheet, dark && dl.sheet]}>
          <View style={[styles.grabber, dark && dl.grabber]} />
          <Text style={[styles.title, dark && dl.title]}>{t('فلترة حسب الجهاز')}</Text>
          <FlatList
            data={[null, ...devices]}
            keyExtractor={(d) => String(d?.id ?? 'all')}
            renderItem={renderRow}
            style={styles.list}
            keyboardShouldPersistTaps="handled"
          />
        </View>
      </TouchableOpacity>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: 8,
    paddingBottom: 24,
    maxHeight: '62%',
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#D1D7DB',
    marginBottom: 10,
  },
  title: {
    fontSize: 15,
    fontWeight: '800',
    color: '#111B21',
    textAlign: 'center',
    marginBottom: 10,
  },
  list: {
    flexGrow: 0,
  },
  row: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  rowActive: {
    backgroundColor: '#E9F6F2',
  },
  rowIcon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#F0F2F5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowBody: {
    flex: 1,
    alignItems: 'flex-end',
  },
  rowTitle: {
    fontSize: 14.5,
    fontWeight: '600',
    color: '#111B21',
  },
  rowTitleActive: {
    color: Colors.primaryDark,
    fontWeight: '800',
  },
  rowSub: {
    fontSize: 12,
    color: '#667781',
    marginTop: 1,
    writingDirection: 'ltr',
  },
  statusDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
});


// «الوضع الداكن»
const baseDl = StyleSheet.create({
  sheet: { backgroundColor: ChatDark.surface },
  grabber: { backgroundColor: ChatDark.hairline },
  title: { color: ChatDark.text },
  rowActive: { backgroundColor: 'rgba(0,168,132,0.14)' },
  rowIcon: { backgroundColor: ChatDark.surfaceAlt },
  rowTitle: { color: ChatDark.text },
  rowSub: { color: ChatDark.textSub },
});
