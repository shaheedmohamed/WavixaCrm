import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDarkMode } from '../hooks/useDarkMode';
import { ChatDark } from '../constants/theme';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  Pressable,
  Dimensions,
  ActivityIndicator,
  StatusBar,
  TextInput,
  TouchableOpacity,
  Alert,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useVideoPlayer, VideoView } from 'expo-video';
import { createAudioPlayer, setAudioModeAsync, AudioPlayer } from 'expo-audio';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import ReAnimated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSpring,
  cancelAnimation,
  runOnJS,
  type SharedValue,
} from 'react-native-reanimated';
/* eslint-disable react-hooks/immutability -- reanimated shared-value writes
   (progressSV.value / swipeX.value) are the UI-thread bridge, not render
   mutation; useSwipeDownDismiss suppresses the same rule for this reason. */
import { StatusItem, StatusGroup } from '../types/crm';
import { statusMediaSrc, resolveUrl } from '../services/media';
import { chatService } from '../services/chatService';
import { useSwipeDownDismiss } from '../hooks/useSwipeDownDismiss';
import { StatusViewersSheet } from './StatusViewersSheet';
import { dirIcon, isRTL, t, tf, useDirStyles } from '../services/i18n';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');
const IMAGE_DURATION = 5000;
const QUICK_EMOJIS = ['❤️', '😂', '😮', '😢', '🙏', '👏', '🔥', '🥰'];

// Full-screen story playback for ONE contact — every item plays in order,
// progress bars segment like WhatsApp, taps move forward/back. When the
// ring finishes, onRequestNext() may hand over the next contact's ring.
interface StatusViewerProps {
  visible: boolean;
  group: StatusGroup | null;
  token: string | null;
  onClose: () => void;
  // Fired once per item so the parent can flip it to the "viewed" bucket.
  onItemViewed?: (id: number) => void;
  // Ring finished — return the next contact's group to keep playing
  // (WhatsApp slides into the next ring), or null to close.
  onRequestNext?: (finished: StatusGroup) => StatusGroup | null;
  // Conversation picker for forwarding our own status.
  onForward?: (status: StatusItem) => void;
}

const fmtTime = (iso?: string | null): string => {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay =
      d.getDate() === now.getDate() &&
      d.getMonth() === now.getMonth() &&
      d.getFullYear() === now.getFullYear();
    let h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, '0');
    const ap = h >= 12 ? t('م') : t('ص');
    h = h % 12 || 12;
    const stamp = `${h}:${m} ${ap}`;
    if (sameDay) return tf('اليوم {}', stamp);
    const yesterday = new Date(now.getTime() - 86400000);
    if (
      d.getDate() === yesterday.getDate() &&
      d.getMonth() === yesterday.getMonth() &&
      d.getFullYear() === yesterday.getFullYear()
    ) {
      return tf('أمس {}', stamp);
    }
    return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()} ${stamp}`;
  } catch {
    return '';
  }
};

const initials = (name?: string | null): string => {
  const n = (name || '').trim();
  if (!n) return '?';
  return n.replace(/^\+/, '').slice(0, 2);
};

// One segmented bar — the fill is a shared value so the 5s timer and media
// playback never re-render the screen. Only `filled`/`active` change with
// the index (once per transition, not per frame).
const ProgressBar: React.FC<{
  filled: number; // 1 | 0 — drawn when not the active bar
  active: boolean;
  sv: SharedValue<number>;
  dark: boolean;
}> = ({ filled, active, sv, dark }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const fill = useAnimatedStyle(() => ({
    width: active ? `${Math.min(sv.value, 1) * 100}%` : `${filled * 100}%`,
  }));
  return (
    <View style={styles.barTrack}>
      <ReAnimated.View style={[styles.barFill, dark && dl.barFill, fill]} />
    </View>
  );
};

const StatusVideo: React.FC<{
  uri: string;
  paused: boolean;
  onEnd: () => void;
  onProgress: (p: number) => void;
}> = ({ uri, paused, onEnd, onProgress }) => {
  const styles = useDirStyles(baseStyles);
  const ended = useRef(false);
  const player = useVideoPlayer(uri, (p) => {
    p.loop = false;
    p.play();
  });
  useEffect(() => {
    const sub = player.addListener('playToEnd', () => {
      if (!ended.current) {
        ended.current = true;
        onEnd();
      }
    });
    return () => sub.remove();
  }, [player, onEnd]);

  useEffect(() => {
    try {
      if (paused) player.pause();
      else player.play();
    } catch {}
  }, [paused, player]);

  // Progress bar follows real playback (was hard 100% before).
  useEffect(() => {
    const timer = setInterval(() => {
      try {
        const d = player.duration;
        if (d > 0) onProgress(Math.min(player.currentTime / d, 1));
      } catch {}
    }, 250);
    return () => clearInterval(timer);
  }, [player, onProgress]);

  return (
    <VideoView
      player={player}
      style={styles.media}
      contentFit="contain"
      nativeControls={false}
      // textureView stays inside the RN view tree — surfaceView would punch
      // through on Android and bury the progress bars, header and tap zones.
      surfaceType="textureView"
    />
  );
};

// Voice status — plays the ogg with a mic/waveform visual, progress bar
// driven by real playback like the video path.
const StatusVoice: React.FC<{
  uri: string;
  paused: boolean;
  onEnd: () => void;
  onProgress: (p: number) => void;
}> = ({ uri, paused, onEnd, onProgress }) => {
  const styles = useDirStyles(baseStyles);
  const playerRef = useRef<AudioPlayer | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let player: AudioPlayer | null = null;
    try {
      player = createAudioPlayer(uri);
      playerRef.current = player;
      void setAudioModeAsync({ playsInSilentMode: true });
      player.play();
    } catch {}
    const timer = setInterval(() => {
      const p = playerRef.current;
      if (!p) return;
      if (!cancelled) setReady(true);
      try {
        if (p.duration > 0) {
          const pr = Math.min(p.currentTime / p.duration, 1);
          onProgress(pr);
          if (pr >= 1 || (!p.playing && p.currentTime >= p.duration - 0.05)) onEnd();
        }
      } catch {}
    }, 250);
    return () => {
      cancelled = true;
      clearInterval(timer);
      try {
        player?.pause();
        player?.remove();
      } catch {}
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri]);

  useEffect(() => {
    const p = playerRef.current;
    if (!p || !ready) return;
    try {
      if (paused) p.pause();
      else p.play();
    } catch {}
  }, [paused, ready]);

  return (
    <View style={styles.center}>
      <View style={styles.voiceCircle}>
        <MaterialCommunityIcons name="microphone" size={54} color="#FFFFFF" />
      </View>
      {!ready && <ActivityIndicator color="#FFFFFF" style={{ marginTop: 20 }} />}
      <View style={styles.voiceBars}>
        {Array.from({ length: 26 }).map((_, i) => (
          <View
            key={i}
            style={[
              styles.voiceBar,
              { height: 6 + ((i * 37) % 18), opacity: ready ? 1 : 0.4 },
            ]}
          />
        ))}
      </View>
    </View>
  );
};

export const StatusViewer: React.FC<StatusViewerProps> = ({
  visible,
  group,
  token,
  onClose,
  onItemViewed,
  onRequestNext,
  onForward,
}) => {
  // The active ring — swaps when a finished ring hands over to the next
  // contact (WhatsApp's continuous playback).
  // tapPrev/tapNext are physical zones (right = next in every language —
  // the comment above them says WhatsApp never mirrors that), so the
  // left/right anchors must not be swapped by the LTR mirror.
  const styles = useDirStyles(baseStyles, { skip: ['tapPrev', 'tapNext'] });
  const [activeGroup, setActiveGroup] = useState<StatusGroup | null>(group);
  const items = useMemo(
    () => (activeGroup ? [...activeGroup.items].reverse() : []),
    [activeGroup]
  );
  const [index, setIndex] = useState(0);
  const dark = useDarkMode();
  const [paused, setPaused] = useState(false);
  // Progress runs on the UI thread — a React state per frame re-rendered the
  // whole modal (emoji row + input + bars) 20x/sec and made playback crawl.
  const progressSV = useSharedValue(0);
  const { pan: dismissPan, containerStyle: dismissStyle, reset: resetDismiss } =
    useSwipeDownDismiss(onClose);

  // Reply/react state (someone else's ring).
  const [replyText, setReplyText] = useState('');
  const [sendingReply, setSendingReply] = useState(false);
  const [reactToast, setReactToast] = useState('');

  // Own-ring state — viewers sheet + item actions.
  const [viewersOpen, setViewersOpen] = useState(false);
  const [viewerCount, setViewerCount] = useState<number | null>(null);

  const current: StatusItem | undefined = items[index];
  const isMineRing = items[0]?.is_mine === true;

  const markViewed = useCallback(
    (item?: StatusItem) => {
      if (!item || item.viewed_at || item.is_mine) return;
      item.viewed_at = new Date().toISOString();
      chatService.viewStatus(item.id).catch(() => {});
      onItemViewed?.(item.id);
    },
    [onItemViewed]
  );

  // Rings already played this session — a backward swipe pops back into the
  // previous contact's ring like WhatsApp's continuous viewer.
  const prevStackRef = useRef<StatusGroup[]>([]);

  const swapRing = useCallback(
    (next: StatusGroup, startAt = 0) => {
      progressSV.value = 0;
      setActiveGroup(next);
      setIndex(startAt);
      setReplyText('');
      setViewerCount(null);
    },
    [progressSV]
  );

  const nextRing = useCallback(() => {
    const next = activeGroup ? onRequestNext?.(activeGroup) : null;
    if (next && next.items.length) {
      if (activeGroup) prevStackRef.current.push(activeGroup);
      swapRing(next);
      return;
    }
    onClose();
  }, [activeGroup, onRequestNext, onClose, swapRing]);

  const prevRing = useCallback(() => {
    const prev = prevStackRef.current.pop();
    if (!prev || !prev.items.length) return;
    swapRing(prev);
  }, [swapRing]);

  const goNext = useCallback(() => {
    if (index >= items.length - 1) {
      nextRing();
      return;
    }
    progressSV.value = 0;
    setIndex((i) => i + 1);
  }, [index, items.length, nextRing, progressSV]);

  const goPrev = useCallback(() => {
    progressSV.value = 0;
    setIndex((i) => Math.max(0, i - 1));
  }, [progressSV]);

  // Reset playback when the modal opens — render-phase adjust avoids a
  // reset effect firing a frame late. Start like WhatsApp: the first
  // UNSEEN story; an all-watched ring replays from the NEWEST, not from a
  // months-old item.
  const [wasVisible, setWasVisible] = useState(false);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setActiveGroup(group);
      // Index must come from the INCOMING group's items — `items` still
      // points at the previously-active ring in this render.
      const nextItems = group?.items ?? [];
      const firstUnseen = nextItems.findIndex((i) => !i.viewed_at && !i.deleted_at);
      setIndex(firstUnseen >= 0 ? firstUnseen : Math.max(0, nextItems.length - 1));
      setPaused(false);
      progressSV.value = 0;
      setReplyText('');
      setViewersOpen(false);
      setViewerCount(null);
    }
  }

  // Reopen at rest position — a cancelled swipe-down leaves ty at 0 anyway,
  // but a completed one parks the container off-screen. The back-swipe stack
  // also resets so a stale ring can't pop in over a fresh open.
  useEffect(() => {
    if (visible) {
      prevStackRef.current = [];
      resetDismiss();
    }
  }, [visible, resetDismiss]);

  useEffect(() => {
    markViewed(current);
  }, [current, markViewed]);

  // Fetch viewer count for our own story (eye button label). The stale
  // value can't leak into someone else's ring — the eye only renders for
  // isMineRing, and switching statuses refetches via current?.id.
  useEffect(() => {
    if (!isMineRing || !current?.is_mine) return;
    let live = true;
    chatService
      .getStatusViewers(current.id)
      .then((res) => {
        if (live) setViewerCount(res?.count ?? 0);
      })
      .catch(() => {
        if (live) setViewerCount(0);
      });
    return () => {
      live = false;
    };
  }, [current?.id, isMineRing, current?.is_mine]);

  // Auto-advance for text/image items — videos/voice advance via playback.
  // The fill animates on the UI thread: pause freezes the shared value,
  // resume finishes the remaining time, ring/item changes reset it to 0.
  const isMediaTimed = current?.type === 'video' || current?.type === 'voice' || current?.type === 'audio';
  const goNextRef = useRef(goNext);
  useEffect(() => {
    goNextRef.current = goNext;
  });
  useEffect(() => {
    if (!visible || !current || isMediaTimed) return;
    if (paused) {
      cancelAnimation(progressSV);
      return;
    }
    const remaining = Math.max(80, (1 - progressSV.value) * IMAGE_DURATION);
    progressSV.value = withTiming(1, { duration: remaining }, (done) => {
      'worklet';
      if (done) runOnJS(goNextRef.current)();
    });
    return () => cancelAnimation(progressSV);
  }, [visible, current, paused, isMediaTimed, progressSV]);

  // Media progress lands on the shared value — zero React re-renders while
  // video/voice plays (the old setState-per-250ms was the "تقيلة" churn).
  const onMediaProgress = useCallback(
    (p: number) => {
      progressSV.value = p;
    },
    [progressSV]
  );

  const sendReply = useCallback(() => {
    const text = replyText.trim();
    if (!text || !current || sendingReply) return;
    setSendingReply(true);
    chatService
      .replyStatus(current.id, text)
      .then((res) => {
        if (res?.success) {
          setReplyText('');
          setReactToast(t('تم إرسال الرد'));
          setTimeout(() => setReactToast(''), 1800);
        } else {
          Alert.alert(t('خطأ'), res?.message || t('فشل إرسال الرد'));
        }
      })
      .catch(() => Alert.alert(t('خطأ'), t('فشل إرسال الرد')))
      .finally(() => setSendingReply(false));
  }, [replyText, current, sendingReply]);

  // Locally-marked deletions (before the status.deleted event round-trips).
  const [deletedIds, setDeletedIds] = useState<Record<number, boolean>>({});

  // Our sent reactions, keyed by status id — seeds from the API's
  // my_reaction and toggles locally before the backend round-trip lands.
  const [reactions, setReactions] = useState<Record<number, string>>({});
  const currentReaction = current
    ? (reactions[current.id] ?? current.my_reaction ?? '')
    : '';

  const sendReaction = useCallback(
    (emoji: string) => {
      if (!current) return;
      // Toggle: tapping the active reaction removes it.
      const next = currentReaction === emoji ? '' : emoji;
      setReactions((r) => ({ ...r, [current.id]: next }));
      chatService.reactStatus(current.id, next).catch(() => {});
      setReactToast(next ? tf('أرسلت {}', next) : t('تمت إزالة التفاعل'));
      setTimeout(() => setReactToast(''), 1200);
    },
    [current, currentReaction]
  );

  // Horizontal ring navigation — swipe LEFT = next contact (content exits
  // left, same direction as the right tap zone), swipe RIGHT = previous
  // ring from the stack. Drag previews at 0.35 friction, springs back.
  const swipeX = useSharedValue(0);
  const nextRingRef = useRef(nextRing);
  const prevRingRef = useRef(prevRing);
  useEffect(() => {
    nextRingRef.current = nextRing;
    prevRingRef.current = prevRing;
  });
  // Stable worklet targets — the worklet closes over these useCallbacks; the
  // ref read happens at gesture time, never during render.
  const navNext = useCallback(() => nextRingRef.current(), []);
  const navPrev = useCallback(() => prevRingRef.current(), []);

  /* eslint-disable react-hooks/refs -- the gesture worklet captures shared
     values + stable callbacks; they resolve at gesture time on the UI
     thread, not during render. */
  const navPan = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        // Needs a committed horizontal move — sloppy taps (under ~28px of
        // wobble) still reach the Pressables underneath.
        .activeOffsetX([-28, 28])
        .failOffsetY([-14, 14])
        .onUpdate((e) => {
          'worklet';
          swipeX.value = e.translationX * 0.35;
        })
        .onEnd((e) => {
          'worklet';
          const dx = e.translationX;
          if (dx < -60) {
            runOnJS(navNext)();
            swipeX.value = SCREEN_W * 0.4;
            swipeX.value = withSpring(0, { damping: 22, stiffness: 220 });
          } else if (dx > 60) {
            runOnJS(navPrev)();
            swipeX.value = -SCREEN_W * 0.4;
            swipeX.value = withSpring(0, { damping: 22, stiffness: 220 });
          } else {
            swipeX.value = withSpring(0, { damping: 22, stiffness: 260 });
          }
        }),
    [swipeX, navNext, navPrev]
  );
  /* eslint-enable react-hooks/refs */

  const combinedGesture = useMemo(
    () => Gesture.Simultaneous(dismissPan, navPan),
    [dismissPan, navPan]
  );
  const navStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: swipeX.value }],
  }));

  const confirmDeleteOwn = useCallback(() => {
    if (!current?.is_mine) return;
    Alert.alert(t('حذف الحالة'), t('سيتم حذف هذه الحالة لدى الجميع'), [
      { text: t('إلغاء'), style: 'cancel' },
      {
        text: t('حذف'),
        style: 'destructive',
        onPress: () => {
          chatService.deleteStatus(current.id).catch(() => {});
          setDeletedIds((d) => ({ ...d, [current.id]: true }));
          goNext();
        },
      },
      { text: t('إعادة توجيه'), onPress: () => onForward?.(current) },
    ]);
  }, [current, goNext, onForward]);

  if (!activeGroup || items.length === 0) return null;

  const uri = statusMediaSrc(current, token);
  const isDeleted = !!current?.deleted_at || !!(current && deletedIds[current.id]);
  const isText = current?.type === 'text' || (!uri && !!current?.body);
  const isVideo = current?.type === 'video';
  const isVoice = current?.type === 'voice' || current?.type === 'audio';
  const avatarUri = resolveUrl(activeGroup.poster_avatar);
  const name = activeGroup.poster_name || `+${activeGroup.poster_phone}`;

  return (
    <Modal
      visible={visible}
      animationType="fade"
      transparent={false}
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Android modals sit in a separate view hierarchy — gestures inside
          need their own root view. */}
      <GestureHandlerRootView style={styles.gestureRoot}>
      <GestureDetector gesture={combinedGesture}>
      <ReAnimated.View style={[styles.root, isText && styles.rootText, dismissStyle]}>
        <StatusBar barStyle="light-content" />
        <ReAnimated.View style={[styles.navContainer, navStyle]}>

        {/* Content layer — deleted statuses keep rendering (anti-delete):
            the "محذوفة" badge sits under the header instead of a tombstone. */}
        {isVideo && uri ? (
          <StatusVideo
            key={`v-${current.id}`}
            uri={uri}
            paused={paused}
            onEnd={goNext}
            onProgress={onMediaProgress}
          />
        ) : isVoice && uri ? (
          <StatusVoice
            key={`a-${current.id}`}
            uri={uri}
            paused={paused}
            onEnd={goNext}
            onProgress={onMediaProgress}
          />
        ) : uri && !isText ? (
          <Image
            key={`i-${current.id}`}
            source={{ uri }}
            style={styles.media}
            contentFit="contain"
          />
        ) : isText ? (
          <View style={styles.center}>
            <Text style={styles.textBody}>{current?.body || ''}</Text>
          </View>
        ) : (
          <View style={styles.center}>
            <ActivityIndicator color="#FFFFFF" />
          </View>
        )}

        {/* Caption stays visible on deleted statuses too — it's part of
            the kept content, only the badge marks deletion. */}
        {!isText && !!current?.body && (
          <View style={styles.captionWrap}>
            <Text style={styles.captionText}>{current.body}</Text>
          </View>
        )}

        {/* Tap zones — WhatsApp layout, never mirrored: RIGHT = next,
            LEFT = back. Capped below the header and above the reply bar
            so neither eats the overlay touches (the dead-tap bug). */}
        <Pressable
          style={styles.tapPrev}
          onPress={goPrev}
          onLongPress={() => setPaused(true)}
          onPressOut={() => setPaused(false)}
        />
        <Pressable
          style={styles.tapNext}
          onPress={goNext}
          onLongPress={() => setPaused(true)}
          onPressOut={() => setPaused(false)}
        />

        {/* Top overlay: progress + header */}
        <View style={styles.topOverlay}>
          <View style={styles.barsRow}>
            {items.map((it, i) => (
              <ProgressBar
                key={it.id}
                filled={i < index ? 1 : 0}
                active={i === index}
                sv={progressSV}
                dark={dark}
              />
            ))}
          </View>

          <View style={styles.headerRow}>
            <Pressable onPress={onClose} hitSlop={12} style={styles.backBtn}>
              <Ionicons name={dirIcon('chevron-forward', 'chevron-back')} size={26} color="#FFFFFF" />
            </Pressable>
            <View style={styles.avatar}>
              {avatarUri ? (
                <Image source={{ uri: avatarUri }} style={styles.avatarImg} />
              ) : (
                <Text style={styles.avatarText}>{initials(name)}</Text>
              )}
            </View>
            <View style={styles.headerText}>
              <View style={styles.nameLine}>
                <Text style={styles.name} numberOfLines={1}>
                  {name}
                </Text>
                {isDeleted && (
                  <View style={styles.deletedBadge}>
                    <Ionicons name="trash" size={9} color="#FFFFFF" />
                    <Text style={styles.deletedBadgeText}>{t('محذوفة')}</Text>
                  </View>
                )}
              </View>
              <Text style={styles.time}>{fmtTime(current?.posted_at)}</Text>
            </View>
            {isMineRing && (
              <Pressable onPress={confirmDeleteOwn} hitSlop={10} style={styles.moreBtn}>
                <Ionicons name="ellipsis-vertical" size={18} color="#FFFFFF" />
              </Pressable>
            )}
          </View>
        </View>

        {/* Bottom: reply bar + emoji row (others' rings) or eye (own ring) */}
        {isMineRing ? (
          <View style={styles.bottomBar}>
            <TouchableOpacity
              style={styles.eyeBtn}
              onPress={() => setViewersOpen(true)}
              activeOpacity={0.8}
            >
              <Ionicons name="eye" size={20} color="#FFFFFF" />
              <Text style={styles.eyeText}>
                {viewerCount === null ? '…' : `${viewerCount}`}
              </Text>
            </TouchableOpacity>
            <Text style={styles.mineHint}>{t('حالتي')}</Text>
          </View>
        ) : (
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={styles.bottomBar}
          >
            {/* Quick emoji row — WhatsApp's swipe-up reactions */}
            <View style={styles.emojiRow}>
              {QUICK_EMOJIS.map((e) => (
                <TouchableOpacity
                  key={e}
                  onPress={() => sendReaction(e)}
                  style={[styles.emojiBtn, currentReaction === e && styles.emojiBtnActive]}
                >
                  <Text style={styles.emoji}>{e}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <View style={styles.replyRow}>
              <TextInput
                style={styles.replyInput}
                placeholder={t('رد…')}
                placeholderTextColor="rgba(255,255,255,0.6)"
                value={replyText}
                onChangeText={setReplyText}
                onFocus={() => setPaused(true)}
                onBlur={() => setPaused(false)}
                onSubmitEditing={sendReply}
                returnKeyType="send"
                textAlign={isRTL() ? 'right' : 'left'}
              />
              <TouchableOpacity
                style={[styles.heartBtn, currentReaction === '❤️' && styles.heartActive]}
                onPress={() => sendReaction('❤️')}
                hitSlop={6}
              >
                <Ionicons
                  name={currentReaction === '❤️' ? 'heart' : 'heart-outline'}
                  size={22}
                  color="#FFFFFF"
                />
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.replySend, (!replyText.trim() || sendingReply) && { opacity: 0.5 }]}
                onPress={sendReply}
                disabled={!replyText.trim() || sendingReply}
              >
                {sendingReply ? (
                  <ActivityIndicator size="small" color="#075E54" />
                ) : (
                  <Ionicons name="send" size={18} color="#075E54" />
                )}
              </TouchableOpacity>
            </View>
          </KeyboardAvoidingView>
        )}

        {/* Small toast for reply/reaction confirmations */}
        {!!reactToast && (
          <View style={styles.toast}>
            <Text style={styles.toastText}>{reactToast}</Text>
          </View>
        )}

        <StatusViewersSheet
          visible={viewersOpen}
          statusId={current?.is_mine ? current.id : null}
          onClose={() => setViewersOpen(false)}
        />
        </ReAnimated.View>
      </ReAnimated.View>
      </GestureDetector>
      </GestureHandlerRootView>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
  gestureRoot: {
    flex: 1,
  },
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
  rootText: {
    backgroundColor: '#075E54',
  },
  media: {
    width: SCREEN_W,
    height: SCREEN_H,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  textBody: {
    color: '#FFFFFF',
    fontSize: 26,
    textAlign: 'center',
    lineHeight: 40,
    fontWeight: '500',
  },
  voiceCircle: {
    width: 120,
    height: 120,
    borderRadius: 60,
    backgroundColor: '#25D366',
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceBars: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 26,
  },
  voiceBar: {
    width: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.85)',
  },
  captionWrap: {
    position: 'absolute',
    bottom: 120,
    left: 0,
    right: 0,
    paddingHorizontal: 20,
  },
  captionText: {
    color: '#FFFFFF',
    fontSize: 16,
    textAlign: 'center',
    lineHeight: 24,
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowRadius: 4,
  },
  navContainer: {
    flex: 1,
  },
  // Tap zones stop short of the header (~64px) and the reply bar (~120px)
  // so overlay controls always win the touch.
  tapPrev: {
    position: 'absolute',
    top: 64,
    bottom: 120,
    left: 0,
    width: SCREEN_W * 0.3,
  },
  tapNext: {
    position: 'absolute',
    top: 64,
    bottom: 120,
    right: 0,
    width: SCREEN_W * 0.7,
  },
  topOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingTop: 14,
    paddingHorizontal: 10,
    backgroundColor: 'rgba(0,0,0,0.18)',
    paddingBottom: 8,
  },
  barsRow: {
    flexDirection: 'row-reverse',
    gap: 4,
    marginBottom: 10,
  },
  barTrack: {
    flex: 1,
    height: 2.5,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.35)',
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    backgroundColor: '#FFFFFF',
  },
  headerRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
  },
  backBtn: {
    padding: 2,
  },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: ChatDark.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImg: {
    width: 34,
    height: 34,
  },
  avatarText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  headerText: {
    flex: 1,
    alignItems: 'flex-end',
  },
  nameLine: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 6,
  },
  name: {
    color: '#FFFFFF',
    fontSize: 15.5,
    fontWeight: '700',
  },
  deletedBadge: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#e53935',
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  deletedBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
  },
  time: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: 12,
    marginTop: 1,
  },
  moreBtn: {
    padding: 4,
  },
  bottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 12,
    paddingBottom: Platform.OS === 'ios' ? 30 : 16,
    paddingTop: 8,
    gap: 10,
  },
  emojiRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 4,
  },
  emojiBtn: {
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 20,
  },
  emojiBtnActive: {
    backgroundColor: 'rgba(37,211,102,0.35)',
  },
  emoji: {
    fontSize: 24,
  },
  replyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  replyInput: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderColor: 'rgba(255,255,255,0.35)',
    borderWidth: 1,
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 9,
    color: '#FFFFFF',
    fontSize: 14.5,
  },
  heartBtn: {
    padding: 6,
  },
  heartActive: {
    transform: [{ scale: 1.15 }],
  },
  replySend: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#25D366',
    alignItems: 'center',
    justifyContent: 'center',
  },
  eyeBtn: {
    alignSelf: 'center',
    alignItems: 'center',
    gap: 2,
    paddingVertical: 6,
    paddingHorizontal: 18,
  },
  eyeText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  mineHint: {
    color: 'rgba(255,255,255,0.55)',
    fontSize: 11,
    textAlign: 'center',
  },
  toast: {
    position: 'absolute',
    bottom: 150,
    alignSelf: 'center',
    backgroundColor: 'rgba(0,0,0,0.7)',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  toastText: {
    color: '#FFFFFF',
    fontSize: 13,
  },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  barFill: { backgroundColor: ChatDark.surface },
});
