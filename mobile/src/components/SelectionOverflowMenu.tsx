import React, { useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  TouchableWithoutFeedback,
  ScrollView,
  Animated,
} from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Message } from '../types/crm';
import { useNow } from '../hooks/useNow';

const POPULAR_EMOJIS = ['❤️', '👍', '😂', '😮', '😢', '🙏'];

interface SelectionOverflowMenuProps {
  message: Message | null;
  isGroup?: boolean;
  onClose: () => void;
  /** Runs after any action — clears the selection bar. */
  onActionDone: () => void;
  onReact: (emoji: string | null) => void;
  onReply: (msg: Message) => void;
  onPin: (msg: Message) => void;
  onStar: (msg: Message) => void;
  onDelete: (msg: Message) => void;
  onEdit?: (msg: Message) => void;
  onInfo?: (msg: Message) => void;
  onReplyPrivately?: (msg: Message) => void;
  onInternalNote?: (msg: Message) => void;
  onTranslate?: (msg: Message) => void;
}

/** WhatsApp-style ⋮ overflow — a compact dropdown that pops under the icon
 *  instead of the old bottom sheet. Selection stays active while it is open;
 *  choosing an item finishes the action then clears the bar. */
export const SelectionOverflowMenu: React.FC<SelectionOverflowMenuProps> = ({
  message,
  isGroup,
  onClose,
  onActionDone,
  onReact,
  onReply,
  onPin,
  onStar,
  onDelete,
  onEdit,
  onInfo,
  onReplyPrivately,
  onInternalNote,
  onTranslate,
}) => {
  const insets = useSafeAreaInsets();
  const now = useNow(15_000);
  const [pop] = React.useState(() => new Animated.Value(0));

  useEffect(() => {
    Animated.spring(pop, {
      toValue: 1,
      useNativeDriver: true,
      speed: 30,
      bounciness: 4,
    }).start();
  }, [pop]);

  if (!message) return null;

  const isOutgoing = message.direction === 'outgoing' || message.sent_by_user_id != null;
  const canEdit =
    isOutgoing &&
    !message.revoked_at &&
    !!message.message &&
    (message.message_type === 'text' || message.message_type === 'other') &&
    now - new Date(message.sent_at || message.timestamp).getTime() < 15 * 60 * 1000;

  const act = (fn: () => void) => () => {
    fn();
    onActionDone();
    onClose();
  };

  const items = [
    {
      icon: <Ionicons name="arrow-undo-outline" size={18} color="#54656F" />,
      label: 'رد على الرسالة',
      onPress: act(() => onReply(message)),
    },
    {
      icon: <MaterialCommunityIcons name="pin-outline" size={18} color="#54656F" />,
      label: 'تثبيت الرسالة',
      onPress: act(() => onPin(message)),
    },
    {
      icon: (
        <Ionicons
          name={message.starred_at ? 'star' : 'star-outline'}
          size={18}
          color={message.starred_at ? '#F59E0B' : '#54656F'}
        />
      ),
      label: message.starred_at ? 'إلغاء التمييز بنجمة' : 'تمييز بنجمة',
      onPress: act(() => onStar(message)),
    },
    ...(isGroup && !isOutgoing && onReplyPrivately
      ? [
          {
            icon: <Ionicons name="chatbubble-ellipses-outline" size={18} color="#54656F" />,
            label: 'رد خاص',
            onPress: act(() => onReplyPrivately(message)),
          },
        ]
      : []),
    ...(message.message
      ? [
          {
            icon: <Ionicons name="copy-outline" size={18} color="#54656F" />,
            label: 'نسخ النص',
            onPress: act(() => {
              Clipboard.setStringAsync(message.message || '').catch(() => {});
            }),
          },
        ]
      : []),
    ...(message.message && onTranslate
      ? [
          {
            icon: <Ionicons name="language-outline" size={18} color="#54656F" />,
            label: 'ترجم',
            onPress: act(() => onTranslate(message)),
          },
        ]
      : []),
    ...(onInternalNote
      ? [
          {
            icon: <Ionicons name="document-text-outline" size={18} color="#54656F" />,
            label: message.internal_note ? 'تعديل الملاحظة الداخلية' : 'ملاحظة داخلية',
            onPress: act(() => onInternalNote(message)),
          },
        ]
      : []),
    ...(canEdit && onEdit
      ? [
          {
            icon: <Ionicons name="create-outline" size={18} color="#54656F" />,
            label: 'تعديل الرسالة',
            onPress: act(() => onEdit(message)),
          },
        ]
      : []),
    ...(isOutgoing && onInfo
      ? [
          {
            icon: <Ionicons name="information-circle-outline" size={18} color="#54656F" />,
            label: 'معلومات الرسالة',
            onPress: act(() => onInfo(message)),
          },
        ]
      : []),
    {
      icon: <Ionicons name="checkmark-circle-outline" size={18} color="#54656F" />,
      label: 'إلغاء التحديد',
      onPress: () => {
        onActionDone();
        onClose();
      },
    },
    {
      icon: <Ionicons name="trash-outline" size={18} color="#EF4444" />,
      label: 'حذف الرسالة',
      danger: true,
      onPress: act(() => onDelete(message)),
    },
  ];

  const scale = pop.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] });
  const translateY = pop.interpolate({ inputRange: [0, 1], outputRange: [-14, 0] });

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.backdrop}>
          {/* Anchored under the ⋮ — the icon sits at the far left of the
              selection bar, so the card drops from the top-left edge. */}
          <TouchableWithoutFeedback>
            <Animated.View
              style={[
                styles.card,
                {
                  top: Math.max(insets.top + 46, 54),
                  left: 8,
                  opacity: pop,
                  transform: [{ scale }, { translateY }],
                },
              ]}
            >
              <View style={styles.emojiRow}>
                {POPULAR_EMOJIS.map((emoji) => (
                  <TouchableOpacity
                    key={emoji}
                    style={styles.emojiBtn}
                    onPress={act(() => onReact(emoji))}
                    hitSlop={6}
                  >
                    <Text style={styles.emoji}>{emoji}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={styles.divider} />
              <ScrollView style={{ maxHeight: 420 }} showsVerticalScrollIndicator={false}>
                {items.map((item) => (
                  <TouchableOpacity
                    key={item.label}
                    style={styles.item}
                    onPress={item.onPress}
                    activeOpacity={0.6}
                  >
                    <Text style={[styles.itemText, item.danger && styles.itemTextDanger]}>
                      {item.label}
                    </Text>
                    <View style={styles.itemIcon}>{item.icon}</View>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </Animated.View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.18)',
  },
  card: {
    position: 'absolute',
    minWidth: 230,
    maxWidth: 280,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    paddingVertical: 4,
    elevation: 14,
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
  },
  emojiRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingVertical: 8,
    paddingHorizontal: 6,
  },
  emojiBtn: {
    padding: 4,
  },
  emoji: {
    fontSize: 22,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: '#E2E8F0',
    marginHorizontal: 10,
  },
  item: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingVertical: 11,
    paddingHorizontal: 14,
    gap: 12,
  },
  itemIcon: {
    width: 22,
    alignItems: 'center',
  },
  itemText: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '600',
    color: '#111B21',
    textAlign: 'right',
  },
  itemTextDanger: {
    color: '#EF4444',
  },
});
