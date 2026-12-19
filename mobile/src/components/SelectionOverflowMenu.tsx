import React, { useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  BackHandler,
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
import { ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { isRTL, t, useDirStyles } from '../services/i18n';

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
  /** «حفظ في الملصقات» — sticker messages only. */
  onSaveSticker?: (msg: Message) => void;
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
  onSaveSticker,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const dark = useDarkMode();
  const ic = dark ? ChatDark.textSub : '#54656F';
  // Ticks only while the card is actually open (drives the edit-window check).
  const now = useNow(15_000, !!message);
  const [pop] = React.useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!message) {
      pop.setValue(0);
      return;
    }
    Animated.spring(pop, {
      toValue: 1,
      useNativeDriver: true,
      speed: 30,
      bounciness: 4,
    }).start();
  }, [pop, message]);

  // In-tree dropdown (not an RN Modal) — a native Modal would steal window
  // focus and dismiss the keyboard. Handle Back ourselves for the same
  // reason: nothing else would consume it while this is open.
  useEffect(() => {
    if (!message) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [message, onClose]);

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
      icon: <Ionicons name="arrow-undo-outline" size={18} color={ic} />,
      label: t('رد على الرسالة'),
      onPress: act(() => onReply(message)),
    },
    {
      icon: <MaterialCommunityIcons name="pin-outline" size={18} color={ic} />,
      label: t('تثبيت الرسالة'),
      onPress: act(() => onPin(message)),
    },
    {
      icon: (
        <Ionicons
          name={message.starred_at ? 'star' : 'star-outline'}
          size={18}
          color={message.starred_at ? '#F59E0B' : ic}
        />
      ),
      label: message.starred_at ? t('إلغاء التمييز بنجمة') : t('تمييز بنجمة'),
      onPress: act(() => onStar(message)),
    },
    ...(message.message_type === 'sticker' && onSaveSticker
      ? [
          {
            icon: <MaterialCommunityIcons name="sticker-emoji" size={18} color={ic} />,
            label: t('حفظ في الملصقات'),
            onPress: act(() => onSaveSticker(message)),
          },
        ]
      : []),
    ...(isGroup && !isOutgoing && onReplyPrivately
      ? [
          {
            icon: <Ionicons name="chatbubble-ellipses-outline" size={18} color={ic} />,
            label: t('رد خاص'),
            onPress: act(() => onReplyPrivately(message)),
          },
        ]
      : []),
    ...(message.message
      ? [
          {
            icon: <Ionicons name="copy-outline" size={18} color={ic} />,
            label: t('نسخ النص'),
            onPress: act(() => {
              Clipboard.setStringAsync(message.message || '').catch(() => {});
            }),
          },
        ]
      : []),
    ...(message.message && onTranslate
      ? [
          {
            icon: <Ionicons name="language-outline" size={18} color={ic} />,
            label: t('ترجم'),
            onPress: act(() => onTranslate(message)),
          },
        ]
      : []),
    ...(onInternalNote
      ? [
          {
            icon: <Ionicons name="document-text-outline" size={18} color={ic} />,
            label: message.internal_note ? t('تعديل الملاحظة الداخلية') : t('ملاحظة داخلية'),
            onPress: act(() => onInternalNote(message)),
          },
        ]
      : []),
    ...(canEdit && onEdit
      ? [
          {
            icon: <Ionicons name="create-outline" size={18} color={ic} />,
            label: t('تعديل الرسالة'),
            onPress: act(() => onEdit(message)),
          },
        ]
      : []),
    ...(isOutgoing && onInfo
      ? [
          {
            icon: <Ionicons name="information-circle-outline" size={18} color={ic} />,
            label: t('معلومات الرسالة'),
            onPress: act(() => onInfo(message)),
          },
        ]
      : []),
    {
      icon: <Ionicons name="checkmark-circle-outline" size={18} color={ic} />,
      label: t('إلغاء التحديد'),
      onPress: () => {
        onActionDone();
        onClose();
      },
    },
    {
      icon: <Ionicons name="trash-outline" size={18} color="#EF4444" />,
      label: t('حذف الرسالة'),
      danger: true,
      onPress: act(() => onDelete(message)),
    },
  ];

  const scale = pop.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] });
  const translateY = pop.interpolate({ inputRange: [0, 1], outputRange: [-14, 0] });

  return (
    <View style={styles.overlay}>
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.backdrop}>
          {/* Anchored under the ⋮ — the icon sits at the far left of the
              selection bar, so the card drops from the top-left edge. */}
          <TouchableWithoutFeedback>
            <Animated.View
              style={[
                styles.card,
                dark && dl.card,
                {
                  top: Math.max(insets.top + 46, 54),
                  ...(isRTL() ? { left: 8 } : { right: 8 }),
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
              <View style={[styles.divider, dark && dl.divider]} />
              <ScrollView style={{ maxHeight: 420 }} showsVerticalScrollIndicator={false}>
                {items.map((item) => (
                  <TouchableOpacity
                    key={item.label}
                    style={styles.item}
                    onPress={item.onPress}
                    activeOpacity={0.6}
                  >
                    <Text style={[styles.itemText, dark && dl.itemText, item.danger && styles.itemTextDanger]}>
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
    </View>
  );
};

const baseStyles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 40,
    elevation: 40,
  },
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


// «الوضع الداكن»
const baseDl = StyleSheet.create({
  card: { backgroundColor: ChatDark.surface },
  divider: { backgroundColor: ChatDark.hairline },
  itemText: { color: ChatDark.text },
});
