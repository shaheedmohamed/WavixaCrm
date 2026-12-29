import React, { useState, useEffect } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Pressable,
} from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChatAvatar } from './ChatAvatar';
import { useNow } from '../hooks/useNow';
import { Conversation } from '../types/crm';
import { Colors, ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { dirIcon, isRTL, t, tf, useDirStyles } from '../services/i18n';

interface ChatContextMenuModalProps {
  conversations: Conversation[];
  isMuted: boolean;
  isFavorite: boolean;
  isMarkedUnread: boolean;
  canArchive: boolean;
  canPermanentlyDelete: boolean;
  currentUserId?: number;
  isAgent?: boolean;
  onClose: () => void;
  onTogglePin: (convs: Conversation[]) => void;
  onPickCustomAvatar: (convs: Conversation[]) => void;
  onRemoveCustomAvatar: (convs: Conversation[]) => void;
  onToggleArchive: (convs: Conversation[]) => void;
  onMute: (convs: Conversation[], duration: number | 'forever' | null) => void;
  onToggleFavorite: (convs: Conversation[]) => void;
  onToggleUnread: (convs: Conversation[]) => void;
  onPermanentlyDelete: (convs: Conversation[]) => void;
  onOpenAddToList: (convs: Conversation[]) => void;
  onEnterSelectMode: (conv: Conversation) => void;
  onClaim?: (conv: Conversation) => void;
  onTransfer?: (conv: Conversation) => void;
  onResolve?: (conv: Conversation) => void;
  onSnooze?: (conv: Conversation) => void;
  onOpenNotes?: (conv: Conversation) => void;
}

export const ChatContextMenuModal: React.FC<ChatContextMenuModalProps> = ({
  conversations,
  isMuted,
  isFavorite,
  isMarkedUnread,
  canArchive,
  canPermanentlyDelete,
  onClose,
  onTogglePin,
  onPickCustomAvatar,
  onRemoveCustomAvatar,
  onToggleArchive,
  onMute,
  onToggleFavorite,
  onToggleUnread,
  onPermanentlyDelete,
  onOpenAddToList,
  onEnterSelectMode,
  onClaim,
  onTransfer,
  onResolve,
  onSnooze,
  onOpenNotes,
  currentUserId,
  isAgent,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const dark = useDarkMode();
  const [showMuteStep, setShowMuteStep] = useState(false);
  const count = conversations.length;
  const single = count === 1 ? conversations[0] : null;
  const now = useNow(30_000, count > 0);

  useEffect(() => {
    if (count === 0) {
      Promise.resolve().then(() => setShowMuteStep(false));
    }
  }, [count]);

  if (count === 0) return null;

  const title = single
    ? single.contact_name ||
      (single.contact_username ? `@${single.contact_username}` : null) ||
      (single.contact_phone ? `+${single.contact_phone}` : t('عميل واتساب'))
    : tf('{} محادثة محددة', count);

  // Multi-select semantics: a toggle acts on every selected chat — when the
  // flag differs inside the set, the action sets it for all (WhatsApp rule).
  const isArchived = conversations.every((c) => Boolean(c.archived_at));
  const isPinned = conversations.every((c) => Boolean(c.is_pinned));
  const anyCustomAvatar = conversations.some((c) => Boolean(c.custom_avatar));
  const allReadAndUnmarked = conversations.every(
    (c) => (c.unread_count || 0) === 0 && !c.marked_unread
  );
  const hasUnread = !allReadAndUnmarked || isMarkedUnread;
  const isSnoozed =
    !!single?.snoozed_until &&
    new Date(single.snoozed_until).getTime() > now;

  // Distribution actions — same rules as the web desk: groups are never
  // exclusively held; agents claim unassigned work and can only act on the
  // chats they hold, while owners can manage anything. Single chat only.
  const isGroup = Boolean(single?.is_group);
  const heldByMe = Boolean(currentUserId && single?.assigned_agent_id === currentUserId);
  const canClaim = Boolean(single && isAgent && !single.assigned_agent_id && !isGroup && onClaim);
  const canTransfer = Boolean(single && !isGroup && onTransfer && (!isAgent || heldByMe));
  const canResolve = Boolean(single && !isGroup && onResolve && (!isAgent || heldByMe));

  const muteDurations: { label: string; sub: string; value: number | 'forever' }[] = [
    { label: t('٨ ساعات'), sub: t('كتم الإشعارات مؤقتاً خلال الدوام'), value: 8 * 3600 * 1000 },
    { label: t('أسبوع واحد'), sub: t('إيقاف التنبيهات لمدة ٧ أيام'), value: 7 * 24 * 3600 * 1000 },
    { label: t('دائماً'), sub: t('كتم مستمر حتى تقوم بإلغائه'), value: 'forever' },
  ];

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          style={[styles.sheet, dark && dl.sheet, { paddingBottom: Math.max(insets.bottom, 14) + 6 }]}
          onPress={(e) => e.stopPropagation()}
        >
          <View style={[styles.handle, dark && dl.handle]} />

          <View style={[styles.convHeader, dark && dl.convHeader]}>
            {single ? (
              <ChatAvatar conversation={single} title={title} size={46} badge dark={dark} />
            ) : (
              <View style={styles.stackWrap}>
                {conversations.slice(0, 3).map((c, i) => (
                  <View
                    key={c.id}
                    style={[styles.stackItem, dark && dl.stackItem, i > 0 && isRTL() ? { marginRight: -14 } : { marginLeft: -14 }]}
                  >
                    <ChatAvatar conversation={c} title={c.contact_name || ' '} size={34} dark={dark} />
                  </View>
                ))}
              </View>
            )}
            <View style={styles.convInfo}>
              <Text style={[styles.convTitle, dark && dl.convTitle]} numberOfLines={1}>
                {title}
              </Text>
              <Text style={[styles.convSub, dark && dl.convSub]} numberOfLines={1}>
                {single
                  ? tf('{}{}', single.contact_phone ? `+${single.contact_phone}` : t('محادثة واتساب'), single.session?.device_name ? ` • ${single.session.device_name}` : '')
                  : t('إجراءات جماعية على كل المحدد')}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={[styles.closeBtn, dark && dl.closeBtn]} hitSlop={8}>
              <Ionicons name="close" size={20} color={dark ? ChatDark.meta : '#667781'} />
            </TouchableOpacity>
          </View>

          {showMuteStep ? (
            <View style={styles.muteSubWrap}>
              <View style={styles.muteHeaderRow}>
                <TouchableOpacity
                  onPress={() => setShowMuteStep(false)}
                  style={styles.backSubBtn}
                  hitSlop={8}
                >
                  <Ionicons name={dirIcon('arrow-forward', 'arrow-back')} size={20} color={dark ? ChatDark.text : '#111B21'} />
                </TouchableOpacity>
                <Text style={[styles.muteTitle, dark && dl.muteTitle]}>{t('كتم إشعارات هذه المحادثة لمدة...')}</Text>
              </View>

              {muteDurations.map((opt) => (
                <TouchableOpacity
                  key={opt.label}
                  style={[styles.muteOption, dark && dl.muteOption]}
                  onPress={() => {
                    onMute(conversations, opt.value);
                    setShowMuteStep(false);
                    onClose();
                  }}
                  activeOpacity={0.7}
                >
                  <View style={[styles.muteOptIcon, dark && dl.muteOptIcon]}>
                    <MaterialCommunityIcons name="bell-off-outline" size={20} color={Colors.primary} />
                  </View>
                  <View style={styles.muteOptTextWrap}>
                    <Text style={[styles.muteOptLabel, dark && dl.muteOptLabel]}>{opt.label}</Text>
                    <Text style={[styles.muteOptSub, dark && dl.muteOptSub]}>{opt.sub}</Text>
                  </View>
                </TouchableOpacity>
              ))}
            </View>
          ) : (
            <View style={styles.actionsList}>
              {canClaim && single && (
                <TouchableOpacity
                  style={styles.actionRow}
                  onPress={() => {
                    onClose();
                    onClaim?.(single);
                  }}
                  activeOpacity={0.7}
                >
                  <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(0,168,132,0.16)' : '#E8F8F5' }]}>
                    <MaterialCommunityIcons
                      name="hand-back-right-outline"
                      size={20}
                      color={dark ? '#00A884' : Colors.primaryDark}
                    />
                  </View>
                  <Text style={[styles.actionLabel, dark && dl.actionLabel]}>{t('استلام المحادثة')}</Text>
                </TouchableOpacity>
              )}

              {canTransfer && single && (
                <TouchableOpacity
                  style={styles.actionRow}
                  onPress={() => {
                    onClose();
                    onTransfer?.(single);
                  }}
                  activeOpacity={0.7}
                >
                  <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(99,102,241,0.18)' : '#EEF2FF' }]}>
                    <MaterialCommunityIcons
                      name="account-switch-outline"
                      size={20}
                      color="#4F46E5"
                    />
                  </View>
                  <Text style={[styles.actionLabel, dark && dl.actionLabel]}>{t('تحويل لموظف')}</Text>
                </TouchableOpacity>
              )}

              {canResolve && single && (
                <TouchableOpacity
                  style={styles.actionRow}
                  onPress={() => {
                    onClose();
                    onResolve?.(single);
                  }}
                  activeOpacity={0.7}
                >
                  <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(5,150,105,0.16)' : '#ECFDF5' }]}>
                    <MaterialCommunityIcons
                      name="check-circle-outline"
                      size={20}
                      color="#059669"
                    />
                  </View>
                  <Text style={[styles.actionLabel, dark && dl.actionLabel]}>{t('إنهاء المحادثة (مكتمل)')}</Text>
                </TouchableOpacity>
              )}

              {(canClaim || canTransfer || canResolve) && <View style={[styles.divider, dark && dl.divider]} />}

              <TouchableOpacity
                style={styles.actionRow}
                onPress={() => {
                  onClose();
                  onTogglePin(conversations);
                }}
                activeOpacity={0.7}
              >
                <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(0,168,132,0.16)' : '#E8F8F5' }]}>
                  <MaterialCommunityIcons
                    name={isPinned ? 'pin-off-outline' : 'pin-outline'}
                    size={20}
                    color={dark ? '#00A884' : Colors.primaryDark}
                  />
                </View>
                <Text style={[styles.actionLabel, dark && dl.actionLabel]}>
                  {single
                    ? isPinned ? t('إلغاء تثبيت المحادثة') : t('تثبيت المحادثة')
                    : isPinned ? t('إلغاء تثبيت المحددة') : t('تثبيت المحددة')}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.actionRow}
                onPress={() => {
                  onClose();
                  onPickCustomAvatar(conversations);
                }}
                activeOpacity={0.7}
              >
                <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(8,145,178,0.18)' : '#ECFEFF' }]}>
                  <MaterialCommunityIcons
                    name={anyCustomAvatar ? 'image-edit-outline' : 'image-outline'}
                    size={20}
                    color="#0891B2"
                  />
                </View>
                <Text style={[styles.actionLabel, dark && dl.actionLabel]}>
                  {anyCustomAvatar
                    ? single ? t('تغيير صورة التمييز') : t('تغيير صورة التمييز للمحددة')
                    : single ? t('تميّز بصورة') : t('تميّز المحددة بصورة واحدة')}
                </Text>
              </TouchableOpacity>

              {anyCustomAvatar ? (
                <TouchableOpacity
                  style={styles.actionRow}
                  onPress={() => {
                    onClose();
                    onRemoveCustomAvatar(conversations);
                  }}
                  activeOpacity={0.7}
                >
                  <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(225,29,72,0.16)' : '#FFF1F2' }]}>
                    <MaterialCommunityIcons
                      name="image-off-outline"
                      size={20}
                      color="#E11D48"
                    />
                  </View>
                  <Text style={[styles.actionLabel, dark && dl.actionLabel]}>
                    {single ? t('إزالة صورة التمييز') : t('إزالة صورة التمييز عن المحددة')}
                  </Text>
                </TouchableOpacity>
              ) : null}

              {canArchive && (
                <TouchableOpacity
                  style={styles.actionRow}
                  onPress={() => {
                    onClose();
                    onToggleArchive(conversations);
                  }}
                  activeOpacity={0.7}
                >
                  <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(37,99,235,0.18)' : '#EFF6FF' }]}>
                    <MaterialCommunityIcons
                      name={isArchived ? 'archive-arrow-up-outline' : 'archive-arrow-down-outline'}
                      size={20}
                      color="#2563EB"
                    />
                  </View>
                  <Text style={[styles.actionLabel, dark && dl.actionLabel]}>
                    {isArchived
                      ? single ? t('إلغاء الأرشفة') : t('إلغاء أرشفة المحددة')
                      : single ? t('أرشفة المحادثة') : t('أرشفة المحددة')}
                  </Text>
                </TouchableOpacity>
              )}

              {canPermanentlyDelete && (
                <TouchableOpacity
                  style={styles.actionRow}
                  onPress={() => {
                    onClose();
                    onPermanentlyDelete(conversations);
                  }}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                >
                  <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(225,29,72,0.16)' : '#FFF1F2' }]}>
                    <MaterialCommunityIcons name="delete-outline" size={20} color="#E11D48" />
                  </View>
                  <Text style={[styles.actionLabel, dark && dl.actionLabel]}>
                    {single ? t('حذف المحادثة نهائيًا') : t('حذف المحادثات المحددة نهائيًا')}
                  </Text>
                </TouchableOpacity>
              )}

              <TouchableOpacity
                style={styles.actionRow}
                onPress={() => {
                  if (isMuted) {
                    onClose();
                    onMute(conversations, null);
                  } else {
                    setShowMuteStep(true);
                  }
                }}
                activeOpacity={0.7}
              >
                <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(217,119,6,0.22)' : '#FEF3C7' }]}>
                  <MaterialCommunityIcons
                    name={isMuted ? 'bell-ring-outline' : 'bell-off-outline'}
                    size={20}
                    color="#D97706"
                  />
                </View>
                <Text style={[styles.actionLabel, dark && dl.actionLabel]}>
                  {isMuted ? t('إلغاء كتم الإشعارات') : single ? t('كتم الإشعارات') : t('كتم إشعارات المحددة')}
                </Text>
                {!isMuted && (
                  <Ionicons name={dirIcon('chevron-back', 'chevron-forward')} size={18} color={dark ? ChatDark.meta : '#8696A0'} />
                )}
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.actionRow}
                onPress={() => {
                  onClose();
                  onToggleFavorite(conversations);
                }}
                activeOpacity={0.7}
              >
                <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(225,29,72,0.16)' : '#FFE4E6' }]}>
                  <Ionicons
                    name={isFavorite ? 'heart-dislike-outline' : 'heart-outline'}
                    size={20}
                    color="#E11D48"
                  />
                </View>
                <Text style={[styles.actionLabel, dark && dl.actionLabel]}>
                  {isFavorite
                    ? single ? t('إزالة من المفضلة') : t('إزالة المحددة من المفضلة')
                    : single ? t('إضافة إلى المفضلة') : t('إضافة المحددة إلى المفضلة')}
                </Text>
              </TouchableOpacity>

              {single && onSnooze && (
                <TouchableOpacity
                  style={styles.actionRow}
                  onPress={() => {
                    onClose();
                    onSnooze(single);
                  }}
                  activeOpacity={0.7}
                >
                  <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(99,102,241,0.18)' : '#EEF2FF' }]}>
                    <MaterialCommunityIcons
                      name={isSnoozed ? 'alarm-off' : 'alarm-snooze'}
                      size={20}
                      color="#6366F1"
                    />
                  </View>
                  <Text style={[styles.actionLabel, dark && dl.actionLabel]}>
                    {isSnoozed ? t('إدارة التأجيل / إلغاؤه') : t('ذكّرني لاحقاً (تأجيل)')}
                  </Text>
                  <Ionicons name={dirIcon('chevron-back', 'chevron-forward')} size={18} color={dark ? ChatDark.meta : '#8696A0'} />
                </TouchableOpacity>
              )}

              {single && onOpenNotes && (
                <TouchableOpacity
                  style={styles.actionRow}
                  onPress={() => {
                    onClose();
                    onOpenNotes(single);
                  }}
                  activeOpacity={0.7}
                >
                  <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(234,179,8,0.16)' : '#FFFBEA' }]}>
                    <MaterialCommunityIcons
                      name="note-text-outline"
                      size={20}
                      color={dark ? '#E3B94F' : '#92700C'}
                    />
                  </View>
                  <Text style={[styles.actionLabel, dark && dl.actionLabel]}>{t('ملاحظات داخلية')}</Text>
                  <Ionicons name={dirIcon('chevron-back', 'chevron-forward')} size={18} color={dark ? ChatDark.meta : '#8696A0'} />
                </TouchableOpacity>
              )}

              <TouchableOpacity
                style={styles.actionRow}
                onPress={() => {
                  onClose();
                  onOpenAddToList(conversations);
                }}
                activeOpacity={0.7}
              >
                <View style={[styles.iconBox, { backgroundColor: dark ? 'rgba(124,58,237,0.18)' : '#F3E8FF' }]}>
                  <MaterialCommunityIcons
                    name="playlist-plus"
                    size={22}
                    color="#7C3AED"
                  />
                </View>
                <Text style={[styles.actionLabel, dark && dl.actionLabel]}>
                  {single ? t('إضافة إلى قائمة أو فلتر') : t('إضافة المحددة إلى قائمة أو فلتر')}
                </Text>
                <Ionicons name={dirIcon('chevron-back', 'chevron-forward')} size={18} color={dark ? ChatDark.meta : '#8696A0'} />
              </TouchableOpacity>

              {conversations.every((c) => (c.unread_count || 0) === 0) && (
                <TouchableOpacity
                  style={styles.actionRow}
                  onPress={() => {
                    onClose();
                    onToggleUnread(conversations);
                  }}
                  activeOpacity={0.7}
                >
                  <View style={[styles.iconBox, { backgroundColor: dark ? ChatDark.surfaceAlt : '#F0F2F5' }]}>
                    <MaterialCommunityIcons
                      name={hasUnread ? 'email-open-outline' : 'email-mark-as-unread'}
                      size={20}
                      color={dark ? ChatDark.meta : '#54656F'}
                    />
                  </View>
                  <Text style={[styles.actionLabel, dark && dl.actionLabel]}>
                    {hasUnread
                      ? single ? t('تمييز كمقروءة') : t('تمييز المحددة كمقروءة')
                      : single ? t('تمييز كغير مقروءة') : t('تمييز المحددة كغير مقروءة')}
                  </Text>
                </TouchableOpacity>
              )}

              {single && (
                <>
                  <View style={[styles.divider, dark && dl.divider]} />
                  <TouchableOpacity
                    style={styles.actionRow}
                    onPress={() => {
                      onClose();
                      onEnterSelectMode(single);
                    }}
                    activeOpacity={0.7}
                  >
                    <View style={[styles.iconBox, { backgroundColor: dark ? ChatDark.surfaceAlt : '#F0F2F5' }]}>
                      <MaterialCommunityIcons
                        name="checkbox-multiple-marked-outline"
                        size={20}
                        color={dark ? ChatDark.text : '#111B21'}
                      />
                    </View>
                    <Text style={[styles.actionLabel, dark && dl.actionLabel]}>{t('تحديد عدة محادثات')}</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(11, 20, 26, 0.5)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingTop: 8,
    paddingHorizontal: 14,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#D1D7DB',
    alignSelf: 'center',
    marginBottom: 10,
  },
  convHeader: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E9EDEF',
    marginBottom: 6,
    gap: 10,
  },
  convInfo: {
    flex: 1,
    alignItems: 'flex-end',
  },
  convTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#111B21',
    textAlign: 'right',
  },
  convSub: {
    fontSize: 11.5,
    color: '#667781',
    marginTop: 2,
    textAlign: 'right',
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#F0F2F5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionsList: {
    paddingVertical: 2,
  },
  stackWrap: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    width: 62,
    justifyContent: 'center',
  },
  stackItem: {
    borderRadius: 18,
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  actionRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderRadius: 12,
    gap: 12,
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionLabel: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    color: '#111B21',
    textAlign: 'right',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: '#E9EDEF',
    marginVertical: 4,
  },
  muteSubWrap: {
    paddingVertical: 6,
  },
  muteHeaderRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
    paddingHorizontal: 4,
  },
  backSubBtn: {
    padding: 4,
  },
  muteTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#111B21',
    textAlign: 'right',
  },
  muteOption: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingVertical: 11,
    paddingHorizontal: 10,
    backgroundColor: '#F8FAFB',
    borderRadius: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#E9EDEF',
    gap: 12,
  },
  muteOptIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#E8F8F5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  muteOptTextWrap: {
    flex: 1,
    alignItems: 'flex-end',
  },
  muteOptLabel: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#111B21',
  },
  muteOptSub: {
    fontSize: 11,
    color: '#667781',
    marginTop: 1,
  },
});


// «الوضع الداكن» — the sheet lifts to ChatDark.surface; pastel icon chips
// become translucent accent tints so they still read on the dark panel.
const baseDl = StyleSheet.create({
  sheet: { backgroundColor: ChatDark.surface },
  handle: { backgroundColor: ChatDark.hairline },
  convTitle: { color: ChatDark.text },
  convSub: { color: ChatDark.textSub },
  muteTitle: { color: ChatDark.text },
  muteOptIcon: { backgroundColor: ChatDark.surfaceAlt },
  muteOptLabel: { color: ChatDark.text },
  muteOptSub: { color: ChatDark.textSub },
  actionLabel: { color: ChatDark.text },
  divider: { backgroundColor: ChatDark.hairline },
  convHeader: { borderBottomColor: ChatDark.hairline },
  closeBtn: { backgroundColor: ChatDark.surfaceAlt },
  stackItem: { borderColor: ChatDark.surface },
  muteOption: { backgroundColor: ChatDark.insetBg, borderColor: ChatDark.hairline },
});
