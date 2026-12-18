import React, { useSyncExternalStore } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { ChatAvatar } from './ChatAvatar';
import { StatusRingArcs } from './StatusRing';
import { statusRings } from '../services/statusCache';
import { useNow } from '../hooks/useNow';
import { useDraft } from '../services/drafts';
import { Conversation } from '../types/crm';
import { Colors, ChatDark } from '../constants/theme';
import { t, tf, useDirStyles } from '../services/i18n';

export const CHAT_LIST_ITEM_HEIGHT = 78;

export interface ChatListTag {
  name: string;
  color?: string | null;
}

interface ChatListItemProps {
  conversation: Conversation;
  onPress: () => void;
  onPressIn?: () => void;
  onAvatarPress?: () => void;
  onLongPress?: () => void;
  currentUserId?: number;
  isMuted?: boolean;
  isFavorite?: boolean;
  isMarkedUnread?: boolean;
  listTags?: ChatListTag[];
  selectionMode?: boolean;
  isSelected?: boolean;
  dark?: boolean;
}

const formatTime = (isoString?: string | null) => {
  if (!isoString) return '';
  try {
    const date = new Date(isoString);
    const now = new Date();
    const isToday =
      date.getDate() === now.getDate() &&
      date.getMonth() === now.getMonth() &&
      date.getFullYear() === now.getFullYear();

    if (isToday) {
      let hours = date.getHours();
      const minutes = date.getMinutes().toString().padStart(2, '0');
      const ampm = hours >= 12 ? t('م') : t('ص');
      hours = hours % 12 || 12;
      return `${hours}:${minutes} ${ampm}`;
    }
    const diffDays = Math.floor((now.getTime() - date.getTime()) / 86400000);
    if (diffDays === 1) return t('أمس');
    if (diffDays >= 0 && diffDays < 7) {
      const days = [t('الأحد'), t('الاثنين'), t('الثلاثاء'), t('الأربعاء'), t('الخميس'), t('الجمعة'), t('السبت')];
      return days[date.getDay()];
    }
    return `${date.getDate()}/${date.getMonth() + 1}`;
  } catch {
    return '';
  }
};

const ChatListItemComponent: React.FC<ChatListItemProps> = ({
  conversation,
  onPress,
  onPressIn,
  onAvatarPress,
  onLongPress,
  currentUserId,
  isMuted = false,
  isFavorite = false,
  isMarkedUnread = false,
  listTags = [],
  selectionMode = false,
  isSelected = false,
  dark = false,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const title =
    conversation.contact_name ||
    (conversation.contact_username ? `@${conversation.contact_username}` : null) ||
    (conversation.contact_phone ? `+${conversation.contact_phone}` : t('عميل واتساب'));

  const timeDisplay = formatTime(conversation.last_message_at);
  const unreadTotal = conversation.unread_count || 0;
  const showUnreadHighlight = unreadTotal > 0 || isMarkedUnread;

  const renderTicks = () => {
    if (conversation.last_message_direction !== 'outgoing') return null;
    const status = conversation.last_message_status;
    const tickGray = dark ? ChatDark.meta : '#8696A0';
    if (status === 'failed') {
      return <Ionicons name="alert-circle" size={14} color="#EF4444" style={styles.ticks} />;
    }
    if (status === 'ambiguous') {
      return <Ionicons name="time-outline" size={13} color="#D97706" style={styles.ticks} />;
    }
    if (
      !status ||
      status === 'pending' ||
      status === 'queued' ||
      status === 'processing' ||
      status === 'retrying'
    ) {
      return <Ionicons name="time-outline" size={13} color={tickGray} style={styles.ticks} />;
    }
    if (status === 'read') {
      return <Ionicons name="checkmark-done" size={14} color={dark ? ChatDark.link : '#53BDEB'} style={styles.ticks} />;
    }
    if (status === 'delivered') {
      return <Ionicons name="checkmark-done" size={14} color={tickGray} style={styles.ticks} />;
    }
    if (status === 'sent') {
      return <Ionicons name="checkmark" size={14} color={tickGray} style={styles.ticks} />;
    }
    return <Ionicons name="time-outline" size={13} color={tickGray} style={styles.ticks} />;
  };

  const isTyping = Boolean(conversation.typing);
  const typingLabel = conversation.typing?.by
    ? tf('{} يكتب الآن…', conversation.typing.by)
    : t('يكتب الآن…');

  const previewText = () => {
    const mtype = conversation.last_message_type;
    if (mtype === 'image') return t('📷 صورة');
    if (mtype === 'video') return t('🎥 فيديو');
    if (mtype === 'audio' || mtype === 'voice') return t('🎤 تسجيل صوتي');
    if (mtype === 'document') return t('📄 مستند');
    if (mtype === 'sticker') return t('ملصق');
    if (mtype === 'location') return t('📍 موقع');
    if (mtype === 'contact') return t('👤 جهة اتصال');
    if (mtype === 'call') return t('📞 مكالمة');
    if (mtype === 'poll') return t('📊 استطلاع رأي');
    if (mtype === 'event') return t('📅 حدث');
    if (mtype === 'invite') return t('👥 دعوة مجموعة');
    return conversation.last_message || t('بدء المحادثة');
  };

  // Unsent text parked in this chat — WhatsApp's red "مسودة:" prefix.
  const draft = useDraft(conversation.id);

  const isAssignedToMe = Boolean(currentUserId && conversation.assigned_agent_id === currentUserId);
  // The list payload exposes the transferer as `transferred_by_agent` (and
  // realtime broadcasts as `transferred_by_user`); accept either.
  const transferredFrom =
    conversation.transferred_by_agent?.name || conversation.transferred_by_user?.name || null;

  // SLA wait badge — the customer's last message is still unanswered.
  const now = useNow(30_000);
  const waitingMinutes =
    !conversation.resolved_at &&
    conversation.last_message_direction === 'incoming' &&
    conversation.last_message_at
      ? Math.max(
          0,
          Math.floor((now - new Date(conversation.last_message_at).getTime()) / 60000)
        )
      : 0;
  const isSnoozed =
    !!conversation.snoozed_until && new Date(conversation.snoozed_until).getTime() > now;
  const isOnline = conversation.presence === 'available';

  // WhatsApp parity — contacts with an unviewed story wear the segmented
  // status ring on their chat-list avatar (green arcs = unseen stories).
  const ringsSnap = useSyncExternalStore(statusRings.subscribe, statusRings.get);
  const ring = ringsSnap.rings[(conversation.contact_phone || '').replace(/\D/g, '')] ?? null;
  const showRing = !!ring && ring.unseen > 0;

  return (
    <TouchableOpacity
      style={[styles.card, dark && dl.card, isSelected && (dark ? dl.cardSelected : styles.cardSelected)]}
      onPress={onPress}
      onPressIn={onPressIn}
      onLongPress={onLongPress}
      delayLongPress={260}
      activeOpacity={0.72}
    >
      {selectionMode && (
        <View style={[styles.selectCircle, dark && dl.selectCircle, isSelected && styles.selectCircleActive]}>
          {isSelected && <Ionicons name="checkmark" size={14} color="#FFFFFF" />}
        </View>
      )}

      <TouchableOpacity
        style={styles.avatarContainer}
        onPress={onAvatarPress}
        activeOpacity={0.8}
        disabled={!onAvatarPress}
      >
        {showRing ? (
          <StatusRingArcs size={50} count={ring.count} items={ring.items}>
            <View style={{ position: 'absolute', top: 5, left: 5 }}>
              <ChatAvatar conversation={conversation} title={title} size={50} badge dark={dark} />
            </View>
          </StatusRingArcs>
        ) : (
          <ChatAvatar conversation={conversation} title={title} size={50} badge dark={dark} />
        )}
        {isOnline && <View style={[styles.onlineDot, dark && dl.onlineDot]} />}
      </TouchableOpacity>

      <View style={styles.centerInfo}>
        <View style={styles.topRow}>
          <Text style={[styles.contactName, dark && dl.contactName]} numberOfLines={1}>
            {title}
          </Text>
          {isFavorite && (
            <Ionicons name="heart" size={12} color="#E11D48" />
          )}
        </View>

        <View style={styles.bottomRow}>
          {isTyping ? null : renderTicks()}
          <Text
            style={[
              styles.lastMessage,
              dark && dl.lastMessage,
              showUnreadHighlight && (dark ? dl.lastMessageUnread : styles.lastMessageUnread),
              isTyping && styles.typingText,
            ]}
            numberOfLines={1}
          >
            {isTyping ? (
              typingLabel
            ) : draft ? (
              <>
                <Text style={styles.draftLabel}>{t('مسودة:')} </Text>
                {draft}
              </>
            ) : (
              previewText()
            )}
          </Text>
        </View>

        <View style={styles.tagRow}>
          {conversation.session?.device_name ? (
            <View style={[styles.deviceTag, dark && dl.deviceTag]}>
              <Text style={[styles.deviceTagText, dark && dl.tagText]} numberOfLines={1}>
                {conversation.session.device_name}
              </Text>
            </View>
          ) : null}

          {conversation.assigned_agent ? (
            <View
              style={[
                styles.agentTag,
                isAssignedToMe
                  ? (dark ? dl.agentTagMe : styles.agentTagMe)
                  : (dark ? dl.agentTagOther : styles.agentTagOther),
              ]}
            >
              <Text
                style={[
                  styles.agentTagText,
                  isAssignedToMe ? styles.agentTagTextMe : styles.agentTagTextOther,
                ]}
                numberOfLines={1}
              >
                {isAssignedToMe ? t('معي') : conversation.assigned_agent.name}
              </Text>
            </View>
          ) : null}

          {transferredFrom && (
            <View style={[styles.transferredTag, dark && dl.transferredTag]}>
              <Text style={[styles.transferredTagText, dark && dl.transferredTagText]} numberOfLines={1}>
                {t('↩ محولة من')} {transferredFrom}
              </Text>
            </View>
          )}

          {conversation.resolved_at ? (
            <View style={[styles.resolvedTag, dark && dl.resolvedTag]}>
              <Text style={[styles.resolvedTagText, dark && dl.tagText]} numberOfLines={1}>
                {t('✓ مكتمل')}
              </Text>
            </View>
          ) : null}

          {isSnoozed && (
            <View style={[styles.snoozedTag, dark && dl.snoozedTag]}>
              <MaterialCommunityIcons name="sleep" size={10} color={dark ? '#8B8FF8' : '#6366F1'} />
              <Text style={[styles.snoozedTagText, dark && dl.snoozedTagText]} numberOfLines={1}>
                {t('مؤجلة')}
              </Text>
            </View>
          )}

          {waitingMinutes >= 1 && (
            <View style={[styles.waitingTag, dark && dl.waitingTag]}>
              <Ionicons name="time-outline" size={10} color={dark ? '#F87171' : '#DC2626'} />
              <Text style={[styles.waitingTagText, dark && dl.waitingTagText]} numberOfLines={1}>
                {t('من')} {waitingMinutes >= 60
                  ? tf('{}س{}', Math.floor(waitingMinutes / 60), waitingMinutes % 60 ? tf(' {}د', waitingMinutes % 60) : '')
                  : tf('{} د', waitingMinutes)}
              </Text>
            </View>
          )}

          {listTags.slice(0, 2).map((lt) => {
            const c = lt.color || '#7C3AED';
            return (
              <View
                key={lt.name}
                style={[styles.listTag, { backgroundColor: `${c}1F`, borderColor: c }]}
              >
                <Text style={[styles.listTagText, { color: c }]} numberOfLines={1}>
                  {lt.name}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      <View style={styles.leftMeta}>
        <Text
          style={[
            styles.timeText,
            dark && dl.timeText,
            showUnreadHighlight && styles.timeTextUnread,
          ]}
        >
          {timeDisplay}
        </Text>

        <View style={styles.badgeRow}>
          {isMuted && (
            <MaterialCommunityIcons
              name="volume-off"
              size={15}
              color={dark ? ChatDark.meta : '#8696A0'}
            />
          )}

          {conversation.is_pinned && (
            <MaterialCommunityIcons
              name="pin"
              size={14}
              color={dark ? ChatDark.meta : '#667781'}
              style={styles.pinIcon}
            />
          )}

          {unreadTotal > 0 ? (
            <View style={[styles.unreadBadge, isMuted && (dark ? dl.unreadBadgeMuted : styles.unreadBadgeMuted)]}>
              <Text style={styles.unreadCount}>
                {unreadTotal > 99 ? '99+' : unreadTotal}
              </Text>
            </View>
          ) : isMarkedUnread ? (
            <View style={[styles.unreadDot, isMuted && (dark ? dl.unreadBadgeMuted : styles.unreadBadgeMuted)]} />
          ) : null}
        </View>
      </View>
    </TouchableOpacity>
  );
};

const baseStyles = StyleSheet.create({
  card: {
    height: CHAT_LIST_ITEM_HEIGHT,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingHorizontal: 14,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F0F2F5',
  },
  cardSelected: {
    backgroundColor: '#E8F8F5',
  },
  selectCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: '#94A3B8',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 10,
    backgroundColor: '#FFFFFF',
  },
  selectCircleActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  avatarContainer: {
    position: 'relative',
    marginLeft: 12,
  },
  onlineDot: {
    position: 'absolute',
    bottom: 1,
    left: 1,
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#25D366',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  centerInfo: {
    flex: 1,
    justifyContent: 'center',
  },
  topRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 5,
    marginBottom: 2,
  },
  contactName: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#111B21',
    flexShrink: 1,
    textAlign: 'right',
  },
  bottomRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 3,
    minHeight: 18,
  },
  ticks: {
    marginLeft: 2,
  },
  lastMessage: {
    fontSize: 12.5,
    color: '#667781',
    flexShrink: 1,
    textAlign: 'right',
  },
  typingText: {
    color: '#00A884',
    fontWeight: '600',
  },
  draftLabel: {
    color: '#E11D48',
    fontWeight: '600',
  },
  lastMessageUnread: {
    color: '#111B21',
    fontWeight: '600',
  },
  tagRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    marginTop: 3,
    minHeight: 16,
  },
  deviceTag: {
    backgroundColor: '#F0F2F5',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
    maxWidth: 85,
  },
  deviceTagText: {
    fontSize: 9.5,
    color: '#667781',
    fontWeight: '600',
  },
  agentTag: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
    maxWidth: 80,
  },
  agentTagMe: {
    backgroundColor: '#E8F8F5',
  },
  agentTagOther: {
    backgroundColor: '#FEF3C7',
  },
  agentTagText: {
    fontSize: 9.5,
    fontWeight: '700',
  },
  agentTagTextMe: {
    color: '#00A884',
  },
  agentTagTextOther: {
    color: '#D97706',
  },
  transferredTag: {
    backgroundColor: '#FFF7ED',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
    maxWidth: 110,
  },
  transferredTagText: {
    fontSize: 9,
    fontWeight: '700',
    color: '#EA580C',
  },
  resolvedTag: {
    backgroundColor: '#F0F2F5',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
  },
  resolvedTagText: {
    fontSize: 9,
    fontWeight: '700',
    color: '#667781',
  },
  listTag: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
    borderWidth: 1,
    maxWidth: 72,
  },
  listTagText: {
    fontSize: 9,
    fontWeight: '700',
  },
  snoozedTag: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#EEF2FF',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
  },
  snoozedTagText: {
    fontSize: 9,
    fontWeight: '700',
    color: '#6366F1',
  },
  waitingTag: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#FEF2F2',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
  },
  waitingTagText: {
    fontSize: 9,
    fontWeight: '800',
    color: '#DC2626',
  },
  leftMeta: {
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    minWidth: 56,
    height: 46,
    marginRight: 6,
  },
  timeText: {
    fontSize: 11,
    color: '#8696A0',
  },
  timeTextUnread: {
    color: '#00A884',
    fontWeight: '700',
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  pinIcon: {
    transform: [{ rotate: '45deg' }],
  },
  unreadBadge: {
    backgroundColor: '#25D366',
    borderRadius: 10,
    minWidth: 20,
    height: 20,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadBadgeMuted: {
    backgroundColor: '#94A3B8',
  },
  unreadDot: {
    width: 11,
    height: 11,
    borderRadius: 6,
    backgroundColor: '#25D366',
  },
  unreadCount: {
    color: '#FFFFFF',
    fontSize: 10.5,
    fontWeight: '800',
  },
});

// «الوضع الداكن» — rows ride on the ChatDark canvas; semantic accents
// (unread green, typing green, favorite heart, warning red) keep their
// colors, surfaces and text move to the shared palette.
const baseDl = StyleSheet.create({
  unreadBadgeMuted: { backgroundColor: ChatDark.surfaceAlt },
  card: { backgroundColor: ChatDark.bg, borderBottomColor: ChatDark.hairline },
  cardSelected: { backgroundColor: 'rgba(0,168,132,0.16)' },
  selectCircle: { borderColor: ChatDark.meta, backgroundColor: 'transparent' },
  onlineDot: { borderColor: ChatDark.bg },
  contactName: { color: ChatDark.text },
  lastMessage: { color: ChatDark.textSub },
  lastMessageUnread: { color: ChatDark.text },
  timeText: { color: ChatDark.meta },
  deviceTag: { backgroundColor: ChatDark.surfaceAlt },
  tagText: { color: ChatDark.meta },
  agentTagMe: { backgroundColor: 'rgba(0,168,132,0.16)' },
  agentTagOther: { backgroundColor: 'rgba(217,119,6,0.20)' },
  transferredTag: { backgroundColor: 'rgba(234,88,12,0.18)' },
  transferredTagText: { color: '#F59E0B' },
  resolvedTag: { backgroundColor: ChatDark.surfaceAlt },
  snoozedTag: { backgroundColor: 'rgba(99,102,241,0.18)' },
  snoozedTagText: { color: '#8B8FF8' },
  waitingTag: { backgroundColor: 'rgba(220,38,38,0.16)' },
  waitingTagText: { color: '#F87171' },
});

export const ChatListItem = React.memo(ChatListItemComponent);
