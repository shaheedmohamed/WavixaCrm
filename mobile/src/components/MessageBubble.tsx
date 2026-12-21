import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Animated,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Linking,
  ActivityIndicator,

} from 'react-native';
import ReAnimated, { withSpring, withTiming } from 'react-native-reanimated';
// expo-image decodes at the VIEW size with a real disk+memory cache — stock
// RN Image kept full-res bitmaps per mounted bubble (the OOM lag source).
import { Image as ExpoImage } from 'expo-image';
import { Ionicons, MaterialCommunityIcons, FontAwesome5 } from '@expo/vector-icons';
import { MessageText } from './MessageText';
import { LinkPreviewCard } from './LinkPreviewCard';
import { AudioMessageBubble } from './AudioMessageBubble';
import { VideoMessageBubble } from './VideoMessageBubble';
import { useAuth } from '../context/AuthContext';
import {
  avatarSrc,
  docInfo,
  formatBytes,
  isAudioMessage,
  isDocMessage,
  isPlaceholderText,
  mediaSrc,
  replyQuoteThumbSrc,
  resolveUrl,
  senderAvatarSrc,
  videoThumbSrc,
} from '../services/media';
import { Conversation, MentionRef, Message, StatusQuoteRef } from '../types/crm';
import { Colors, ChatDark } from '../constants/theme';
import { Config } from '../constants/config';
import { getCachedMediaUri, subscribeMediaCache } from '../services/mediaCache';
import { isRTL, locale, t, tf, useDirStyles } from '../services/i18n';
import { requestOpenUrl } from '../services/linkConfirm';

interface MessageBubbleProps {
  message: Message;
  isGroup?: boolean;
  // First message of a consecutive same-sender run in a group — controls the
  // avatar + name header (WhatsApp only shows it there, others just indent).
  isFirstInRun?: boolean;
  // Bubble directly above shares the same direction — pull the gap tight like
  // WhatsApp's consecutive-message runs instead of uniform spacing.
  tightAbove?: boolean;
  // Set when the row just landed while the chat was open — drives the
  // slide-in entry (undefined on history loads and older-page mounts).
  entryAnimation?: 'incoming' | 'outgoing' | null;
  conversation?: Pick<Conversation, 'id' | 'contact_jid' | 'contact_avatar' | 'session_id'> | null;
  contactTitle?: string;
  quoted?: Message | null;
  onActions?: (msg: Message) => void; // kept for callers — long-press now selects instead
  onViewMedia?: (msg: Message, kind: 'image' | 'video') => void;
  onPressQuoted?: (replyToId: string) => void;
  // Status-reply quote card tap — opens the status viewer (deep link).
  onPressStatusQuote?: (ref: StatusQuoteRef) => void;
  onRetry?: (msg: Message) => void;
  // Tap on a call-log bubble redials the contact — WhatsApp's "call back".
  onCallBack?: () => void;
  onDismissFailed?: (msg: Message) => void;
  onDoubleTapLike?: (msg: Message) => void;
  onPressReactions?: (msg: Message) => void;
  // Group sender header tap — opens the member card (message / call / …).
  onPressSender?: (sender: {
    phone: string | null;
    name: string | null;
    avatarUri?: string | null;
    color?: string;
  }) => void;
  // WhatsApp-style multi-select: while a selection is active every tap
  // toggles the message instead of opening media/like actions.
  selectionMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (msg: Message) => void;
  // Tap on an @mention chip — opens the same member card as the sender header.
  onPressMention?: (m: MentionRef) => void;
  // Tap on a phone number in the body — opens that customer's chat.
  onPressPhone?: (phone: string) => void;
  /** WhatsApp-dark palette — on when the waDark wallpaper is active. */
  dark?: boolean;
}

const SENDER_COLORS = [
  '#00A884',
  '#1F70C1',
  '#D63384',
  '#D97706',
  '#7C3AED',
  '#0D9488',
  '#EA580C',
];

// Same hue order, softened for the dark canvas — saturated name colors read
// harsh on #1D2F29 bubbles, so dark mode swaps in pastel variants (what
// WhatsApp does in its own dark theme).
const SENDER_COLORS_DARK = [
  '#5FD3B3',
  '#6BA9E8',
  '#E87FBB',
  '#E5A04C',
  '#9B7FE8',
  '#4FC4B8',
  '#E8875E',
];

// Slide-in entry for messages that arrive while the chat is open — the bubble
// rises from the composer's edge with a soft spring, like WhatsApp's send.
// bubbleEntry() itself runs on the JS thread while building the `entering`
// prop, so isRTL() is resolved there and the worklet captures a plain sign.
const bubbleEntry = (direction: 'incoming' | 'outgoing') => {
  const sign = isRTL()
    ? direction === 'outgoing' ? -1 : 1
    : direction === 'outgoing' ? 1 : -1;
  return () => {
    'worklet';
    return {
    initialValues: {
      opacity: 0,
      transform: [
        { translateX: 34 * sign },
        { translateY: 26 },
        { scale: 0.92 },
      ],
    },
    animations: {
      opacity: withTiming(1, { duration: 170 }),
      transform: [
        { translateX: withSpring(0, { damping: 19, stiffness: 240, mass: 0.65 }) },
        { translateY: withSpring(0, { damping: 19, stiffness: 240, mass: 0.65 }) },
        { scale: withSpring(1, { damping: 16, stiffness: 260, mass: 0.65 }) },
      ],
    },
    };
  };
};

const formatTime = (ts: string) => {
  try {
    const d = new Date(ts);
    let hours = d.getHours();
    const minutes = d.getMinutes().toString().padStart(2, '0');
    const ampm = hours >= 12 ? t('م') : t('ص');
    hours = hours % 12 || 12;
    return `${hours}:${minutes} ${ampm}`;
  } catch {
    return '';
  }
};

const quotedLabel = (m: Message): string => {
  const raw = (m.media_caption || m.message || '').trim();
  if (raw && !/^\[.+\]$/.test(raw)) return raw;
  const labels: Record<string, string> = {
    image: t('📷 صورة'),
    video: t('🎥 فيديو'),
    audio: t('🎤 تسجيل صوتي'),
    voice: t('🎤 تسجيل صوتي'),
    document: t('📄 ملف'),
    sticker: t('ملصق'),
    location: t('📍 موقع'),
    contact: t('👤 جهة اتصال'),
    call: t('📞 مكالمة'),
    poll: t('📊 استطلاع رأي'),
    event: t('📅 حدث'),
    invite: t('👥 دعوة مجموعة'),
  };
  return labels[m.message_type] || m.message || t('رسالة');
};

const MessageBubbleComponent: React.FC<MessageBubbleProps> = ({
  message,
  isGroup = false,
  isFirstInRun = false,
  tightAbove = false,
  entryAnimation = null,
  conversation,
  contactTitle,
  quoted,
  onViewMedia,
  onPressQuoted,
  onPressStatusQuote,
  onRetry,
  onDismissFailed,
  onCallBack,
  onDoubleTapLike,
  onPressReactions,
  onPressSender,
  onPressMention,
  onPressPhone,
  selectionMode = false,
  isSelected = false,
  onToggleSelect,
  dark = false,
}) => {
  const d = useDirStyles(baseD);
  const styles = useDirStyles(baseStyles);
  const { token, user, isAgent } = useAuth();
  const lastTapRef = useRef(0);
  const [likePulse] = useState(() => new Animated.Value(1));

  // Instant tactile feedback so the like feels immediate.
  const pulseLike = () => {
    likePulse.stopAnimation();
    likePulse.setValue(1);
    Animated.sequence([
      Animated.spring(likePulse, {
        toValue: 1.07,
        useNativeDriver: true,
        speed: 40,
        bounciness: 10,
      }),
      Animated.spring(likePulse, {
        toValue: 1,
        useNativeDriver: true,
        speed: 40,
        bounciness: 10,
      }),
    ]).start();
  };

  // WhatsApp-style double tap → like. A single tap stays a no-op.
  const handleBubblePress = () => {
    if (selectionMode) {
      onToggleSelect?.(message);
      return;
    }
    const now = Date.now();
    if (now - lastTapRef.current < 300) {
      lastTapRef.current = 0;
      if (onDoubleTapLike) {
        pulseLike();
        onDoubleTapLike(message);
      }
    } else {
      lastTapRef.current = now;
    }
  };
  const isOutgoing = message.direction === 'outgoing';
  // Sender attribution — owners/admins see which employee replied, or that
  // the message went out from the WhatsApp app itself. Agents don't get the
  // extra chrome (they only work their own queue anyway).
  const sentByLabel =
    isOutgoing && !isAgent && message.status !== 'failed'
      ? message.sent_by?.name || t('من الواتساب')
      : null;
  // WhatsApp shows the sender's avatar + name only on the first message of
  // a consecutive run; later ones just get the avatar-width indent.
  const isGroupIncoming = isGroup && !isOutgoing;
  const showGroupSender = isGroupIncoming && isFirstInRun;

  const senderIdx =
    Math.abs(
      (message.sender_name || message.from || '')
        .split('')
        .reduce((acc, c) => acc + c.charCodeAt(0), 0)
    ) % SENDER_COLORS.length;
  const senderColor = SENDER_COLORS[senderIdx];
  const senderTextColor = dark ? SENDER_COLORS_DARK[senderIdx] : senderColor;

  const groupDigits = conversation?.contact_jid?.replace(/\D/g, '') || '';
  const senderDisplayName =
    message.sender_name ||
    (message.sender_phone ? `+${message.sender_phone}` : null) ||
    (message.from && !message.from.includes(groupDigits) && message.from.length <= 15
      ? `+${message.from}`
      : null);
  // Plain-phone labels break inside RTL text (+20 10… renders as …10 20+)
  // — bidi isolates keep the digits LTR no matter what surrounds them.
  const senderLabel =
    senderDisplayName && /^[\d+\s()-]+$/.test(senderDisplayName)
      ? `\u2066${senderDisplayName}\u2069`
      : senderDisplayName;
  // Number used to open the member's 1:1 chat when the name is tapped.
  const senderPhone = (() => {
    const p = (message.sender_phone || '').replace(/\D/g, '');
    if (p.length >= 6) return p;
    const f = (message.from || '').replace(/\D/g, '');
    return f.length >= 6 && f.length <= 15 && f !== groupDigits ? f : null;
  })();
  const senderInitials = (senderDisplayName || t('ع')).slice(0, 1).toUpperCase();
  const [senderAvatarFailed, setSenderAvatarFailed] = useState(false);
  const senderAvatarUri = isGroupIncoming
    ? senderAvatarSrc(message, conversation?.session_id, token, groupDigits)
    : null;
  const videoPosterUri = videoThumbSrc(message, token);

  const mediaUri = mediaSrc(message, token);
  // Background prefetch drops the file on disk ahead of the view — a file://
  // source renders/plays instantly where the remote URI would fetch first.
  const cachedMediaUri = useSyncExternalStore(subscribeMediaCache, () => getCachedMediaUri(message));
  const quotedCachedMediaUri = useSyncExternalStore(subscribeMediaCache, () => getCachedMediaUri(quoted));
  const resolvedMediaUri = cachedMediaUri || mediaUri;
  const quotedThumbUri = replyQuoteThumbSrc(quoted, token, quotedCachedMediaUri);
  const contactAvatarUri = avatarSrc(conversation, token);

  // Lazy media (/crm/media/{id}) resolves through a decrypt download — show a
  // spinner while it lands, and a retry tile if the fetch fails: RN Image
  // caches the failure on the stable URI, so a retry has to change the query.
  const [imgState, setImgState] = useState<'loading' | 'ok' | 'error'>(resolvedMediaUri ? 'loading' : 'error');
  const [imgRetry, setImgRetry] = useState(0);
  const prevMediaUriRef = useRef(resolvedMediaUri);
  useEffect(() => {
    if (prevMediaUriRef.current === resolvedMediaUri) return;
    prevMediaUriRef.current = resolvedMediaUri;
    setImgState((cur) => (resolvedMediaUri ? (cur === 'ok' ? 'ok' : 'loading') : 'error'));
    setImgRetry(0);
  }, [resolvedMediaUri]);
  const retryableUri = (uri: string, n: number) =>
    n === 0 || !/^https?:/i.test(uri) ? uri : `${uri}${uri.includes('?') ? '&' : '?'}r=${n}`;
  const displayImageUri = resolvedMediaUri ? retryableUri(resolvedMediaUri, imgRetry) : null;

  const isUploading =
    message.status === 'pending' && typeof message.upload_progress === 'number';
  const progressPct = Math.max(0, Math.min(100, Math.round(message.upload_progress ?? 0)));
  const isFailed = message.status === 'failed';
  const isAmbiguous = message.status === 'ambiguous';

  const renderTicks = () => {
    if (!isOutgoing) return null;
    const status = message.status;
    if (status === 'failed') {
      return <Ionicons name="alert-circle" size={14} color="#EF4444" style={styles.tick} />;
    }
    if (status === 'ambiguous') {
      return <Ionicons name="time-outline" size={13} color="#D97706" style={styles.tick} />;
    }
    if (
      status === 'pending' ||
      status === 'queued' ||
      status === 'processing' ||
      status === 'retrying'
    ) {
      return <Ionicons name="time-outline" size={13} color="#8696A0" style={styles.tick} />;
    }
    if (status === 'read') {
      return <Ionicons name="checkmark-done" size={14} color="#53BDEB" style={styles.tick} />;
    }
    if (status === 'delivered') {
      return <Ionicons name="checkmark-done" size={14} color="#8696A0" style={styles.tick} />;
    }
    if (status === 'sent') {
      return <Ionicons name="checkmark" size={14} color="#8696A0" style={styles.tick} />;
    }
    return <Ionicons name="time-outline" size={13} color="#8696A0" style={styles.tick} />;
  };

  const type = message.message_type;
  const isImage = type === 'image' || type === 'sticker';
  const isVideo = type === 'video';
  const isAudio = isAudioMessage(message);
  const isDoc = isDocMessage(message);
  const isSpecialPill = ['location', 'contact', 'call'].includes(type);
  const isPoll = type === 'poll';
  const isEvent = type === 'event';
  const isInvite = type === 'invite';
  const pollData = message.payload?.poll ?? null;
  const eventData = message.payload?.event ?? null;
  const inviteData = message.payload?.invite ?? null;
  const displayCaption = message.media_caption || message.message;
  const showText =
    Boolean(displayCaption) &&
    !isSpecialPill &&
    !isPoll &&
    !isEvent &&
    !isInvite &&
    !isPlaceholderText(message);
  // Anything that reached us with no renderable content — never an empty bubble.
  const isUnsupported =
    !isImage &&
    !isVideo &&
    !isAudio &&
    !isDoc &&
    !isSpecialPill &&
    !isPoll &&
    !isEvent &&
    !isInvite &&
    !showText &&
    !message.revoked_at &&
    !isUploading &&
    !isFailed;
  const inviteLink = inviteData?.inviteCode
    ? `https://chat.whatsapp.com/${inviteData.inviteCode}`
    : null;

  const openDoc = () => {
    if (!isUploading && resolvedMediaUri) Linking.openURL(resolvedMediaUri).catch(() => {});
  };

  // Missed/declined calls get WhatsApp's red handset; connected ones stay green.
  const isMissedCall = type === 'call' && /فائتة|لم يتم الرد/.test(message.message || '');
  const pillIcon =
    type === 'location'
      ? '📍'
      : type === 'contact'
        ? '👤'
        : type === 'call'
          ? isMissedCall
            ? '📵'
            : isOutgoing
              ? '📞'
              : '📲'
          : '💬';
  const pillLabel =
    type === 'location'
      ? message.message || t('موقع')
      : type === 'contact'
        ? message.message || t('جهة اتصال')
        : type === 'call'
          ? message.message || t('مكالمة صوتية')
          : '';

  const doc = isDoc ? docInfo(message) : null;

  const audioAvatarUri = isOutgoing ? null : contactAvatarUri;
  const audioAvatarFallback = isOutgoing
    ? user?.name || 'U'
    : contactTitle || message.sender_name || t('ع');

  const renderMediaUploadOverlay = () => {
    if (!isUploading && !isFailed) return null;
    return (
      <View style={styles.uploadOverlay}>
        {isUploading ? (
          <View style={styles.uploadCard}>
            <ActivityIndicator size="small" color="#FFFFFF" />
            <Text style={styles.uploadPctText}>{`${progressPct}%`}</Text>
            <View style={styles.uploadTrack}>
              <View style={[styles.uploadFill, { width: `${Math.max(6, progressPct)}%` }]} />
            </View>
          </View>
        ) : (
          <TouchableOpacity
            style={styles.failedOverlayBtn}
            onPress={() => onRetry?.(message)}
            activeOpacity={0.85}
          >
            <Ionicons name="refresh" size={20} color="#FFFFFF" />
            <Text style={styles.failedOverlayText}>{t('إعادة الرفع')}</Text>
          </TouchableOpacity>
        )}
      </View>
    );
  };

  // WhatsApp keeps the outer-top corner tight — which corner that is follows
  // the layout direction, so flip it on RTL builds.
  const tightCorner = isOutgoing
    ? isRTL()
      ? styles.tightCornerTopLeft
      : styles.tightCornerTopRight
    : isRTL()
      ? styles.tightCornerTopRight
      : styles.tightCornerTopLeft;

  return (
    <ReAnimated.View
      entering={entryAnimation ? bubbleEntry(entryAnimation) : undefined}
      style={[
        styles.container,
        isOutgoing ? styles.containerOutgoing : styles.containerIncoming,
        tightAbove ? styles.containerTight : styles.containerRunStart,
      ]}
    >
      <View
        style={[
          styles.bubbleRow,
          isOutgoing ? styles.bubbleRowOutgoing : styles.bubbleRowIncoming,
        ]}
      >
        {isGroupIncoming && (
          <View style={styles.groupAvatarWrap}>
            {showGroupSender ? (
              <TouchableOpacity
                style={[styles.groupAvatar, { backgroundColor: senderColor }]}
                onPress={() =>
                  onPressSender?.({
                    phone: senderPhone,
                    name: message.sender_name || null,
                    avatarUri: senderAvatarUri,
                    color: senderColor,
                  })
                }
                disabled={!onPressSender}
                activeOpacity={0.8}
              >
                <Text style={styles.groupAvatarText}>{senderInitials}</Text>
                {senderAvatarUri && !senderAvatarFailed ? (
                  <ExpoImage
                    source={{ uri: senderAvatarUri }}
                    style={StyleSheet.absoluteFill}
                    contentFit="cover"
                    onError={() => setSenderAvatarFailed(true)}
                  />
                ) : null}
              </TouchableOpacity>
            ) : null}
          </View>
        )}

        <Animated.View style={{ transform: [{ scale: likePulse }] }}>
        <TouchableOpacity
          style={[
            styles.bubble,
            isOutgoing ? styles.bubbleOutgoing : styles.bubbleIncoming,
            dark && (isOutgoing ? d.bubbleOutgoing : d.bubbleIncoming),
            tightCorner,
            isFailed && styles.bubbleFailed,
          ]}
          onLongPress={() => {
            // WhatsApp behavior: long-press enters multi-select immediately —
            // the actions sheet is reached via the ⋮ overflow in the bar.
            if (message.client_temp_id) return;
            onToggleSelect?.(message);
          }}
          onPress={handleBubblePress}
          activeOpacity={0.9}
          delayLongPress={240}
        >
          {isSelected ? (
            <View style={styles.selectedOverlay}>
              <Ionicons
                name="checkmark-circle"
                size={22}
                color={Colors.primary}
                style={styles.selectedCheck}
              />
            </View>
          ) : null}
          {showGroupSender && senderDisplayName ? (
            <TouchableOpacity
              onPress={() =>
                onPressSender?.({
                  phone: senderPhone,
                  name: message.sender_name || null,
                  avatarUri: senderAvatarUri,
                  color: senderColor,
                })
              }
              disabled={!onPressSender}
              activeOpacity={0.7}
            >
              <Text style={[styles.senderName, { color: senderTextColor }]}>{senderLabel}</Text>
            </TouchableOpacity>
          ) : null}

          {message.is_forwarded ? (
            <View style={styles.forwardedRow}>
              <Ionicons name="arrow-redo" size={11} color="#8696A0" />
              <Text style={[styles.forwardedText, dark && d.forwardedText]}>{t('مُعاد توجيهها')}</Text>
            </View>
          ) : null}

          {(() => {
            // Reply-to-a-status — WhatsApp renders a "الحالة" card with the
            // story thumbnail, and tapping it opens the status viewer.
            const sq =
              message.payload?.status_reply ?? message.payload?.status_quote ?? null;
            if (sq) {
              const sqThumb = sq.media_url
                ? resolveUrl(sq.media_url)
                : sq.status_id && token
                  ? Config.getStatusMediaUrl(sq.status_id, token)
                  : null;
              const sqIcon =
                sq.type === 'video'
                  ? 'videocam'
                  : sq.type === 'image'
                    ? 'image'
                    : sq.type === 'voice' || sq.type === 'audio'
                      ? 'mic'
                      : 'text';
              return (
                <TouchableOpacity
                  style={[styles.quoteBox, dark && d.quoteBox, styles.statusQuoteBox]}
                  onPress={() => onPressStatusQuote?.(sq)}
                  activeOpacity={0.75}
                >
                  <View style={styles.statusQuoteCol}>
                    <View style={styles.statusQuoteTitleRow}>
                      <MaterialCommunityIcons
                        name="circle-slice-8"
                        size={12}
                        color="#25D366"
                      />
                      <Text style={styles.statusQuoteTitle} numberOfLines={1}>
                        {sq.is_mine ? t('حالتي') : t('الحالة')}
                        {sq.deleted_at ? ` · ${t('محذوفة')}` : ''}
                      </Text>
                    </View>
                    <Text style={[styles.quoteText, dark && d.quoteText]} numberOfLines={1}>
                      {sq.body?.trim()
                        ? sq.body
                        : sq.type === 'image'
                          ? t('📷 صورة')
                          : sq.type === 'video'
                            ? t('🎥 فيديو')
                            : sq.type === 'voice' || sq.type === 'audio'
                              ? t('🎤 حالة صوتية')
                              : t('حالة')}
                    </Text>
                  </View>
                  {sqThumb ? (
                    <ExpoImage
                      source={{ uri: sqThumb }}
                      style={styles.statusQuoteThumb}
                      contentFit="cover"
                    />
                  ) : (
                    <View style={styles.statusQuoteThumbIcon}>
                      <Ionicons name={sqIcon} size={16} color="#FFFFFF" />
                    </View>
                  )}
                </TouchableOpacity>
              );
            }
            return message.reply_to_id ? (
              <TouchableOpacity
                style={[styles.quoteBox, dark && d.quoteBox]}
                onPress={() =>
                  message.reply_to_id && onPressQuoted?.(String(message.reply_to_id))
                }
                activeOpacity={0.75}
              >
                {quoted ? (
                  <>
                    <View style={styles.quoteTextCol}>
                      <Text style={styles.quoteSender} numberOfLines={1}>
                        {quoted.direction === 'outgoing'
                          ? t('أنت')
                          : quoted.sender_name || contactTitle || t('العميل')}
                      </Text>
                      <Text style={[styles.quoteText, dark && d.quoteText]} numberOfLines={1}>
                        {quotedLabel(quoted)}
                      </Text>
                    </View>
                    {quotedThumbUri || ['image', 'video', 'sticker'].includes(quoted.message_type) ? (
                      <View style={[styles.quoteThumb, dark && d.quoteThumb]}>
                        {quotedThumbUri ? (
                          <ExpoImage
                            source={{ uri: quotedThumbUri }}
                            style={styles.quoteThumbImage}
                            contentFit="cover"
                          />
                        ) : (
                          <Ionicons
                            name={quoted.message_type === 'video' ? 'videocam' : 'image'}
                            size={16}
                            color={dark ? ChatDark.meta : '#667781'}
                          />
                        )}
                        {quoted.message_type === 'video' && quotedThumbUri ? (
                          <View style={styles.quoteVideoBadge}>
                            <Ionicons name="play" size={9} color="#FFFFFF" />
                          </View>
                        ) : null}
                      </View>
                    ) : null}
                  </>
                ) : (
                  <Text style={[styles.quoteText, dark && d.quoteText]}>{t('رد على رسالة')}</Text>
                )}
              </TouchableOpacity>
            ) : null;
          })()}

          {message.revoked_at ? (
            <View style={[styles.revokedBox, dark && d.revokedBox]}>
              <MaterialCommunityIcons name="cancel" size={14} color="#EF4444" />
              <Text style={[styles.revokedText, dark && d.revokedText]}>
                {isOutgoing
                  ? t('حذفتَ هذه الرسالة لدى الجميع')
                  : t('العميل حذف هذه الرسالة — المحتوى محفوظ')}
              </Text>
            </View>
          ) : null}

          {message.is_view_once ? (
            <View style={styles.viewOnceRow}>
              <Ionicons name="eye" size={13} color={isOutgoing ? '#BBF7D0' : Colors.primary} />
              <Text style={[styles.viewOnceText, isOutgoing && styles.viewOnceTextOut]}>
                {type === 'video' ? t('فيديو لمرة واحدة') : t('صورة لمرة واحدة')}
                {' — '}
                {t('محفوظة في السجل')}
              </Text>
            </View>
          ) : null}

          {isPoll ? (
            <View style={styles.pollCard}>
              <View style={styles.pollHeader}>
                <Ionicons name="stats-chart" size={15} color={Colors.primary} />
                <Text style={styles.pollHeaderText}>{t('استطلاع رأي')}</Text>
              </View>
              <Text style={[styles.pollQuestion, dark && d.pollQuestion]}>{pollData?.name || message.message || t('استطلاع رأي')}</Text>
              {(pollData?.options || []).map((opt, i) => (
                <View key={i} style={[styles.pollOption, dark && d.pollOption]}>
                  <View style={styles.pollOptionDot} />
                  <Text style={[styles.pollOptionText, dark && d.pollOptionText]} numberOfLines={2}>{opt}</Text>
                </View>
              ))}
              {pollData && pollData.selectableCount > 1 ? (
                <Text style={[styles.pollHint, dark && d.pollHint, dark && d.pollHint]}>{t('اختيار')} {pollData.selectableCount} {t('إجابات')}</Text>
              ) : null}
            </View>
          ) : null}

          {isEvent ? (
            <View style={styles.pollCard}>
              <View style={styles.pollHeader}>
                <Ionicons name="calendar" size={15} color={Colors.primary} />
                <Text style={styles.pollHeaderText}>
                  {eventData?.isCanceled ? t('حدث — أُلغي') : t('حدث')}
                </Text>
              </View>
              <Text style={[styles.pollQuestion, dark && d.pollQuestion, eventData?.isCanceled && { textDecorationLine: 'line-through' }]}>
                {eventData?.name || message.message || t('حدث')}
              </Text>
              {eventData?.description ? (
                <Text style={[styles.eventDesc, dark && d.eventDesc]}>{eventData.description}</Text>
              ) : null}
              {eventData?.startTime ? (
                <Text style={[styles.eventMeta, dark && d.eventMeta]}>
                  📅 {new Date(eventData.startTime * 1000).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' })}
                  {eventData.endTime
                    ? ` — ${new Date(eventData.endTime * 1000).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' })}`
                    : ''}
                </Text>
              ) : null}
              {eventData?.locationName ? (
                <Text style={[styles.eventMeta, dark && d.eventMeta]}>📍 {eventData.locationName}</Text>
              ) : null}
            </View>
          ) : null}

          {isInvite ? (
            <TouchableOpacity
              style={styles.pollCard}
              activeOpacity={inviteLink ? 0.7 : 1}
              onPress={() => inviteLink && requestOpenUrl(inviteLink)}
            >
              <View style={styles.pollHeader}>
                <Ionicons name="people" size={15} color={Colors.primary} />
                <Text style={styles.pollHeaderText}>{t('دعوة مجموعة')}</Text>
              </View>
              <Text style={[styles.pollQuestion, dark && d.pollQuestion]}>
                {inviteData?.groupName || message.message || t('دعوة مجموعة')}
              </Text>
              {inviteData?.caption ? <Text style={[styles.eventDesc, dark && d.eventDesc]}>{inviteData.caption}</Text> : null}
              {inviteLink ? <Text style={[styles.inviteLink, dark && d.inviteLink]}>{t('اضغط لفتح الدعوة')}</Text> : null}
            </TouchableOpacity>
          ) : null}

          {isUnsupported ? (
            <View style={styles.unsupportedRow}>
              <Ionicons name="alert-circle-outline" size={14} color="#8696A0" />
              <Text style={[styles.unsupportedText, dark && d.unsupportedText, dark && d.unsupportedText]}>
                {t('نوع رسالة غير مدعوم — شوفها في واتساب')}
              </Text>
            </View>
          ) : null}

          {isImage && displayImageUri ? (
            <TouchableOpacity
              style={[
                type === 'sticker' ? styles.stickerWrap : styles.imageWrap,
                dark && type !== 'sticker' && d.imageWrap,
              ]}
              onPress={() =>
                selectionMode
                  ? onToggleSelect?.(message)
                  : !isUploading && onViewMedia?.(message, 'image')
              }
              onLongPress={() =>
                !message.client_temp_id && onToggleSelect?.(message)
              }
              delayLongPress={240}
              activeOpacity={0.9}
            >
              <ExpoImage
                source={{
                  uri: displayImageUri,
                }}
                style={[
                  styles.mediaImage,
                  message.local_uri && message.edit_spec?.rotation
                    ? { transform: [{ rotate: `${message.edit_spec.rotation}deg` }] }
                    : null,
                ]}
                contentFit={type === 'sticker' ? 'contain' : 'cover'}
                transition={120}
                onLoad={() => setImgState('ok')}
                onError={() => setImgState('error')}
              />
              {imgState === 'loading' && !isUploading && !isFailed ? (
                <View style={[styles.mediaStateOverlay, dark && d.mediaStateOverlay]} pointerEvents="none">
                  <ActivityIndicator size="small" color="#8696A0" />
                </View>
              ) : null}
              {imgState === 'error' ? (
                <TouchableOpacity
                  style={[styles.mediaStateOverlay, dark && d.mediaStateOverlay]}
                  activeOpacity={0.8}
                  onPress={() => {
                    setImgState('loading');
                    setImgRetry((n) => n + 1);
                  }}
                >
                  <Ionicons name="refresh" size={22} color="#8696A0" />
                  <Text style={[styles.mediaMissingText, dark && d.mediaMissingText, dark && d.mediaMissingText]}>{t('اضغط لإعادة التحميل')}</Text>
                </TouchableOpacity>
              ) : null}
              {renderMediaUploadOverlay()}
            </TouchableOpacity>
          ) : null}

          {isImage && !displayImageUri ? (
            <View style={[type === 'sticker' ? styles.stickerWrap : styles.imageWrap, dark && type !== 'sticker' && d.imageWrap, styles.mediaMissingWrap]}>
              <Ionicons name="image-outline" size={26} color="#8696A0" />
              <Text style={[styles.mediaMissingText, dark && d.mediaMissingText, dark && d.mediaMissingText]}>{t('الصورة غير متاحة')}</Text>
            </View>
          ) : null}

          {isVideo && resolvedMediaUri ? (
            <View style={styles.videoWrapOuter}>
              <VideoMessageBubble
                uri={resolvedMediaUri}
                durationSeconds={message.media_meta?.seconds}
                fileName={message.media_meta?.fileName}
                posterUri={videoPosterUri}
                disabled={isUploading}
                onPress={() =>
                  selectionMode
                    ? onToggleSelect?.(message)
                    : !isUploading && onViewMedia?.(message, 'video')
                }
                onLongPress={() =>
                  !message.client_temp_id && onToggleSelect?.(message)
                }
              />
              {renderMediaUploadOverlay()}
            </View>
          ) : null}

          {isAudio && resolvedMediaUri ? (
            <View>
              <AudioMessageBubble
                message={message}
                uri={resolvedMediaUri}
                isOutgoing={isOutgoing}
                avatarUri={audioAvatarUri}
                avatarFallback={audioAvatarFallback}
                dark={dark}
                footer={
                  <>
                    <Text style={[styles.timeText, dark && d.timeText]}>
                      {formatTime(message.timestamp)}
                    </Text>
                    {renderTicks()}
                    {message.starred_at ? (
                      <Ionicons name="star" size={11} color="#F59E0B" style={isRTL() ? { marginLeft: 3 } : { marginRight: 3 }} />
                    ) : null}
                    {sentByLabel ? (
                      <Text style={[styles.sentByText, dark && d.sentByText, dark && d.sentByText]} numberOfLines={1}>
                        · {sentByLabel}
                      </Text>
                    ) : null}
                  </>
                }
              />
              {isUploading && (
                <View style={styles.inlineUploadBarWrap}>
                  <View style={[styles.inlineUploadTrack, dark && d.inlineUploadTrack]}>
                    <View
                      style={[styles.inlineUploadFill, { width: `${Math.max(6, progressPct)}%` }]}
                    />
                  </View>
                  <Text style={[styles.inlineUploadLabel, dark && d.inlineUploadLabel]}>{`${progressPct}%`}</Text>
                </View>
              )}
            </View>
          ) : null}

          {isDoc && doc ? (
            <View>
              <TouchableOpacity
                style={[styles.docCard, dark && d.docCard]}
                onPress={() =>
                  selectionMode ? onToggleSelect?.(message) : openDoc()
                }
                onLongPress={() =>
                  !message.client_temp_id && onToggleSelect?.(message)
                }
                delayLongPress={240}
                disabled={!resolvedMediaUri || isUploading}
                activeOpacity={0.8}
              >
                <View style={[styles.docIcon, { backgroundColor: doc.color }]}>
                  <FontAwesome5 name="file-alt" size={20} color="#FFFFFF" />
                  <Text style={styles.docExt} numberOfLines={1}>
                    {doc.ext}
                  </Text>
                </View>
                <View style={styles.docInfo}>
                  <Text style={[styles.docName, dark && d.docName]} numberOfLines={1}>
                    {doc.fileName}
                  </Text>
                  <Text style={[styles.docSub, dark && d.docSub]}>
                    {isUploading
                      ? tf('جاري الرفع {}%{}', progressPct, message.media_size ? ` • ${formatBytes(message.media_size)}` : '')
                      : doc.sub}
                  </Text>
                </View>
                {isUploading ? (
                  <ActivityIndicator size="small" color={Colors.primary} />
                ) : resolvedMediaUri ? (
                  <Ionicons name="download-outline" size={18} color={dark ? ChatDark.meta : '#667781'} />
                ) : null}
              </TouchableOpacity>
              {isUploading && (
                <View style={[styles.inlineUploadTrack, dark && d.inlineUploadTrack]}>
                  <View
                    style={[styles.inlineUploadFill, { width: `${Math.max(6, progressPct)}%` }]}
                  />
                </View>
              )}
            </View>
          ) : null}

          {isSpecialPill ? (
            type === 'call' && onCallBack ? (
              <TouchableOpacity
                style={[styles.pillRow, dark && d.pillRow]}
                onPress={onCallBack}
                activeOpacity={0.7}
                disabled={selectionMode}
              >
                <Text style={styles.pillIcon}>{pillIcon}</Text>
                <Text style={[styles.pillText, dark && d.pillText]} numberOfLines={2}>
                  {pillLabel}
                </Text>
                <Ionicons
                  name="call"
                  size={15}
                  color={isMissedCall ? '#EA0038' : Colors.primary}
                  style={styles.pillCallIcon}
                />
              </TouchableOpacity>
            ) : (
              <View style={[styles.pillRow, dark && d.pillRow]}>
                <Text style={styles.pillIcon}>{pillIcon}</Text>
                <Text style={[styles.pillText, dark && d.pillText]} numberOfLines={2}>
                  {pillLabel}
                </Text>
              </View>
            )
          ) : null}

          {showText ? (
            <MessageText
              text={displayCaption!}
              isOutgoing={isOutgoing}
              mentions={message.mentions}
              onPressMention={onPressMention}
              onPressPhone={onPressPhone}
              dark={dark}
            />
          ) : null}

          {showText && !resolvedMediaUri ? (
            <LinkPreviewCard text={displayCaption} outgoing={isOutgoing} dark={dark} />
          ) : null}

          {isAudio && resolvedMediaUri ? null : (
            <View style={styles.metaRow}>
              {renderTicks()}
              <Text style={[styles.timeText, dark && d.timeText]}>
                {formatTime(message.timestamp)}
              </Text>
              {message.edited_at ? (
                <Text style={[styles.editedText, dark && d.editedText, dark && d.editedText]}>{t('معدّلة')}</Text>
              ) : null}
              {message.starred_at ? (
                <Ionicons name="star" size={11} color="#F59E0B" style={isRTL() ? { marginLeft: 3 } : { marginRight: 3 }} />
              ) : null}
              {sentByLabel ? (
                <Text style={[styles.sentByText, dark && d.sentByText, dark && d.sentByText]} numberOfLines={1}>
                  · {sentByLabel}
                </Text>
              ) : null}
            </View>
          )}
        </TouchableOpacity>
        </Animated.View>
      </View>

      {(isFailed || isAmbiguous) && (
        <View style={styles.failedActionRow}>
          <TouchableOpacity
            style={[styles.retryChip, isAmbiguous && { backgroundColor: '#D97706' }]}
            onPress={() => onRetry?.(message)}
            activeOpacity={0.75}
          >
            <Ionicons name="refresh" size={13} color="#FFFFFF" />
            <Text style={styles.retryChipText} numberOfLines={1}>
              {isAmbiguous
                ? t('جاري التأكد من الإرسال • تحقق / إعادة')
                : message.error_message
                  ? tf('{} • إعادة', message.error_message.slice(0, 42))
                  : t('فشل الإرسال • إعادة المحاولة')}
            </Text>
          </TouchableOpacity>

          {onDismissFailed && message.client_temp_id && (
            <TouchableOpacity
              style={styles.dismissFailedBtn}
              onPress={() => onDismissFailed(message)}
              hitSlop={6}
            >
              <Ionicons name="close" size={14} color="#EF4444" />
            </TouchableOpacity>
          )}
        </View>
      )}

      {message.reactions && message.reactions.length > 0 ? (
        <TouchableOpacity
          style={[
            styles.reactionsRow,
            isOutgoing ? styles.reactionsOutgoing : styles.reactionsIncoming,
            dark && d.reactionsRow,
          ]}
          activeOpacity={0.75}
          onPress={() => onPressReactions?.(message)}
        >
          {message.reactions.map((r, i) => (
            <Text key={i} style={styles.reactionEmoji}>
              {r.emoji}
            </Text>
          ))}
          {message.reactions.length > 1 ? (
            <Text style={styles.reactionCount}>{message.reactions.length}</Text>
          ) : null}
        </TouchableOpacity>
      ) : null}
    </ReAnimated.View>
  );
};

const baseStyles = StyleSheet.create({
  container: {
    paddingHorizontal: 8,
    marginBottom: 1.5,
  },
  // Same-direction run: nearly flush like WhatsApp's stacked bubbles.
  containerTight: {
    marginTop: 1.5,
  },
  containerRunStart: {
    marginTop: 7,
  },
  containerOutgoing: {
    alignItems: 'flex-end',
  },
  containerIncoming: {
    alignItems: 'flex-start',
  },
  bubbleRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    maxWidth: '80%',
    gap: 6,
  },
  bubbleRowOutgoing: {
    justifyContent: 'flex-end',
  },
  bubbleRowIncoming: {
    justifyContent: 'flex-start',
  },
  selectedOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,168,132,0.14)',
    borderRadius: 10,
    justifyContent: 'flex-start',
    alignItems: 'flex-start',
  },
  selectedCheck: {
    margin: 4,
    backgroundColor: '#FFFFFF',
    borderRadius: 11,
  },
  groupAvatarWrap: {
    paddingBottom: 2,
    width: 26,
  },
  groupAvatar: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    overflow: 'hidden',
    justifyContent: 'center',
  },
  groupAvatarText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  bubble: {
    maxWidth: '100%',
    minWidth: 84,
    borderRadius: 12,
    paddingHorizontal: 9,
    paddingTop: 5.5,
    paddingBottom: 5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.12,
    shadowRadius: 1.5,
    elevation: 1,
  },
  tightCornerTopLeft: {
    borderTopLeftRadius: 4,
  },
  tightCornerTopRight: {
    borderTopRightRadius: 4,
  },
  bubbleOutgoing: {
    backgroundColor: '#D9FDD3',
  },
  bubbleIncoming: {
    backgroundColor: '#FFFFFF',
  },
  bubbleFailed: {
    borderWidth: 1,
    borderColor: '#FCA5A5',
  },
  senderName: {
    fontSize: 11.5,
    fontWeight: '700',
    textAlign: 'right',
    marginBottom: 2,
  },
  forwardedRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    marginBottom: 2,
  },
  forwardedText: {
    fontSize: 10,
    fontStyle: 'italic',
    color: '#8696A0',
  },
  quoteBox: {
    backgroundColor: 'rgba(0,0,0,0.045)',
    borderRightWidth: 3.5,
    borderRightColor: '#00A884',
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 4.5,
    marginBottom: 4,
    flexDirection: 'row-reverse',
    alignItems: 'center',
  },
  quoteSender: {
    fontSize: 11,
    fontWeight: '800',
    color: '#00A884',
    textAlign: 'right',
  },
  quoteText: {
    fontSize: 11.5,
    color: '#54656F',
    textAlign: 'right',
    marginTop: 1,
  },
  quoteTextCol: {
    flex: 1,
  },
  quoteThumb: {
    width: 36,
    height: 36,
    borderRadius: 6,
    marginRight: 8,
    overflow: 'hidden',
    backgroundColor: 'rgba(0,0,0,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  quoteThumbImage: {
    width: '100%',
    height: '100%',
  },
  quoteVideoBadge: {
    position: 'absolute',
    top: 9,
    left: 9,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(0,0,0,0.48)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Status-reply card: green "الحالة" title + story thumbnail at the end
  // edge — WhatsApp's exact layout for replies to a status.
  statusQuoteBox: { flexDirection: 'row', alignItems: 'center' },
  statusQuoteCol: { flex: 1, paddingStart: 2 },
  statusQuoteTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    justifyContent: 'flex-end',
  },
  statusQuoteTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: '#25D366',
  },
  statusQuoteThumb: {
    width: 36,
    height: 36,
    borderRadius: 6,
    marginStart: 8,
  },
  statusQuoteThumbIcon: {
    width: 36,
    height: 36,
    borderRadius: 6,
    marginStart: 8,
    backgroundColor: '#075E54',
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    marginTop: 1,
    gap: 3,
  },
  timeText: {
    fontSize: 10.5,
    color: '#667781',
  },
  editedText: {
    fontSize: 10,
    fontStyle: 'italic',
    color: '#8696A0',
  },
  viewOnceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginBottom: 4,
  },
  viewOnceText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: Colors.primary,
  },
  viewOnceTextOut: {
    color: '#BBF7D0',
  },
  pollCard: {
    minWidth: 200,
    maxWidth: 250,
    marginBottom: 2,
  },
  pollHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginBottom: 3,
  },
  pollHeaderText: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.primary,
  },
  pollQuestion: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#111B21',
    marginBottom: 6,
    textAlign: 'right',
  },
  pollOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: 'rgba(0,168,132,0.07)',
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 7,
    marginTop: 4,
  },
  pollOptionDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: Colors.primary,
  },
  pollOptionText: {
    flex: 1,
    fontSize: 13,
    color: '#111B21',
    textAlign: 'right',
  },
  pollHint: {
    fontSize: 10.5,
    color: '#8696A0',
    marginTop: 6,
    textAlign: 'right',
  },
  eventDesc: {
    fontSize: 12.5,
    color: '#3B4A54',
    marginBottom: 4,
    textAlign: 'right',
  },
  eventMeta: {
    fontSize: 12,
    color: '#54656F',
    marginTop: 2,
    textAlign: 'right',
  },
  inviteLink: {
    fontSize: 12,
    color: '#027EB5',
    fontWeight: '600',
    marginTop: 6,
    textAlign: 'right',
  },
  unsupportedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 2,
  },
  unsupportedText: {
    fontSize: 12.5,
    fontStyle: 'italic',
    color: '#8696A0',
  },
  sentByText: {
    fontSize: 10,
    fontWeight: '600',
    color: '#8696A0',
    maxWidth: 110,
  },
  tick: {
    marginRight: 1,
  },
  imageWrap: {
    width: 226,
    height: 186,
    borderRadius: 10,
    overflow: 'hidden',
    marginBottom: 4,
    backgroundColor: '#E9EDEF',
    position: 'relative',
  },
  videoWrapOuter: {
    position: 'relative',
  },
  stickerWrap: {
    width: 140,
    height: 140,
    marginBottom: 4,
    position: 'relative',
  },
  mediaImage: {
    width: '100%',
    height: '100%',
  },
  mediaStateOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    backgroundColor: 'rgba(233, 237, 239, 0.65)',
  },
  mediaMissingWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  mediaMissingText: {
    fontSize: 12,
    color: '#8696A0',
  },
  uploadOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(11, 20, 26, 0.52)',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    paddingHorizontal: 14,
  },
  uploadCard: {
    width: '100%',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(17, 27, 33, 0.78)',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
  },
  uploadPctText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '700',
  },
  uploadTrack: {
    width: '100%',
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.22)',
    overflow: 'hidden',
  },
  uploadFill: {
    height: '100%',
    backgroundColor: '#25D366',
    borderRadius: 3,
  },
  failedOverlayBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(239, 68, 68, 0.9)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
  },
  failedOverlayText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  inlineUploadBarWrap: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
    marginBottom: 2,
  },
  inlineUploadTrack: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(0,0,0,0.1)',
    overflow: 'hidden',
    marginBottom: 4,
  },
  inlineUploadFill: {
    height: '100%',
    backgroundColor: Colors.primary,
    borderRadius: 2,
  },
  inlineUploadLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: Colors.primaryDark,
  },
  failedActionRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 6,
    marginTop: 4,
  },
  retryChip: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#EF4444',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  retryChipText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  dismissFailedBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  docCard: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.045)',
    borderRadius: 10,
    padding: 8,
    gap: 10,
    minWidth: 215,
    maxWidth: 280,
    marginBottom: 4,
  },
  docIcon: {
    width: 42,
    height: 46,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  docExt: {
    fontSize: 7.5,
    fontWeight: '900',
    color: '#FFFFFF',
    marginTop: 1,
  },
  docInfo: {
    flex: 1,
    alignItems: 'flex-end',
  },
  docName: {
    fontSize: 12,
    fontWeight: '700',
    color: '#111B21',
    textAlign: 'right',
  },
  docSub: {
    fontSize: 10,
    color: '#667781',
    marginTop: 2,
    textAlign: 'right',
  },
  pillRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.04)',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    gap: 6,
    marginBottom: 4,
  },
  pillIcon: {
    fontSize: 14,
  },
  pillText: {
    fontSize: 12,
    color: '#111B21',
    flexShrink: 1,
    textAlign: 'right',
  },
  pillCallIcon: {
    marginStart: 4,
  },
  revokedBox: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    marginBottom: 4,
  },
  revokedText: {
    fontSize: 11,
    color: '#EF4444',
    fontWeight: '600',
  },
  reactionsRow: {
    flexDirection: 'row',
    gap: 2,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingHorizontal: 5,
    paddingVertical: 1,
    marginTop: -8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E2E8F0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 2,
    elevation: 2,
  },
  reactionsOutgoing: {
    marginRight: 6,
  },
  reactionsIncoming: {
    marginLeft: 32,
  },
  reactionEmoji: {
    fontSize: 12,
  },
  reactionCount: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#00A884',
    alignSelf: 'center',
    marginHorizontal: 2,
  },
});

// WhatsApp dark-theme overrides — applied over the light styles when the
// waDark wallpaper is on. Colors come from the shared ChatDark palette so
// the bubbles stay inside the header's green hue family.
const baseD = StyleSheet.create({
  pollHint: { color: ChatDark.meta },
  unsupportedText: { color: ChatDark.meta },
  mediaMissingText: { color: ChatDark.meta },
  sentByText: { color: ChatDark.meta },
  editedText: { color: ChatDark.meta },
  bubbleOutgoing: { backgroundColor: ChatDark.bubbleOut },
  bubbleIncoming: { backgroundColor: ChatDark.bubbleIn },
  quoteBox: { backgroundColor: ChatDark.inset },
  quoteText: { color: ChatDark.meta },
  quoteThumb: { backgroundColor: ChatDark.surfaceAlt },
  timeText: { color: ChatDark.meta },
  pollQuestion: { color: ChatDark.text },
  pollOption: { backgroundColor: 'rgba(255,255,255,0.08)' },
  pollOptionText: { color: ChatDark.text },
  eventDesc: { color: ChatDark.textSub },
  eventMeta: { color: ChatDark.meta },
  inviteLink: { color: ChatDark.link },
  imageWrap: { backgroundColor: ChatDark.surfaceAlt },
  mediaStateOverlay: { backgroundColor: 'rgba(14, 42, 34, 0.65)' },
  inlineUploadTrack: { backgroundColor: 'rgba(255,255,255,0.15)' },
  inlineUploadLabel: { color: ChatDark.text },
  docCard: { backgroundColor: ChatDark.inset },
  docName: { color: ChatDark.text },
  docSub: { color: ChatDark.meta },
  pillRow: { backgroundColor: ChatDark.inset },
  pillText: { color: ChatDark.text },
  forwardedText: { color: ChatDark.meta },
  revokedBox: { backgroundColor: 'rgba(239,68,68,0.16)' },
  revokedText: { color: '#F87171' },
  reactionsRow: { backgroundColor: ChatDark.insetBg, borderColor: ChatDark.surfaceAlt },
});

export const MessageBubble = React.memo(MessageBubbleComponent);
