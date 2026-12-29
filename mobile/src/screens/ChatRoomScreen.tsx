import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  Platform,
  ActivityIndicator,
  Alert,
  Animated,
  BackHandler,
  Keyboard,
  TextInput,
  Modal,
  Pressable,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { useNow } from '../hooks/useNow';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import * as Clipboard from 'expo-clipboard';
import * as Notifications from 'expo-notifications';
import * as FileSystemLegacy from 'expo-file-system/legacy';
import * as DocumentPicker from 'expo-document-picker';
import * as MediaLibrary from 'expo-media-library/legacy';
import { MessageBubble } from '../components/MessageBubble';
import { SwipeableMessageRow } from '../components/SwipeableMessageRow';
import { ChatAvatar } from '../components/ChatAvatar';
import { ChatWallpaper } from '../components/ChatWallpaper';
import { type ChatWallpaperMode } from '../services/wallpaperPrefs';
import { useDarkMode } from '../hooks/useDarkMode';
import { LazyEmojiStickerDock } from '../components/EmojiStickerDock';
import { ChatKeyboardSyncContainer } from '../components/ChatKeyboardSyncContainer';
import { HAS_KEYBOARD_SYNC, KeyboardSafeView } from '../components/KeyboardSafeView';
import { ChatInputBar, ChatInputBarHandle } from '../components/ChatInputBar';
import ScheduleTimePicker from '../components/ScheduleTimePicker';
import { AttachmentSheet, AttachmentKind } from '../components/AttachmentSheet';
import { MediaComposerModal, PendingMedia } from '../components/MediaComposerModal';
import { CameraCaptureModal } from '../components/CameraCaptureModal';
import { MediaViewerModal, GalleryMediaItem } from '../components/MediaViewerModal';
import { SelectionOverflowMenu } from '../components/SelectionOverflowMenu';
import { MessageInfoModal } from '../components/MessageInfoModal';
import { ContactInfoModal } from '../components/ContactInfoModal';
import { ForwardModal } from '../components/ForwardModal';
import { QuickReplyModal } from '../components/QuickReplyModal';
import { TransferModal } from '../components/TransferModal';
import { GroupMemberSheet } from '../components/GroupMemberSheet';
import { callService } from '../services/callService';
import { ResolveModal } from '../components/ResolveModal';
import { ConversationNotesModal } from '../components/ConversationNotesModal';
import { PinDurationModal } from '../components/PinDurationModal';
import { ReactionDetailsSheet } from '../components/ReactionDetailsSheet';
import { TypingDots } from '../components/TypingDots';
import { chatService } from '../services/chatService';
import { chatCache } from '../services/chatCache';
import { purgeLocalConversations } from '../services/chatPurge';
import { outboxService, OutboxPayload } from '../services/outboxService';
import { isEmptyTransport400 } from '../services/uploadErrors';
import { compressVideoForUpload } from '../services/videoCompression';
import { chatPrefs } from '../services/chatPrefs';
import { mediaSrc, isPlaceholderText, replyQuoteThumbSrc } from '../services/media';
import { getCachedMediaUri, prefetchMediaFiles } from '../services/mediaCache';
import { Config } from '../constants/config';
import { playChatIncoming } from '../services/notifySound';
import { realtime } from '../services/realtime';
import { appEvents } from '../services/appEvents';
import { useAuth } from '../context/AuthContext';
import {
  Conversation,
  GroupMember,
  MediaEditSpec,
  MentionRef,
  Message,
  MessageReaction,
  PinnedPreview,
  StatusGroup,
  StatusQuoteRef,
  StickerItem,
} from '../types/crm';
import { StatusViewer } from '../components/StatusViewer';
import { StatusComposer, StatusMediaInput } from '../components/StatusComposer';
import { Colors, ChatDark } from '../constants/theme';
import { dirIcon, dirStyles, getLang, isRTL, locale, t, tf, useDirStyles } from '../services/i18n';

interface ChatRoomScreenProps {
  conversation: Conversation;
  onBack: () => void;
  focusMessageId?: number | string | null;
  // Group member tap → jump into that member's 1:1 chat.
  onOpenConversation?: (conv: Conversation) => void;
}

let cachedMediaPerm = false;

export const prewarmMediaPermissions = async () => {
  try {
    const [m, ml] = await Promise.all([
      ImagePicker.getMediaLibraryPermissionsAsync(),
      MediaLibrary.getPermissionsAsync(),
    ]);
    if (m.granted || ml.granted) cachedMediaPerm = true;
  } catch {}
};

const dayKey = (t?: string | null) => {
  if (!t) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

const dayLabel = (raw?: string | null) => {
  if (!raw) return '';
  try {
    const d = new Date(raw);
    const today = new Date();
    const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((startOf(today) - startOf(d)) / 86400000);
    if (diff === 0) return t('اليوم');
    if (diff === 1) return t('أمس');
    return d.toLocaleDateString(locale(), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  } catch {
    return '';
  }
};

const formatLastSeen = (iso?: string | null) => {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const now = new Date();
    const hh = d.getHours();
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ampm = hh >= 12 ? t('م') : t('ص');
    const h12 = hh % 12 || 12;
    const time = `${h12}:${mm} ${ampm}`;
    const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((startOf(now) - startOf(d)) / 86400000);
    if (diff === 0) return tf('آخر ظهور اليوم {}', time);
    if (diff === 1) return tf('آخر ظهور أمس {}', time);
    return tf('آخر ظهور {}/{} {}', d.getDate(), d.getMonth() + 1, time);
  } catch {
    return '';
  }
};

const msgLabel = (m?: PinnedPreview | Message | null): string => {
  if (!m) return '';
  const raw = ((m as Message).media_caption || m.message || '').trim();
  if (raw && !isPlaceholderText(m as any)) return raw;
  const labels: Record<string, string> = {
    image: t('📷 صورة'),
    video: t('🎥 فيديو'),
    audio: t('🎤 تسجيل صوتي'),
    voice: t('🎤 تسجيل صوتي'),
    document: t('📄 مستند'),
    sticker: t('ملصق'),
    location: t('📍 موقع'),
    contact: t('👤 جهة اتصال'),
    call: t('📞 مكالمة'),
  };
  return labels[m.message_type] || m.message || t('رسالة');
};

const REPLY_COLORS = [
  '#00A884',
  '#1F70C1',
  '#D63384',
  '#D97706',
  '#7C3AED',
  '#0D9488',
  '#EA580C',
];

/** WhatsApp colors the reply strip + sender name per sender. */
const replySenderColor = (m: Message): string => {
  if (m.direction === 'outgoing') return '#00A884';
  const seed = m.sender_name || m.from || '';
  const hash = Math.abs(
    seed.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0)
  );
  return REPLY_COLORS[hash % REPLY_COLORS.length];
};

/** Fast field comparison for a server row refresh — avoids allocating full
 *  JSON strings across 60-150 bubbles on every poll cycle. */
const msgSame = (a: Message, b: Message): boolean =>
  a === b ||
  (a.id === b.id &&
    a.message_id === b.message_id &&
    a.status === b.status &&
    a.error_message === b.error_message &&
    a.message === b.message &&
    a.media_url === b.media_url &&
    a.edited_at === b.edited_at &&
    a.revoked_at === b.revoked_at &&
    a.starred_at === b.starred_at &&
    a.internal_note === b.internal_note &&
    a.internal_note_by === b.internal_note_by &&
    (a.reactions?.length || 0) === (b.reactions?.length || 0) &&
    (a.mentions?.length || 0) === (b.mentions?.length || 0) &&
    a.media_meta?.seconds === b.media_meta?.seconds);

const convHeaderSame = (a: Conversation, b: Conversation): boolean =>
  a === b ||
  (a.id === b.id &&
    a.session_id === b.session_id &&
    a.contact_name === b.contact_name &&
    a.contact_avatar === b.contact_avatar &&
    a.contact_phone === b.contact_phone &&
    a.contact_jid === b.contact_jid &&
    a.presence === b.presence &&
    a.last_seen_at === b.last_seen_at &&
    a.is_muted === b.is_muted &&
    a.is_pinned === b.is_pinned &&
    a.resolved_at === b.resolved_at &&
    a.archived_at === b.archived_at &&
    a.snoozed_until === b.snoozed_until &&
    a.assigned_agent_id === b.assigned_agent_id &&
    a.assigned_agent?.name === b.assigned_agent?.name &&
    a.session?.device_name === b.session?.device_name &&
    a.last_message_status === b.last_message_status);

const mergeChronologicalMessages = (
  existing: Message[],
  incomingServer: Message[],
  mode: 'replace_window' | 'append_newer' | 'prepend_older'
): Message[] => {
  const localOptimistic = existing.filter((m) => Boolean(m.client_temp_id));
  const serverIds = new Set(incomingServer.map((m) => m.id));
  const serverWamids = new Set(incomingServer.map((m) => m.message_id).filter(Boolean));
  const serverClientRefs = new Set<string>();
  for (const m of incomingServer) {
    const cr = m.payload?.client_ref;
    if (typeof cr === 'string' && cr) serverClientRefs.add(cr);
    if (typeof m.idempotency_key === 'string' && m.idempotency_key.startsWith('cref_')) {
      serverClientRefs.add(m.idempotency_key.slice(5));
    }
  }

  let base: Message[];
  if (mode === 'replace_window') {
    const olderKept = existing.filter(
      (m) =>
        !m.client_temp_id &&
        incomingServer.length > 0 &&
        new Date(m.timestamp).getTime() < new Date(incomingServer[0].timestamp).getTime() &&
        !serverIds.has(m.id)
    );
    base = [...olderKept, ...incomingServer];
  } else if (mode === 'prepend_older') {
    const existingIds = new Set(existing.filter((m) => !m.client_temp_id).map((m) => m.id));
    const freshOlder = incomingServer.filter((m) => !existingIds.has(m.id));
    base = [...freshOlder, ...existing.filter((m) => !m.client_temp_id)];
  } else {
    const byId = new Map<number, Message>();
    for (const m of existing) {
      // Dedupe on BOTH keys — a row sharing the incoming stanza id but a
      // different local id would otherwise render as a twin.
      if (!m.client_temp_id && !(m.message_id && serverWamids.has(m.message_id))) {
        byId.set(m.id, m);
      }
    }
    for (const m of incomingServer) {
      const prev = byId.get(m.id);
      if (prev && msgSame(prev, m)) {
        // Unchanged row — reuse the previous object so the memoized bubble
        // skips repainting on every poll.
        byId.set(m.id, prev);
      } else if (prev?.local_uri && !prev.edit_spec) {
        byId.set(m.id, { ...m, local_uri: prev.local_uri });
      } else {
        byId.set(m.id, m);
      }
    }
    base = Array.from(byId.values());
  }

  base.sort((a, b) => {
    const ta = new Date(a.timestamp).getTime();
    const tb = new Date(b.timestamp).getTime();
    if (ta !== tb) return ta - tb;
    return (a.id || 0) - (b.id || 0);
  });

  const survivingOptimistic = localOptimistic.filter(
    (opt) =>
      !serverIds.has(opt.id) &&
      !(opt.message_id && serverWamids.has(opt.message_id)) &&
      !(opt.client_temp_id && serverClientRefs.has(opt.client_temp_id))
  );

  return [...base, ...survivingOptimistic];
};

export const ChatRoomScreen: React.FC<ChatRoomScreenProps> = ({
  conversation: initialConv,
  onBack,
  focusMessageId = null,
  onOpenConversation,
}) => {
  const styles = useDirStyles(baseStyles);
  const d = useDirStyles(baseD);
  const { user, token, isAgent } = useAuth();
  const insets = useSafeAreaInsets();

  const hasUnseenClear = chatCache.needsClearPurge(initialConv);
  const cachedThread = useMemo(
    () => (hasUnseenClear ? null : chatCache.getThread(initialConv.id)),
    [initialConv.id, hasUnseenClear]
  );

  const [conversation, setConversation] = useState<Conversation>(initialConv);
  const sessionIdRef = useRef(conversation.session_id);
  const userRef = useRef(user);
  useEffect(() => {
    sessionIdRef.current = conversation.session_id;
  }, [conversation.session_id]);
  useEffect(() => {
    userRef.current = user;
  }, [user]);
  const convMuteId = conversation?.id;
  const convMuted = conversation?.is_muted;
  const convJid = conversation?.contact_jid;
  useEffect(() => {
    if (convMuteId == null) return;
    chatPrefs.setServerMuted([{ id: convMuteId, contact_jid: convJid, is_muted: convMuted }]);
  }, [convMuteId, convMuted, convJid]);
  const [messages, setMessages] = useState<Message[]>(() => {
    if (hasUnseenClear) return [];
    if (cachedThread?.messages && cachedThread.messages.length > 0) {
      return cachedThread.messages;
    }
    if (initialConv.last_message) {
      const synthetic: Message = {
        id: initialConv.pinned_message_id || -1,
        message_id: `last-${initialConv.id}`,
        conversation_id: initialConv.id,
        direction: initialConv.last_message_direction || 'incoming',
        message_type: initialConv.last_message_type || 'text',
        message: initialConv.last_message,
        timestamp: initialConv.last_message_at || new Date().toISOString(),
        status: initialConv.last_message_status || 'read',
      };
      return [synthetic];
    }
    return [];
  });
  const [pinnedMsg, setPinnedMsg] = useState<PinnedPreview | null>(
    () => cachedThread?.pinned || null
  );
  const [hasMoreOlder, setHasMoreOlder] = useState<boolean>(
    () => cachedThread?.hasMore ?? false
  );
  const [loadingOlder, setLoadingOlder] = useState(false);
  // Live "يكتب الآن…" flag — the messages poll carries it on every response.
  const [typing, setTyping] = useState<{ by?: string | null } | null>(null);
  const [initialLoading, setInitialLoading] = useState(
    () => hasUnseenClear || (!cachedThread?.messages?.length && !initialConv.last_message)
  );

  const [replyTarget, setReplyTarget] = useState<Message | null>(null);
  const [editingMsg, setEditingMsg] = useState<Message | null>(null);
  const [highlightedMsgKey, setHighlightedMsgKey] = useState<string | number | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [newBelowCount, setNewBelowCount] = useState(0);
  const [hasNewerTail, setHasNewerTail] = useState(false);
  const [customWallpaperUri, setCustomWallpaperUri] = useState<string | null>(null);
  // «الوضع الداكن» — live from the pref store (sync-seeded from the cache so
  // the first frame is already dark; flips restyle the open chat in place).
  // Bubbles, composer and in-thread chrome all follow together; the header
  // stays branded.
  const darkChat = useDarkMode();
  const wallpaperMode: ChatWallpaperMode = darkChat ? 'waDark' : 'default';
  const [contactInfoVisible, setContactInfoVisible] = useState(false);
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);

  const [attachVisible, setAttachVisible] = useState(false);
  const [clipboardHasImage, setClipboardHasImage] = useState(false);
  const [cameraVisible, setCameraVisible] = useState(false);
  const [cameraPaused, setCameraPaused] = useState(false);
  const [pendingMedia, setPendingMedia] = useState<PendingMedia | null>(null);
  const [mediaQueue, setMediaQueue] = useState<PendingMedia[]>([]);
  const [mediaQueueTotal, setMediaQueueTotal] = useState(0);
  const [viewerState, setViewerState] = useState<{ items: GalleryMediaItem[]; index: number } | null>(null);
  // The ⋮ overflow dropdown in the selection bar — opens without clearing
  // the selection so the agent can peek at more options and bail out.
  const [overflowFor, setOverflowFor] = useState<Message | null>(null);
  const [infoFor, setInfoFor] = useState<Message | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string | number>>(new Set());
  const [forwardTarget, setForwardTarget] = useState<Message | null>(null);
  const [forwardTargets, setForwardTargets] = useState<Message[]>([]);

  // WhatsApp-style multi-select: entered from the actions sheet ("تحديد") —
  // then every tap toggles the message until the bar is cleared.
  const msgKeyOf = (m: Message) => m.client_temp_id || m.id || m.message_id;
  const selectionMode = selectedIds.size > 0;
  const toggleSelect = useCallback((m: Message) => {
    const key = msgKeyOf(m);
    if (key == null) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  // Auto-download voice notes / images to the on-device cache while the user
  // reads — tapping play (or the viewer) then never waits on the network.
  useEffect(() => {
    prefetchMediaFiles(messages, token);
  }, [messages, token]);
  const selectedMessages = useMemo(
    () => messages.filter((m) => selectedIds.has(msgKeyOf(m) as any)),
    [messages, selectedIds]
  );
  // Single-selection "can this message still be edited" — same 15-minute
  // window WhatsApp enforces; mirrors the actions sheet's rule.
  // Only ticks while exactly one message is selected (the edit-window check)
  // — an always-on 15s timer used to re-render the whole room forever.
  const nowEdit = useNow(15_000, selectedIds.size === 1);
  const canEditSelected = useMemo(() => {
    if (selectedIds.size !== 1) return false;
    const m = selectedMessages[0];
    if (!m) return false;
    const isOut = m.direction === 'outgoing' || m.sent_by_user_id != null;
    return (
      isOut &&
      !m.revoked_at &&
      !!m.message &&
      (m.message_type === 'text' || m.message_type === 'other') &&
      nowEdit - new Date(m.sent_at || m.timestamp).getTime() < 15 * 60 * 1000
    );
  }, [selectedIds.size, selectedMessages, nowEdit]);

  // Drag-to-select: while a selection is active, a press-hold then vertical
  // drag across rows extends it — same as WhatsApp's swipe-select. Row
  // bounds are measured in window space; holding a finger in the edge band
  // auto-scrolls and re-measures so the range keeps growing.
  const rowViewRefs = useRef(new Map<string | number, React.ComponentRef<typeof View>>());
  const dragSelectHostRef = useRef<React.ComponentRef<typeof View>>(null);
  const scrollOffsetRef = useRef(0);
  const selectedIdsRef = useRef<Set<string | number>>(selectedIds);
  useEffect(() => {
    selectedIdsRef.current = selectedIds;
  }, [selectedIds]);
  const dragSel = useRef<{
    rows: { key: string | number; top: number; bottom: number }[];
    base: Set<string | number>;
    originIdx: number;
    originKey: string | number | null;
    minIdx: number;
    maxIdx: number;
    lastY: number;
    viewportTop: number;
    viewportBottom: number;
    active: boolean;
  }>({
    rows: [],
    base: new Set(),
    originIdx: -1,
    originKey: null,
    minIdx: -1,
    maxIdx: -1,
    lastY: 0,
    viewportTop: 0,
    viewportBottom: 0,
    active: false,
  });

  const rowIndexForY = useCallback(
    (rows: { key: string | number; top: number; bottom: number }[], y: number) => {
      for (let i = 0; i < rows.length; i++) {
        if (y >= rows[i].top && y <= rows[i].bottom) return i;
      }
      if (!rows.length) return -1;
      let best = 0;
      let bestDist = Infinity;
      for (let i = 0; i < rows.length; i++) {
        const mid = (rows[i].top + rows[i].bottom) / 2;
        const d = Math.abs(mid - y);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      }
      return best;
    },
    []
  );

  const applyDragRange = useCallback(
    (targetIdx: number) => {
      const d = dragSel.current;
      if (!d.active || targetIdx < 0) return;
      const lo = Math.min(d.originIdx, targetIdx);
      const hi = Math.max(d.originIdx, targetIdx);
      if (lo === d.minIdx && hi === d.maxIdx) return;
      d.minIdx = lo;
      d.maxIdx = hi;
      const next = new Set(d.base);
      for (let i = lo; i <= hi; i++) next.add(d.rows[i].key);
      setSelectedIds(next);
    },
    []
  );

  const measureRows = useCallback(async () => {
    const jobs: Promise<{ key: string | number; top: number; bottom: number } | null>[] = [];
    rowViewRefs.current.forEach((view, key) => {
      jobs.push(
        new Promise((res) => {
          try {
            view.measureInWindow((_x, y, _w, h) => {
              res({ key, top: y, bottom: y + h });
            });
          } catch {
            res(null);
          }
        })
      );
    });
    const rows = (await Promise.all(jobs)).filter(
      (r): r is { key: string | number; top: number; bottom: number } => r !== null
    );
    rows.sort((a, b) => a.top - b.top);
    return rows;
  }, []);

  // Edge auto-scroll: while the finger parks in the top/bottom band the list
  // creeps in that direction and the row geometry refreshes ~7x a second so
  // newly-scrolled-in rows join the selection.
  const edgeScrollTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const edgeScrollDir = useRef<0 | 1 | -1>(0);
  const edgeLastMeasure = useRef(0);

  const edgeScrollStep = useCallback(() => {
    const dir = edgeScrollDir.current;
    const d = dragSel.current;
    if (!dir || !d.active) {
      if (edgeScrollTimer.current) {
        clearInterval(edgeScrollTimer.current);
        edgeScrollTimer.current = null;
      }
      return;
    }
    const next = Math.max(0, scrollOffsetRef.current + dir * 14);
    flatListRef.current?.scrollToOffset({ offset: next, animated: false });
    const now = Date.now();
    if (now - edgeLastMeasure.current > 140) {
      edgeLastMeasure.current = now;
      measureRows().then((rows) => {
        const dd = dragSel.current;
        if (!dd.active || !rows.length) return;
        const oi = rows.findIndex((r) => r.key === dd.originKey);
        if (oi < 0) return; // anchor row unmounted — keep stale bounds this cycle
        dd.rows = rows;
        dd.originIdx = oi;
        dd.minIdx = -1;
        dd.maxIdx = -1;
        applyDragRange(rowIndexForY(rows, dd.lastY));
      });
    }
  }, [measureRows, rowIndexForY, applyDragRange]);

  const stopEdgeScroll = useCallback(() => {
    edgeScrollDir.current = 0;
    if (edgeScrollTimer.current) {
      clearInterval(edgeScrollTimer.current);
      edgeScrollTimer.current = null;
    }
  }, []);

  const startEdgeScroll = useCallback(
    (dir: 1 | -1) => {
      if (edgeScrollDir.current === dir) return;
      edgeScrollDir.current = dir;
      edgeLastMeasure.current = 0;
      if (!edgeScrollTimer.current) {
        edgeScrollTimer.current = setInterval(edgeScrollStep, 16);
      }
    },
    [edgeScrollStep]
  );

  useEffect(
    () => () => {
      if (edgeScrollTimer.current) clearInterval(edgeScrollTimer.current);
    },
    []
  );

  const DRAG_EDGE_ZONE = 90;

  const beginDragSelect = useCallback(
    async (absY: number) => {
      const hostBox = await new Promise<{ top: number; bottom: number } | null>((res) => {
        try {
          dragSelectHostRef.current?.measureInWindow((_x, y, _w, h) =>
            res({ top: y, bottom: y + h })
          );
        } catch {
          res(null);
        }
      });
      const rows = await measureRows();
      if (!rows.length) return;
      const idx = rowIndexForY(rows, absY);
      dragSel.current = {
        rows,
        base: new Set(selectedIdsRef.current),
        originIdx: idx,
        originKey: rows[idx]?.key ?? null,
        minIdx: idx,
        maxIdx: idx,
        lastY: absY,
        viewportTop: hostBox?.top ?? -Infinity,
        viewportBottom: hostBox?.bottom ?? Infinity,
        active: true,
      };
      applyDragRange(idx);
    },
    [measureRows, rowIndexForY, applyDragRange]
  );

  const updateDragSelect = useCallback(
    (absY: number) => {
      const d = dragSel.current;
      if (!d.active) return;
      d.lastY = absY;
      if (absY - d.viewportTop < DRAG_EDGE_ZONE) {
        // Finger at the visual top → creep toward older messages (offset grows
        // on the inverted list).
        startEdgeScroll(1);
      } else if (d.viewportBottom - absY < DRAG_EDGE_ZONE) {
        startEdgeScroll(-1);
      } else {
        stopEdgeScroll();
      }
      applyDragRange(rowIndexForY(d.rows, absY));
    },
    [rowIndexForY, applyDragRange, startEdgeScroll, stopEdgeScroll]
  );

  const endDragSelect = useCallback(() => {
    dragSel.current.active = false;
    stopEdgeScroll();
  }, [stopEdgeScroll]);

  /* eslint-disable react-hooks/refs -- the worklets below invoke ref-backed
     callbacks at gesture-event time, never during render. */
  const dragSelectGesture = Gesture.Pan()
    .enabled(selectionMode)
    // Hold briefly, then drag — moving sooner fails the gesture so the list
    // keeps scrolling normally inside selection mode.
    .activateAfterLongPress(320)
    .onBegin((e) => {
      'worklet';
      runOnJS(beginDragSelect)(e.absoluteY);
    })
    .onUpdate((e) => {
      'worklet';
      runOnJS(updateDragSelect)(e.absoluteY);
    })
    .onFinalize(() => {
      'worklet';
      runOnJS(endDragSelect)();
    });
  /* eslint-enable react-hooks/refs */

  const [quickRepliesVisible, setQuickRepliesVisible] = useState(false);
  const [transferVisible, setTransferVisible] = useState(false);
  const [resolveVisible, setResolveVisible] = useState(false);
  const [notesVisible, setNotesVisible] = useState(false);
  // Drives the amber dot on the header notes icon so the next shift knows a
  // handover note exists before opening the modal.
  const [notesCount, setNotesCount] = useState(0);
  const [pinDurationVisible, setPinDurationVisible] = useState(false);
  const [selectedMsgForPin, setSelectedMsgForPin] = useState<Message | null>(null);
  const [reactionSheetKey, setReactionSheetKey] = useState<string | number | null>(null);
  const [isDeadConversation, setIsDeadConversation] = useState(false);
  // In-conversation search (WhatsApp 🔍): query state + server match list +
  // which match is focused (0 = newest). jumpToMessageKey highlights the row.
  const [searchMode, setSearchMode] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatches, setSearchMatches] = useState<(string | number)[]>([]);
  const [searchIdx, setSearchIdx] = useState(0);
  const [searchBusy, setSearchBusy] = useState(false);
  // Internal team note + translation overlays rendered under the bubble.
  const [noteTarget, setNoteTarget] = useState<Message | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [translatingKey, setTranslatingKey] = useState<string | null>(null);
  // Scheduled-message sheet + the header overflow (⋮) menu.
  const [headerMenuVisible, setHeaderMenuVisible] = useState(false);
  const [scheduleVisible, setScheduleVisible] = useState(false);
  const [scheduledList, setScheduledList] = useState<{ id: number; body: string; send_at: string }[]>([]);
  // Drumroll-picked custom time — the wheel always holds a valid future
  // Date, so the confirm button can fire without re-validation.
  const [customScheduleAt, setCustomScheduleAt] = useState<Date | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);

  const flatListRef = useRef<FlatList<Message>>(null);
  const composerRef = useRef<ChatInputBarHandle>(null);
  const onBackRef = useRef(onBack);

  const msgLoadSeq = useRef(0);
  const pollSeq = useRef(0);
  const knownIncomingIds = useRef<Set<string | number>>(new Set());
  // Row keys that landed while the chat was open — drives the slide-in entry
  // animation. Consumed (deleted) on first render so nothing replays.
  const freshAnimKeys = useRef<Set<string>>(new Set());
  const initialLoadDone = useRef(false);
  const scrolledUpRef = useRef(false);
  const messagesRef = useRef<Message[]>(messages);
  const initialUnreadAnchorIdRef = useRef<number | string | null>(null);
  const capturedInitialUnreadRef = useRef(initialConv.unread_count || 0);
  // First-unread open (WhatsApp-style): when there were unread rows on entry,
  // the list stays transparent until it is positioned on the "رسائل غير
  // مقروءة" anchor, then fades in — the user never sees a bottom→top snap.
  const needsUnreadJump = (initialConv.unread_count || 0) > 0 && !focusMessageId;
  const pendingUnreadJumpRef = useRef(needsUnreadJump);
  const unreadJumpDoneRef = useRef(false);
  const unreadJumpAttemptsRef = useRef(0);
  const unreadJumpTargetIdxRef = useRef(-1);
  const [listOpacity] = useState(() => new Animated.Value(needsUnreadJump ? 0 : 1));
  const revealedListRef = useRef(!needsUnreadJump);

  useEffect(() => {
    onBackRef.current = onBack;
  }, [onBack]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const isGroup = Boolean(conversation.contact_jid?.includes('@g.us'));

  // Group members — feeds the composer's @mention suggestion list.
  const [groupMembers, setGroupMembers] = useState<GroupMember[]>([]);
  useEffect(() => {
    if (!isGroup) return;
    let alive = true;
    chatService
      .getGroupMembers(conversation.id)
      .then((res) => {
        if (alive && res?.success && Array.isArray(res.members)) {
          setGroupMembers(res.members);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isGroup, conversation.id]);

  // Double-tap the header → jump to the top of the loaded history. The list
  // is inverted, so the visual top is scrollToEnd.
  const scrollToTop = useCallback(() => {
    flatListRef.current?.scrollToEnd({ animated: true });
  }, []);
  const openContactInfo = useCallback(() => setContactInfoVisible(true), []);
  /* eslint-disable react-hooks/refs -- gesture callbacks run at touch time */
  const headerTapGesture = Gesture.Exclusive(
    Gesture.Tap()
      .numberOfTaps(2)
      .maxDelay(260)
      .onEnd(() => {
        'worklet';
        runOnJS(scrollToTop)();
      }),
    Gesture.Tap()
      .numberOfTaps(1)
      .onEnd(() => {
        'worklet';
        runOnJS(openContactInfo)();
      })
  );
  /* eslint-enable react-hooks/refs */

  const loadWallpaper = useCallback(async () => {
    try {
      const convWp = await AsyncStorage.getItem(`chat_wallpaper_${initialConv.id}`);
      if (convWp) {
        setCustomWallpaperUri(convWp);
      } else {
        const globalWp = await AsyncStorage.getItem('default_chat_wallpaper');
        setCustomWallpaperUri(globalWp || null);
      }
    } catch {}
  }, [initialConv.id]);

  useEffect(() => {
    Promise.resolve().then(() => {
      loadWallpaper();
    });
  }, [loadWallpaper]);

  const syncToCache = useCallback(
    (nextMsgs: Message[], nextPinned?: PinnedPreview | null, nextHasMore?: boolean) => {
      chatCache.setThread(initialConv.id, {
        messages: nextMsgs,
        pinned: nextPinned,
        hasMore: nextHasMore,
      });
    },
    [initialConv.id]
  );

  // Persisted outbox rows come back as queued bubbles — pending sends
  // survive restarts, same as WhatsApp's clock state.
  const injectOutboxBubbles = useCallback(() => {
    const rows = outboxService.forConv(initialConv.id);
    if (!rows.length) return;
    setMessages((prev) => {
      const have = new Set(prev.map((m) => m.client_temp_id).filter(Boolean));
      const add: Message[] = [];
      for (const r of rows) {
        if (have.has(r.client_ref)) continue;
        const p = r.payload as OutboxPayload;
        if (p?.kind === 'media' && p.mediaType && p.file?.uri) {
          // Queued media re-inflates with the STAGED file as local_uri —
          // it lives in the app's documents dir, so the thumbnail/player
          // renders instantly even weeks later.
          add.push({
            id: -r.created_at,
            client_temp_id: r.client_ref,
            message_id: r.client_ref,
            conversation_id: initialConv.id,
            direction: 'outgoing',
            message_type: p.mediaType,
            message: p.caption || `[${p.mediaType}]`,
            media_caption: p.caption || null,
            media_mime_type: p.file.mimeType || null,
            media_size: p.file.size || null,
            media_meta: {
              fileName: p.mediaMeta?.fileName || p.file.name,
              seconds: p.mediaMeta?.seconds,
            },
            local_uri: p.file.uri,
            edit_spec: (p.editSpec as any) ?? null,
            timestamp: new Date(r.created_at).toISOString(),
            status: 'queued',
            reply_to_id: p.replyToId ?? null,
            retry_payload: {
              kind: 'media',
              replyToId: p.replyToId ?? null,
              file: p.file,
              mediaType: p.mediaType,
              caption: p.caption || '',
              editSpec: (p.editSpec as any) ?? null,
            },
          });
          continue;
        }
        if (p?.kind !== 'text') continue;
        add.push({
          id: -r.created_at,
          client_temp_id: r.client_ref,
          message_id: r.client_ref,
          conversation_id: initialConv.id,
          direction: 'outgoing',
          message_type: 'text',
          message: p.text,
          timestamp: new Date(r.created_at).toISOString(),
          status: 'queued',
          reply_to_id: p.replyToId ?? null,
          mentioned_jids: p.mentions ?? null,
          retry_payload: {
            kind: 'text',
            text: p.text,
            replyToId: p.replyToId ?? null,
            mentions: p.mentions ?? undefined,
          },
        });
      }
      // Rows already in memory (restored from the room cache mid-upload)
      // can carry a stale 'pending'/'failed' status — while an outbox row
      // exists, the honest state is the queued clock.
      const refs = new Set(rows.map((r) => r.client_ref));
      const patched = prev.map((m) =>
        m.client_temp_id &&
        refs.has(m.client_temp_id) &&
        (m.status === 'pending' || m.status === 'failed' || m.status === 'ambiguous')
          ? { ...m, status: 'queued' as const, error_message: null }
          : m
      );
      return add.length ? [...patched, ...add] : patched;
    });
  }, [initialConv.id]);

  // Flush events morph the queued bubble in place — the realtime broadcast
  // often wins this race; the morph is idempotent either way.
  useEffect(() => {
    return outboxService.on((ev) => {
      if (ev.convId !== initialConv.id) return;
      if (ev.type === 'queued') {
        injectOutboxBubbles();
        return;
      }
      setMessages((prev) => {
        const hasTemp = prev.some((m) => m.client_temp_id === ev.clientRef);
        if (ev.type === 'sent') {
          const serverMsg = ev.message;
          if (!hasTemp) {
            if (!serverMsg) return prev;
            const exists = prev.some(
              (m) => m.id === serverMsg.id || m.message_id === serverMsg.message_id
            );
            return exists
              ? prev
              : mergeChronologicalMessages(prev, [serverMsg], 'append_newer');
          }
          return prev
            .filter(
              (m) =>
                !serverMsg ||
                m.client_temp_id === ev.clientRef ||
                (m.id !== serverMsg.id && m.message_id !== serverMsg.message_id)
            )
            .map((m) => {
              if (m.client_temp_id !== ev.clientRef) return m;
              if (serverMsg) {
                return {
                  ...serverMsg,
                  client_temp_id: null,
                  status: serverMsg.status || 'sent',
                };
              }
              return { ...m, client_temp_id: null, status: 'sent' as const };
            });
        }
        return prev.map((m) =>
          m.client_temp_id === ev.clientRef
            ? { ...m, status: 'failed' as const, error_message: ev.error || m.error_message }
            : m
        );
      });
    });
  }, [initialConv.id, injectOutboxBubbles]);

  const fetchLatestWindow = useCallback(
    async (mode: 'initial' | 'poll', forceFull = false) => {
      if (isDeadConversation) return;
      const seq = ++msgLoadSeq.current;

      // Incremental poll: most cycles only fetch rows newer than the newest
      // one held (status flips ride the realtime channel separately); if any
      // server row is still pending or every 4th poll, refetch the window so
      // status flips / out-of-order rows reconcile promptly.
      let newestKnown = 0;
      let hasServerPending = false;
      for (const m of messagesRef.current) {
        if (!m.client_temp_id) {
          if (m.id > newestKnown) newestKnown = m.id;
          if (
            m.status === 'pending' ||
            m.status === 'queued' ||
            m.status === 'processing' ||
            m.status === 'retrying' ||
            m.status === 'ambiguous'
          ) {
            hasServerPending = true;
          }
        }
      }
      const deltaPoll =
        !forceFull &&
        !hasServerPending &&
        mode === 'poll' &&
        newestKnown > 0 &&
        ++pollSeq.current % 4 !== 0;

      try {
        const res = await chatService.getMessages(
          initialConv.id,
          focusMessageId && !initialLoadDone.current
            ? { around_id: focusMessageId, limit: 80 }
            : deltaPoll
              ? { after_id: newestKnown }
              : {
                  // The first-unread anchor can only resolve if the opening
                  // window covers it — widen the initial pull when the
                  // conversation carried a large unread backlog.
                  limit:
                    mode === 'initial'
                      ? Math.min(Math.max(60, capturedInitialUnreadRef.current + 10), 150)
                      : 60,
                }
        );
        if (seq !== msgLoadSeq.current || !res?.success || !Array.isArray(res.messages)) {
          return;
        }

        const clearedIds = Array.isArray(res.cleared_conversation_ids)
          ? res.cleared_conversation_ids.map(Number).filter((id) => id > 0)
          : [];
        if (clearedIds.length) await purgeLocalConversations(clearedIds);
        const clearWatermarkChanged = Boolean(
          res.conversation && chatCache.needsClearPurge(res.conversation)
        );
        if (clearWatermarkChanged) {
          await purgeLocalConversations([initialConv.id]);
          knownIncomingIds.current.clear();
          freshAnimKeys.current.clear();
          initialUnreadAnchorIdRef.current = null;
          capturedInitialUnreadRef.current = 0;
          setNewBelowCount(0);
        }
        if (seq !== msgLoadSeq.current) return;

        if (initialLoadDone.current) {
          const freshIncoming = res.messages.filter(
            (m) =>
              m.direction === 'incoming' &&
              !knownIncomingIds.current.has(m.id ?? m.message_id)
          );
          if (freshIncoming.length > 0) {
            if (!chatPrefs.isMuted(initialConv.id, initialConv.contact_jid)) {
              playChatIncoming();
            }
            if (scrolledUpRef.current) {
              setNewBelowCount((c) => c + freshIncoming.length);
            }
          }
        } else if (capturedInitialUnreadRef.current > 0 && !initialUnreadAnchorIdRef.current) {
          let count = 0;
          for (let i = res.messages.length - 1; i >= 0; i--) {
            if (res.messages[i].direction === 'incoming') {
              count++;
              if (count === capturedInitialUnreadRef.current) {
                initialUnreadAnchorIdRef.current = res.messages[i].id || res.messages[i].message_id;
                break;
              }
            }
          }
        }

        for (const m of res.messages) {
          if (m.direction === 'incoming') {
            knownIncomingIds.current.add(m.id ?? m.message_id);
          }
        }
        initialLoadDone.current = true;

        if (mode === 'initial') {
          setHasMoreOlder(Boolean(res.has_more));
          setHasNewerTail(Boolean(focusMessageId && res.has_newer));
        }

        setMessages((prev) => {
          const source = clearWatermarkChanged ? [] : prev;
          const merged = mergeChronologicalMessages(
            source,
            res.messages,
            mode === 'initial' ? 'replace_window' : 'append_newer'
          );

          // Rows that are brand-new while the chat is open get the slide-in
          // entry — the initial window and older pages must not animate.
          if (mode === 'poll' && initialLoadDone.current) {
            const prevKeys = new Set(
              source.map((m) => String(m.client_temp_id || m.id || m.message_id))
            );
            for (const m of merged) {
              const k = String(m.client_temp_id || m.id || m.message_id);
              if (!prevKeys.has(k)) freshAnimKeys.current.add(k);
            }
          }

          if (!clearWatermarkChanged && merged.length === prev.length) {
            let identical = true;
            for (let i = 0; i < merged.length; i++) {
              if (!msgSame(prev[i], merged[i])) {
                identical = false;
                break;
              }
            }
            if (identical) return prev;
          }

          syncToCache(
            merged,
            res.pinned || null,
            mode === 'initial' ? Boolean(res.has_more) : undefined
          );
          return merged;
        });

        setPinnedMsg((prev) => {
          const next = res.pinned || null;
          if (prev === next) return prev;
          if (prev && next && prev.id === next.id && prev.message === next.message) return prev;
          return next;
        });
        setTyping((prev) => {
          const next = res.typing || null;
          if (prev === next) return prev;
          if (prev && next && prev.by === next.by) return prev;
          return next;
        });
        if (res.conversation) {
          const nextConv = res.conversation;
          setConversation((prev) => (convHeaderSame(prev, nextConv) ? prev : nextConv));
          chatCache._persistConversationNow(nextConv);
          // Keep the local sound gate honest: a mute set on another device
          // arrives as is_muted on the conv payload — mirror it into
          // chatPrefs so the incoming ding and push card stay silent.
          chatPrefs.setServerMuted([nextConv]);
        }
      } catch (err: any) {
        const status = err?.response?.status;
        if (status === 404 || status === 409 || status === 423) {
          if (status === 404 && err?.response?.data?.code === 'CHAT_CLEARED') {
            await purgeLocalConversations([initialConv.id]);
          }
          setIsDeadConversation(true);
          Alert.alert(
            t('تنبيه'),
            err?.response?.data?.message || t('هذه المحادثة غير متاحة حالياً'),
            [{ text: t('العودة للمحادثات'), onPress: () => onBackRef.current() }]
          );
        } else if (!initialLoadDone.current) {
          // Offline open — paint whatever the local store holds so the room
          // isn't an empty shell until the network returns.
          const hasReal = messagesRef.current.some(
            (m) => !m.client_temp_id && m.id > 0
          );
          if (!hasReal) {
            const offline = chatCache.getRecentMessages(initialConv.id, 80);
            if (offline.length > 0) {
              setMessages(offline);
              setHasMoreOlder(true);
              syncToCache(offline, undefined, true);
            }
          }
        }
      } finally {
        if (seq === msgLoadSeq.current) {
          setInitialLoading(false);
        }
        if (mode === 'initial') {
          injectOutboxBubbles();
        }
      }
    },
    [initialConv.id, initialConv.contact_jid, isDeadConversation, syncToCache, focusMessageId, injectOutboxBubbles]
  );

  useEffect(() => {
    // This async fetch owns its post-response state updates.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchLatestWindow('initial');
  }, [fetchLatestWindow]);

  // WhatsApp behavior — opening the chat drops its tray notifications.
  // FCM posts carry tag `conv_<id>` + data.conversation_id; match both so
  // a stale OS-posted copy can't linger after the chat is read.
  useEffect(() => {
    (async () => {
      try {
        const presented = await Notifications.getPresentedNotificationsAsync();
        for (const n of presented) {
          const d = n.request.content.data as { conversation_id?: string | number } | undefined;
          if (
            String(d?.conversation_id ?? '') === String(initialConv.id) ||
            n.request.identifier === `conv_${initialConv.id}`
          ) {
            await Notifications.dismissNotificationAsync(n.request.identifier);
          }
        }
      } catch {}
    })();
  }, [initialConv.id]);

  // Socket health drives the poll cadence — while realtime is connected the
  // fast poll is redundant (message.new/status/typing land instantly), so it
  // drops to a 15s reconciliation net. Disconnected → back to the fast poll.
  const rtStatusRef = useRef(realtime.getStatus());
  useEffect(
    () =>
      realtime.onStatus((s) => {
        rtStatusRef.current = s;
      }),
    []
  );

  useEffect(() => {
    if (isDeadConversation) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      fetchLatestWindow('poll');
      timer = setTimeout(tick, rtStatusRef.current === 'connected' ? 15_000 : 4_000);
    };
    timer = setTimeout(tick, rtStatusRef.current === 'connected' ? 15_000 : 4_000);
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [fetchLatestWindow, isDeadConversation]);

  // Foreground return — the socket/timers may have been suspended; pull a
  // full window right away so statuses and missed rows reconcile at once.
  useEffect(
    () =>
      appEvents.onForeground(() => {
        fetchLatestWindow('poll', true);
      }),
    [fetchLatestWindow]
  );

  // Live presence — flip the header badge the moment a stanza arrives
  // instead of waiting on the 4s poll.
  useEffect(() => {
    const off = realtime.on((ev) => {
      if (ev.type !== 'presence') return;
      const d = ev.data || {};
      if (d.conversation_id !== initialConv.id) return;
      setConversation((prev) => ({
        ...prev,
        presence: d.state,
        last_seen_at: d.last_seen_at ?? null,
      }));
      chatCache.patchConversationEverywhere(initialConv.id, {
        presence: d.state,
        last_seen_at: d.last_seen_at ?? null,
      });
    });
    return off;
  }, [initialConv.id]);

  // Live typing — the chatstate webhook broadcasts `typing` on the CRM
  // channel; landing it here shows "يكتب الآن…" instantly instead of
  // waiting for the poll to carry the cache flag.
  useEffect(() => {
    let clearTimer: ReturnType<typeof setTimeout> | null = null;
    const off = realtime.on((ev) => {
      if (ev.type !== 'typing') return;
      const d = ev.data || {};
      if (d.conversation_id !== initialConv.id) return;
      if (clearTimer) {
        clearTimeout(clearTimer);
        clearTimer = null;
      }
      if (d.state === 'composing') {
        setTyping({ by: d.by ?? null });
        // The backend prunes the flag after ~12s of silence; mirror that
        // locally in case the 'paused' stanza never lands.
        clearTimer = setTimeout(() => setTyping(null), 12_000);
      } else {
        setTyping(null);
      }
    });
    return () => {
      off();
      if (clearTimer) clearTimeout(clearTimer);
    };
  }, [initialConv.id]);

  // Instant delivery — the backend broadcasts `message.new`/`message.status`
  // on the CRM channel; landing them here skips the 4s poll entirely. The
  // poll stays as a slow reconciliation net for anything missed.
  useEffect(() => {
    let reconcileTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleReconcile = () => {
      if (reconcileTimer) clearTimeout(reconcileTimer);
      reconcileTimer = setTimeout(() => fetchLatestWindow('poll'), 1400);
    };

    const off = realtime.on((ev) => {
      const d = ev.data || {};
      if (ev.type === 'conversation.cleared') {
        const ids = Array.isArray(d.conversation_ids)
          ? d.conversation_ids.map((id: unknown) => Number(id)).filter((id: number) => id > 0)
          : [];
        if (!ids.includes(initialConv.id)) return;

        msgLoadSeq.current += 1;
        if (reconcileTimer) clearTimeout(reconcileTimer);
        messagesRef.current = [];
        setMessages([]);
        setPinnedMsg(null);
        setReplyTarget(null);
        setIsDeadConversation(true);
        void purgeLocalConversations(ids);
        Alert.alert(t('تنبيه'), t('تم حذف هذه المحادثة من التطبيق'), [
          {
            text: t('العودة للمحادثات'),
            onPress: () => onBackRef.current(),
          },
        ]);
        return;
      }
      if (ev.type === 'message.new') {
        if (d.conversation_id !== initialConv.id) return;
        if (d.conversation && chatCache.needsClearPurge(d.conversation)) {
          msgLoadSeq.current += 1;
          messagesRef.current = [];
          knownIncomingIds.current.clear();
          freshAnimKeys.current.clear();
          initialUnreadAnchorIdRef.current = null;
          capturedInitialUnreadRef.current = 0;
          setMessages([]);
          setPinnedMsg(null);
          setHasMoreOlder(false);
          setHasNewerTail(false);
          setNewBelowCount(0);
          void purgeLocalConversations([initialConv.id]).then(() => {
            if (d.conversation) chatCache._persistConversationNow(d.conversation);
          });
        }
        const m: Message | undefined = d.message;
        if (!m) {
          scheduleReconcile();
          return;
        }
        const exists = messagesRef.current.some(
          (x) =>
            (m.id != null && x.id === m.id) ||
            (m.message_id != null && x.message_id === m.message_id)
        );
        if (exists) {
          // A re-broadcast of a known row covers edits, media URL landings,
          // and pending → sent promotion (e.g. sendMedia pending row caught
          // by a poll before the engine answered). Patch mutable fields.
          setMessages((prev) =>
            prev.map((x) => {
              const hit =
                (m.id != null && x.id === m.id) ||
                (m.message_id != null && x.message_id === m.message_id);
              if (!hit) return x;
              const nextStatus =
                x.status === 'read'
                  ? 'read'
                  : x.status === 'delivered' && m.status === 'sent'
                    ? 'delivered'
                    : m.status ?? x.status;
              return {
                ...x,
                message: m.message ?? x.message,
                message_id: m.message_id ?? x.message_id,
                edited_at: m.edited_at ?? x.edited_at,
                revoked_at: m.revoked_at ?? x.revoked_at,
                media_url: m.media_url ?? x.media_url,
                media_mime_type: m.media_mime_type ?? x.media_mime_type,
                media_size: m.media_size ?? x.media_size,
                media_meta: m.media_meta ?? x.media_meta,
                mentions: m.mentions ?? x.mentions,
                sent_by: m.sent_by ?? x.sent_by,
                status: nextStatus,
              };
            })
          );
          return;
        }
        // Optimistic-send race: the send broadcast can beat the HTTP
        // response — a matching pending temp row gets morphed in place
        // instead of being duplicated beside it. Note voice sends use
        // '[voice]' optimistically vs '[تسجيل صوتي]' on the server.
        if (m.direction === 'outgoing') {
          const mRef =
            m.payload?.client_ref ||
            (typeof m.idempotency_key === 'string' && m.idempotency_key.startsWith('cref_')
              ? m.idempotency_key.slice(5)
              : null);
          const pending =
            messagesRef.current.find(
              (x) =>
                x.client_temp_id &&
                ((mRef && x.client_temp_id === mRef) ||
                  (x.direction === 'outgoing' &&
                    x.message_type === m.message_type &&
                    ((x.message || '') === (m.message || '') ||
                      (isPlaceholderText(x) && isPlaceholderText(m)))))
            );
          if (pending) {
            setMessages((prev) =>
              prev.map((x) =>
                x.client_temp_id === pending.client_temp_id
                  ? {
                      ...m,
                      local_uri: x.edit_spec ? null : x.local_uri || m.local_uri,
                      upload_progress: null,
                    }
                  : x
              )
            );
            if (d.conversation) {
              setConversation((prev) => ({ ...prev, ...d.conversation }));
              chatCache.patchConversationEverywhere(initialConv.id, d.conversation);
            }
            scheduleReconcile();
            return;
          }
        }
        const key = String(m.client_temp_id || m.id || m.message_id);
        freshAnimKeys.current.add(key);
        setMessages((prev) => mergeChronologicalMessages(prev, [m], 'append_newer'));
        if (m.direction === 'incoming') {
          knownIncomingIds.current.add(m.id ?? m.message_id);
          setTyping(null); // a landed message ends the composing state
          if (!chatPrefs.isMuted(initialConv.id, initialConv.contact_jid)) playChatIncoming();
          if (scrolledUpRef.current) setNewBelowCount((c) => c + 1);
        }
        if (d.conversation) {
          setConversation((prev) => ({ ...prev, ...d.conversation }));
          chatCache.patchConversationEverywhere(initialConv.id, d.conversation);
        }
        // The broadcast row is the raw model — a quiet refetch fills in
        // server-shaped fields (quoted preview, reactions) a beat later.
        scheduleReconcile();
        return;
      }
      if (ev.type === 'message.status') {
        const items: {
          message_id?: number;
          external_message_id?: string;
          conversation_id?: number;
          status?: Message['status'];
          error_message?: string | null;
          conversation_last_status?: Conversation['last_message_status'];
        }[] = Array.isArray(d.items)
          ? d.items
          : d.message_id != null || d.external_message_id
            ? [
                {
                  message_id: d.message_id,
                  external_message_id: d.external_message_id,
                  conversation_id: d.conversation_id,
                  status: d.status,
                  error_message: d.error_message,
                  conversation_last_status: d.conversation_last_status,
                },
              ]
            : [];
        const relevant = items.filter((i) => i.conversation_id === initialConv.id);
        if (!relevant.length) return;
        setMessages((prev) =>
          prev.map((msg) => {
            const hit = relevant.find(
              (i) =>
                (i.message_id != null && i.message_id === msg.id) ||
                (i.external_message_id && i.external_message_id === msg.message_id)
            );
            if (!hit || !hit.status) return msg;
            return {
              ...msg,
              status: hit.status,
              error_message:
                hit.error_message !== undefined
                  ? hit.error_message
                  : ['sent', 'delivered', 'read'].includes(hit.status)
                    ? null
                    : msg.error_message,
            };
          })
        );
        const lastStatus = relevant.find((i) => i.conversation_last_status)
          ?.conversation_last_status;
        if (lastStatus) {
          setConversation((prev) => ({ ...prev, last_message_status: lastStatus }));
          chatCache.patchConversationEverywhere(initialConv.id, {
            last_message_status: lastStatus,
          });
        }
        return;
      }
      if (ev.type === 'conversation.note') {
        if (d.conversation_id === initialConv.id) setNotesCount((c) => c + 1);
        return;
      }
      if (ev.type === 'message.edited') {
        if (d.conversation_id !== initialConv.id) return;
        setMessages((prev) =>
          prev.map((x) =>
            (d.message_id != null && x.id === d.message_id) ||
            (d.external_message_id && x.message_id === d.external_message_id)
              ? { ...x, message: d.message ?? x.message, edited_at: d.edited_at ?? x.edited_at }
              : x
          )
        );
        return;
      }
      // Team note pinned on a bubble — another device added/updated it.
      if (ev.type === 'message.note') {
        if (d.conversation_id !== initialConv.id) return;
        setMessages((prev) =>
          prev.map((x) =>
            x.id === d.message_id
              ? { ...x, internal_note: d.internal_note, internal_note_by: d.internal_note_by }
              : x
          )
        );
        return;
      }
      if (ev.type === 'message.media') {
        if (d.conversation_id && d.conversation_id !== initialConv.id) return;
        if (!d.message_id && d.id == null) return;
        setMessages((prev) => {
          let changed = false;
          const next = prev.map((x) => {
            if (
              (d.id != null && x.id === d.id) ||
              (d.message_id && x.message_id === d.message_id)
            ) {
              if (x.media_url === d.media_url) return x;
              changed = true;
              return { ...x, media_url: d.media_url ?? x.media_url };
            }
            return x;
          });
          if (changed) prefetchMediaFiles(next, token);
          return changed ? next : prev;
        });
        return;
      }
      if (ev.type === 'message.revoked' || ev.type === 'message.deleted' || ev.type === 'conversation.update') {
        if (d.conversation_id === initialConv.id) scheduleReconcile();
      }
    });
    return () => {
      off();
      if (reconcileTimer) clearTimeout(reconcileTimer);
    };
  }, [initialConv.id, initialConv.contact_jid, fetchLatestWindow, token]);

  // One lightweight fetch on mount — the notes icon gets a dot when the
  // conversation has handover notes for the next shift.
  useEffect(() => {
    let alive = true;
    chatService
      .getNotes(initialConv.id)
      .then((res) => {
        if (alive && res?.success) setNotesCount(res.notes?.length || 0);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [initialConv.id]);

  const handleLoadOlder = useCallback(async () => {
    if (loadingOlder || !hasMoreOlder || initialLoading) return;
    const oldestReal = messagesRef.current.find((m) => !m.client_temp_id && m.id > 0);
    if (!oldestReal) return;

    setLoadingOlder(true);
    try {
      const res = await chatService.getMessages(initialConv.id, {
        before_id: oldestReal.id,
        limit: 45,
      });
      if (res?.success && Array.isArray(res.messages)) {
        setHasMoreOlder(Boolean(res.has_more));
        if (res.messages.length > 0) {
          setMessages((prev) => {
            const next = mergeChronologicalMessages(prev, res.messages, 'prepend_older');
            syncToCache(next, undefined, Boolean(res.has_more));
            return next;
          });
        }
      }
    } catch (err: any) {
      // Offline scroll-back — the local store serves the same before_id
      // page; an empty result while genuinely offline stops the loader.
      const offline = chatCache.getOlderMessages(initialConv.id, oldestReal.id, 45);
      if (offline.length > 0) {
        setMessages((prev) => {
          const next = mergeChronologicalMessages(prev, offline, 'prepend_older');
          syncToCache(next, undefined, true);
          return next;
        });
        setHasMoreOlder(offline.length >= 45);
      } else if (!err?.response) {
        setHasMoreOlder(false);
      }
    } finally {
      setLoadingOlder(false);
    }
  }, [loadingOlder, hasMoreOlder, initialLoading, initialConv.id, syncToCache]);

  const scrollToLatest = useCallback((animated = true) => {
    setNewBelowCount(0);
    if (hasNewerTail) {
      setHasNewerTail(false);
      fetchLatestWindow('poll').finally(() => {
        flatListRef.current?.scrollToOffset({ offset: 0, animated });
      });
      return;
    }
    flatListRef.current?.scrollToOffset({ offset: 0, animated });
  }, [hasNewerTail, fetchLatestWindow]);

  // ---- Open-at-first-unread positioning -------------------------------
  // The list mounts transparent while pendingUnreadJumpRef is set; once the
  // opening window resolves the anchor we scroll straight to it (unanimated,
  // invisible) and fade the content in. Any failure path still ends in
  // revealList, so the room can never stay blank.
  const revealList = useCallback(() => {
    if (revealedListRef.current) return;
    revealedListRef.current = true;
    pendingUnreadJumpRef.current = false;
    Animated.timing(listOpacity, {
      toValue: 1,
      duration: 150,
      useNativeDriver: true,
    }).start();
  }, [listOpacity]);

  const tryUnreadJump = useCallback(() => {
    if (
      !pendingUnreadJumpRef.current ||
      unreadJumpDoneRef.current ||
      !initialLoadDone.current
    ) {
      return;
    }
    const anchor = initialUnreadAnchorIdRef.current;
    if (anchor == null) {
      // The unread window predates the fetched slice — nothing to land on.
      unreadJumpDoneRef.current = true;
      revealList();
      return;
    }
    const idx = messagesRef.current.findIndex(
      (m) => m.id === anchor || String(m.message_id) === String(anchor)
    );
    if (idx === -1) return; // row not laid out yet — wait for the next trigger
    const invIdx = messagesRef.current.length - 1 - idx;
    unreadJumpDoneRef.current = true;
    // A handful of unread rows already sit inside the first viewport —
    // repositioning them would feel like the list twitched for no reason.
    if (invIdx <= 3) {
      revealList();
      return;
    }
    unreadJumpTargetIdxRef.current = invIdx;
    try {
      flatListRef.current?.scrollToIndex({
        index: invIdx,
        animated: false,
        viewPosition: 0.85,
      });
    } catch {}
    scrolledUpRef.current = true;
    setShowScrollBottom(true);
    // One layout pass so the scroll lands before the fade-in reveals it.
    setTimeout(revealList, 110);
  }, [revealList]);

  // Runs when the message window settles so warm-cache opens jump cleanly to
  // the first unread row without re-arming a timer on unrelated state updates.
  useEffect(() => {
    if (!pendingUnreadJumpRef.current || unreadJumpDoneRef.current) return;
    const t = setTimeout(tryUnreadJump, 60);
    return () => clearTimeout(t);
  }, [messages.length, initialLoading, tryUnreadJump]);

  // Safety net: whatever happens (fetch hang, anchor never resolves), the
  // room must become visible.
  useEffect(() => {
    if (!pendingUnreadJumpRef.current) return;
    const t = setTimeout(revealList, 1500);
    return () => clearTimeout(t);
  }, [revealList]);

  const executeTextSend = useCallback(
    async (tempId: string, text: string, replyId: string | null, mentionJids?: string[]) => {
      // Write the durable outbox row BEFORE the first network attempt, just
      // like media. Otherwise airplane-mode sends stayed volatile for the
      // whole 80s axios wait — leaving/killing the room in that window lost
      // the bubble entirely instead of showing WhatsApp's queued clock.
      outboxService.enqueue(tempId, initialConv.id, {
        kind: 'text',
        text,
        replyToId: replyId,
        mentions: mentionJids ?? null,
        sessionId: sessionIdRef.current,
      });
      outboxService.markInFlight(tempId);
      try {
        const res = await chatService.sendMessage(
          initialConv.id,
          text,
          replyId,
          sessionIdRef.current,
          mentionJids,
          tempId
        );
        if (res && res.success !== false) {
          outboxService.remove(tempId);
          const serverMsg: Message | undefined = res.message;
          setMessages((prev) => {
            // The realtime `message.new` broadcast usually beats this HTTP
            // response and already morphed the temp row into the real one.
            // Filtering below assumes the temp is still there — when it is
            // not, the filter drops the only real copy and the bubble
            // blinks out until the next poll re-adds it.
            if (!prev.some((m) => m.client_temp_id === tempId)) {
              if (!serverMsg) return prev;
              const exists = prev.some(
                (m) =>
                  m.id === serverMsg.id ||
                  m.message_id === serverMsg.message_id
              );
              return exists
                ? prev
                : mergeChronologicalMessages(prev, [serverMsg], 'append_newer');
            }
            const next = prev
              // The realtime broadcast of this same row can beat the HTTP
              // response — drop that early copy so the temp swap below is
              // the only survivor (duplicate ids crash VirtualizedList).
              .filter(
                (m) =>
                  !serverMsg ||
                  m.client_temp_id === tempId ||
                  (m.id !== serverMsg.id && m.message_id !== serverMsg.message_id)
              )
              .map((m) => {
                if (m.client_temp_id !== tempId) return m;
                if (serverMsg) {
                  // Backend decorates mentions on the response; fall back to
                  // the locally resolved refs so chips render either way.
                  return {
                    ...serverMsg,
                    status: serverMsg.status || 'sent',
                    mentions: serverMsg.mentions || m.mentions || null,
                  };
                }
                return { ...m, client_temp_id: null, status: 'sent' as const };
              });
            syncToCache(next);
            return next;
          });
          chatCache.patchConversationEverywhere(initialConv.id, {
            last_message: text,
            last_message_type: 'text',
            last_message_direction: 'outgoing',
            last_message_status: 'sent',
            last_message_at: new Date().toISOString(),
          });
          if (!serverMsg || rtStatusRef.current !== 'connected') {
            fetchLatestWindow('poll');
          }
          outboxService.remove(tempId);
        } else {
          const code = res?.code;
          const serverRow: Message | undefined = res?.message_row;
          if (code === 'DUPLICATE_IN_FLIGHT') {
            outboxService.remove(tempId);
            setMessages((prev) =>
              prev.map((m) =>
                m.client_temp_id === tempId
                  ? { ...(serverRow || m), client_temp_id: tempId, status: 'pending' as const }
                  : m
              )
            );
            fetchLatestWindow('poll');
            return;
          }
          const isAmb = code === 'SEND_AMBIGUOUS';
          outboxService.remove(tempId);
          setMessages((prev) =>
            prev.map((m) =>
              m.client_temp_id === tempId
                ? {
                    ...(serverRow || m),
                    client_temp_id: serverRow ? null : tempId,
                    status: isAmb ? ('ambiguous' as const) : ('failed' as const),
                    error_message: serverRow?.error_message ?? res?.message ?? m.error_message,
                  }
                : m
            )
          );
          if (!isAmb && typeof res?.message === 'string') {
            Alert.alert(t('فشل الإرسال'), res.message);
          }
          if (isAmb) fetchLatestWindow('poll');
          if (!isAmb) outboxService.remove(tempId);
        }
      } catch (err: any) {
        const httpStatus = err?.response?.status;
        const data = err?.response?.data;
        const code = data?.code;
        const serverRow: Message | undefined = data?.message_row;
        const isTimeout =
          httpStatus === 504 ||
          code === 'SEND_AMBIGUOUS' ||
          err?.code === 'ECONNABORTED' ||
          /timeout/i.test(String(err?.message || ''));

        // No server verdict at all (network error, client-side timeout, or
        // a bare 504 gateway cutoff) = we don't know whether the request
        // ever landed. SAME outcome matrix as media: the durable row was
        // persisted before the first attempt, so keep it queued — the
        // flush replay carries the same client_ref and cref_* dedupe makes
        // the replay adopt the server row instead of duplicating. Before
        // this, an ECONNABORTED on a hanging mobile connection DELETED the
        // only copy and the message died as "ambiguous" even though nothing
        // was ever sent.
        const serverAmbiguous = code === 'SEND_AMBIGUOUS';
        if ((!err?.response || (httpStatus === 504 && !serverRow)) && !serverAmbiguous) {
          setMessages((prev) =>
            prev.map((m) =>
              m.client_temp_id === tempId
                ? { ...m, status: 'queued' as const, error_message: null }
                : m
            )
          );
          if (isTimeout) fetchLatestWindow('poll');
          return;
        }

        outboxService.remove(tempId);
        if (httpStatus === 409 && code === 'DUPLICATE_IN_FLIGHT') {
          setMessages((prev) =>
            prev.map((m) =>
              m.client_temp_id === tempId
                ? { ...(serverRow || m), client_temp_id: tempId, status: 'pending' as const }
                : m
            )
          );
          fetchLatestWindow('poll');
          return;
        }
        setMessages((prev) =>
          prev.map((m) =>
            m.client_temp_id === tempId
              ? {
                  ...(serverRow || m),
                  client_temp_id: serverRow ? null : tempId,
                  status: isTimeout ? ('ambiguous' as const) : ('failed' as const),
                  error_message:
                    serverRow?.error_message ??
                    data?.message ??
                    (isTimeout ? t('انتهت مهلة الاتصال — جاري التحقق من الإرسال') : m.error_message),
                }
              : m
          )
        );
        if (isTimeout) {
          fetchLatestWindow('poll');
        }
      } finally {
        outboxService.unmarkInFlight(tempId);
      }
    },
    [initialConv.id, fetchLatestWindow, syncToCache]
  );

  const handleSendText = useCallback(
    (text: string, mentionJids?: string[], mentionRefs?: MentionRef[]) => {
      // Edit mode — the composer bar routes to the edit endpoint instead of
      // emitting a new message; the row updates in place with "معدّلة".
      if (editingMsg) {
        const target = editingMsg;
        setEditingMsg(null);
        const key = target.id || target.message_id;
        const prevMessage = target.message;
        const prevEditedAt = target.edited_at;
        setMessages((prev) =>
          prev.map((m) =>
            (m.id || m.message_id) === key
              ? { ...m, message: text, edited_at: new Date().toISOString() }
              : m,
          ),
        );
        const failEdit = (e: any) => {
          // Revert the optimistic swap — without this a dead request leaves
          // the bubble showing an edit WhatsApp never saw ("بيعدّل في
          // الأب بس").
          setMessages((prev) =>
            prev.map((m) =>
              (m.id || m.message_id) === key
                ? { ...m, message: prevMessage, edited_at: prevEditedAt }
                : m,
            ),
          );
          fetchLatestWindow('poll');
          Alert.alert(t('فشل التعديل'), e?.response?.data?.message || t('حاول تاني'));
        };
        const sendEdit = () =>
          chatService.editMessage(initialConv.id, target.message_id || target.id, text);
        sendEdit().catch((e) => {
          // No HTTP response = the request never left the device (flaky
          // network / storage hiccup) — one silent retry before failing.
          if (!e?.response) {
            setTimeout(() => sendEdit().catch(failEdit), 1500);
            return;
          }
          failEdit(e);
        });
        return;
      }
      const replyId = replyTarget?.message_id || null;
      const tempId = `temp_txt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const nowIso = new Date().toISOString();
      const curUser = userRef.current;

      const optimisticMsg: Message = {
        id: -Date.now(),
        client_temp_id: tempId,
        message_id: tempId,
        conversation_id: initialConv.id,
        direction: 'outgoing',
        message_type: 'text',
        message: text,
        timestamp: nowIso,
        status: 'pending',
        reply_to_id: replyId,
        mentioned_jids: mentionJids || null,
        mentions: mentionRefs || null,
        sent_by: curUser ? { id: curUser.id, name: curUser.name } : null,
        retry_payload: {
          kind: 'text',
          text,
          replyToId: replyId,
          mentions: mentionJids,
        },
      };

      setReplyTarget(null);
      freshAnimKeys.current.add(tempId);
      setMessages((prev) => [...prev, optimisticMsg]);
      scrollToLatest(true);
      executeTextSend(tempId, text, replyId, mentionJids);
    },
    [editingMsg, replyTarget, initialConv.id, scrollToLatest, executeTextSend, fetchLatestWindow]
  );

  const executeMediaUpload = useCallback(
    async (
      tempId: string,
      file: { uri: string; name?: string; mimeType?: string; size?: number },
      mediaType: 'image' | 'video' | 'audio' | 'voice' | 'document',
      caption: string,
      replyId: string | null,
      editSpec: MediaEditSpec | null,
      renderMeta?: { fileName?: string; seconds?: number }
    ) => {
      // Durable-queue the send BEFORE the first byte uploads: picker cache
      // files vanish within hours and an upload can span minutes of flaky
      // network, so the outbox row (with its OWN staged copy of the file)
      // is what guarantees the send survives kill/crash/offline. The
      // backend dedupes on the cref_* key, making any replay impossible to
      // duplicate — the row is simply removed on the first definitive
      // outcome.
      let uploadFile = file;
      const compressingVideo = mediaType === 'video';
      let videoCompressed = false;
      const outboxPayload: OutboxPayload = {
        kind: 'media',
        mediaType,
        file: uploadFile,
        caption,
        replyToId: replyId,
        editSpec,
        mediaMeta: renderMeta,
        sessionId: sessionIdRef.current,
      };
      // Enqueue BEFORE the staging copy starts. Large videos can take seconds
      // just to copy; without this row a user who leaves/re-enters during that
      // window sees the send vanish even though the upload promise is alive.
      // markInFlight also has to cover the copy itself so the 60s flush can't
      // race a half-written staged file.
      outboxService.markInFlight(tempId);
      outboxService.enqueue(tempId, initialConv.id, outboxPayload);
      try {
        // Durability comes before compression. Copying the raw picker file is
        // seconds; transcoding a long video can be minutes, and Android may
        // kill the process in that window. The outbox row is switched to the
        // durable raw copy first, so a kill can never mean "send cancelled".
        const stagedOriginal = await outboxService.stageMedia(tempId, file);
        if (stagedOriginal) {
          uploadFile = { ...file, uri: stagedOriginal };
          outboxService.updatePayload(tempId, { ...outboxPayload, file: uploadFile });
        }

        // Camera roll/picker clips routinely exceed 100MB because Android
        // records at very high bitrates. Compress the durable copy locally —
        // the same reason WhatsApp can upload on networks where the raw file
        // times out. Failure simply keeps the durable raw upload.
        if (compressingVideo) {
          const compressionInput = uploadFile.uri;
          const compressed = await compressVideoForUpload(compressionInput, {
            hd: editSpec?.hd !== false,
            onProgress: (pct) => {
              setMessages((prev) =>
                prev.map((m) =>
                  m.client_temp_id === tempId
                    ? { ...m, upload_progress: Math.max(1, Math.min(34, Math.round(pct * 0.34))) }
                    : m
                )
              );
            },
          });
          videoCompressed = true;
          if (compressed && compressed !== compressionInput) {
            const [beforeInfo, afterInfo] = await Promise.all([
              FileSystemLegacy.getInfoAsync(compressionInput),
              FileSystemLegacy.getInfoAsync(compressed),
            ]);
            const before = beforeInfo.exists ? (beforeInfo as { size?: number }).size || 0 : 0;
            const after = afterInfo.exists ? (afterInfo as { size?: number }).size || 0 : 0;
            if (after > 0 && (!before || after < before)) {
              const baseName = (file.name || 'video.mp4').replace(/\.[^.]+$/, '');
              const compressedFile = {
                ...uploadFile,
                uri: compressed,
                name: `${baseName}.mp4`,
                mimeType: 'video/mp4',
              };
              const stagedCompressed = await outboxService.stageMedia(tempId, compressedFile, '_c');
              if (stagedCompressed) {
                const rawStagedUri = uploadFile.uri;
                uploadFile = { ...compressedFile, uri: stagedCompressed };
                outboxService.updatePayload(tempId, { ...outboxPayload, file: uploadFile, videoCompressed: true });
                FileSystemLegacy.deleteAsync(compressed, { idempotent: true }).catch(() => undefined);
                if (rawStagedUri !== file.uri && rawStagedUri !== stagedCompressed) {
                  FileSystemLegacy.deleteAsync(rawStagedUri, { idempotent: true }).catch(() => undefined);
                }
              } else {
                FileSystemLegacy.deleteAsync(compressed, { idempotent: true }).catch(() => undefined);
              }
            } else {
              FileSystemLegacy.deleteAsync(compressed, { idempotent: true }).catch(() => undefined);
            }
          }
        }
        if (videoCompressed) {
          outboxService.updatePayload(tempId, { ...outboxPayload, file: uploadFile, videoCompressed: true });
        }
      } catch {
        // preparation/staging is best-effort — the row still points at the
        // original file, which is strictly better than having no durable row.
      }
      try {
        const res = await chatService.sendMedia(
          initialConv.id,
          uploadFile,
          mediaType,
          {
            caption: caption || undefined,
            sessionId: sessionIdRef.current,
            replyToId: replyId,
            editSpec,
            clientRef: tempId,
            onUploadProgress: (pct) => {
              // Videos reserve the first third of the bar for local
              // compression; mixing the two raw percentages would make the
              // bar jump backwards when the HTTP upload starts.
              const shownPct = compressingVideo
                ? Math.min(99, 35 + Math.round((pct / 100) * 64))
                : pct;
              setMessages((prev) =>
                prev.map((m) =>
                  m.client_temp_id === tempId ? { ...m, upload_progress: shownPct } : m
                )
              );
            },
          }
        );

        if (res && res.success !== false) {
          // The server accepted THIS upload — leaving the durable row behind
          // makes the next flush upload the same large file again and then
          // re-inflates a second queued bubble when the room reopens.
          outboxService.remove(tempId);
          const serverMsg: Message | undefined = res.message;
          outboxService.notifySent(tempId, initialConv.id, serverMsg);
          setMessages((prev) => {
            // Same realtime-beats-response race as executeTextSend — the
            // broadcast may have already morphed this temp row; dropping
            // the real row here would blank the bubble until the poll.
            if (!prev.some((m) => m.client_temp_id === tempId)) {
              if (!serverMsg) return prev;
              const exists = prev.some(
                (m) =>
                  m.id === serverMsg.id ||
                  m.message_id === serverMsg.message_id
              );
              return exists
                ? prev
                : mergeChronologicalMessages(prev, [serverMsg], 'append_newer');
            }
            const next = prev
              .filter(
                (m) =>
                  !serverMsg ||
                  m.client_temp_id === tempId ||
                  (m.id !== serverMsg.id && m.message_id !== serverMsg.message_id)
              )
              .map((m) => {
                if (m.client_temp_id !== tempId) return m;
                if (serverMsg) {
                  return {
                    ...serverMsg,
                    local_uri: editSpec ? null : file.uri,
                    upload_progress: null,
                    client_temp_id: null,
                    status: serverMsg.status || 'sent',
                  };
                }
                return {
                  ...m,
                  upload_progress: null,
                  client_temp_id: null,
                  status: 'sent' as const,
                };
              });
            syncToCache(next);
            return next;
          });
          chatCache.patchConversationEverywhere(initialConv.id, {
            last_message:
              caption ||
              (mediaType === 'image'
                ? t('📷 صورة')
                : mediaType === 'video'
                  ? t('🎥 فيديو')
                  : mediaType === 'document'
                    ? t('📄 مستند')
                    : t('🎤 تسجيل صوتي')),
            last_message_type: mediaType,
            last_message_direction: 'outgoing',
            last_message_status: 'sent',
            last_message_at: new Date().toISOString(),
          });
          if (!serverMsg || rtStatusRef.current !== 'connected') {
            fetchLatestWindow('poll');
          }
        } else {
          const code = res?.code;
          const serverRow: Message | undefined = res?.message_row;
          if (code === 'DUPLICATE_IN_FLIGHT') {
            outboxService.remove(tempId);
            setMessages((prev) =>
              prev.map((m) =>
                m.client_temp_id === tempId
                  ? { ...(serverRow || m), client_temp_id: tempId, status: 'pending' as const, upload_progress: null }
                  : m
              )
            );
            fetchLatestWindow('poll');
            return;
          }
          const isAmb = code === 'SEND_AMBIGUOUS';
          setMessages((prev) =>
            prev.map((m) =>
              m.client_temp_id === tempId
                ? {
                    ...(serverRow || m),
                    client_temp_id: serverRow ? null : tempId,
                    status: isAmb ? ('ambiguous' as const) : ('failed' as const),
                    upload_progress: null,
                    error_message: serverRow?.error_message ?? res?.message ?? m.error_message,
                  }
                : m
            )
          );
          if (!isAmb && typeof res?.message === 'string') {
            Alert.alert(t('فشل الإرسال'), res.message);
          }
          if (isAmb) {
            fetchLatestWindow('poll');
          } else {
            // A 200/{success:false} verdict is still definitive — leaving the
            // durable row makes every future flush re-upload the same file.
            outboxService.remove(tempId);
          }
        }
      } catch (err: any) {
        const httpStatus = err?.response?.status;
        const data = err?.response?.data;
        const code = data?.code;
        const serverRow: Message | undefined = data?.message_row;
        const isTimeout =
          httpStatus === 504 ||
          code === 'SEND_AMBIGUOUS' ||
          err?.code === 'ECONNABORTED' ||
          /timeout/i.test(String(err?.message || ''));

        if (httpStatus === 409 && code === 'DUPLICATE_IN_FLIGHT') {
          // The server already owns this send — the queue must not re-upload.
          outboxService.remove(tempId);
          setMessages((prev) =>
            prev.map((m) =>
              m.client_temp_id === tempId
                ? { ...(serverRow || m), client_temp_id: tempId, status: 'pending' as const, upload_progress: null }
                : m
            )
          );
          fetchLatestWindow('poll');
          return;
        }
        // No HTTP response at all = the upload never reached the server.
        // The eager outbox row already holds the staged file — flip the
        // bubble to the queued clock and let the flush send it when the
        // network returns, even if the user leaves the chat or the app.
        // A bare nginx 400 is the same transport class (poisoned keep-alive),
        // not a server verdict, so it must not delete the durable row either.
        if ((!err?.response || isEmptyTransport400(err)) && !isTimeout) {
          setMessages((prev) =>
            prev.map((m) =>
              m.client_temp_id === tempId
                ? { ...m, status: 'queued' as const, upload_progress: null, error_message: null }
                : m
            )
          );
          return;
        }
        setMessages((prev) =>
          prev.map((m) =>
            m.client_temp_id === tempId
              ? {
                  ...(serverRow || m),
                  client_temp_id: serverRow ? null : tempId,
                  status: isTimeout ? ('ambiguous' as const) : ('failed' as const),
                  upload_progress: null,
                  error_message:
                    serverRow?.error_message ??
                    data?.message ??
                    (isTimeout ? t('انتهت مهلة الاتصال — جاري التحقق من الإرسال') : m.error_message),
                }
              : m
          )
        );
        if (isTimeout) {
          // Ambiguous timeout — the server may or may not hold it. Keep the
          // queue row: a flush replay either dedupe-adopts the landed copy
          // or resends what never arrived. Either way it converges.
          fetchLatestWindow('poll');
        } else {
          outboxService.remove(tempId);
        }
      } finally {
        outboxService.unmarkInFlight(tempId);
      }
    },
    [initialConv.id, fetchLatestWindow, syncToCache]
  );

  const enqueueOptimisticMedia = useCallback(
    (
      media: PendingMedia,
      caption: string,
      editSpec: MediaEditSpec | null,
      explicitDurationSec?: number
    ) => {
      const replyId = replyTarget?.message_id || null;
      const tempId = `temp_med_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const effectiveSecs =
        editSpec?.trimEnd && editSpec.trimEnd > (editSpec.trimStart || 0)
          ? Math.round(editSpec.trimEnd - (editSpec.trimStart || 0))
          : explicitDurationSec || media.durationSec;
      const curUser = userRef.current;

      const optimisticMsg: Message = {
        id: -Date.now(),
        client_temp_id: tempId,
        message_id: tempId,
        conversation_id: initialConv.id,
        direction: 'outgoing',
        message_type: media.type,
        message: caption || `[${media.type}]`,
        media_caption: caption || null,
        media_mime_type: media.mimeType || null,
        media_size: media.fileSize || null,
        media_meta: {
          fileName: media.name,
          seconds: effectiveSecs,
        },
        local_uri: media.uri,
        upload_progress: 1,
        edit_spec: editSpec,
        sent_by: curUser ? { id: curUser.id, name: curUser.name } : null,
        timestamp: new Date().toISOString(),
        status: 'pending',
        reply_to_id: replyId,
        retry_payload: {
          kind: 'media',
          replyToId: replyId,
          file: {
            uri: media.uri,
            name: media.name,
            mimeType: media.mimeType,
            size: media.fileSize,
          },
          mediaType: media.type,
          caption,
          editSpec,
        },
      };

      setReplyTarget(null);
      setPendingMedia(null);
      freshAnimKeys.current.add(tempId);
      setMessages((prev) => [...prev, optimisticMsg]);
      scrollToLatest(true);

      executeMediaUpload(
        tempId,
        { uri: media.uri, name: media.name, mimeType: media.mimeType, size: media.fileSize },
        media.type,
        caption,
        replyId,
        editSpec,
        { fileName: media.name, seconds: effectiveSecs }
      );
    },
    [replyTarget, initialConv.id, scrollToLatest, executeMediaUpload]
  );

  const handleRetryMessage = useCallback(
    async (msg: Message) => {
      const tempId = msg.client_temp_id;
      const retry = msg.retry_payload;
      if (tempId && retry) {
        if (retry.kind === 'text' && retry.text) {
          setMessages((prev) =>
            prev.map((m) => (m.client_temp_id === tempId ? { ...m, status: 'pending', error_message: null } : m))
          );
          executeTextSend(tempId, retry.text, retry.replyToId || null, retry.mentions);
        } else if (retry.kind === 'media' && retry.file && retry.mediaType) {
          setMessages((prev) =>
            prev.map((m) =>
              m.client_temp_id === tempId
                ? { ...m, status: 'pending', upload_progress: 1, error_message: null }
                : m
            )
          );
          executeMediaUpload(
            tempId,
            retry.file,
            retry.mediaType,
            retry.caption || '',
            retry.replyToId || null,
            retry.editSpec || null
          );
        }
        return;
      }

      if (msg.id > 0) {
        setMessages((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, status: 'pending', error_message: null } : m))
        );
        try {
          const res = await chatService.retryMessage(msg.id);
          if (res?.success && res.message) {
            setMessages((prev) =>
              prev.map((m) => (m.id === msg.id ? { ...m, ...res.message } : m))
            );
            fetchLatestWindow('poll');
          } else {
            const code = res?.code;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === msg.id
                  ? {
                      ...m,
                      ...(res?.message_row || {}),
                      status:
                        code === 'DUPLICATE_IN_FLIGHT'
                          ? 'pending'
                          : code === 'SEND_AMBIGUOUS'
                            ? 'ambiguous'
                            : 'failed',
                      error_message: res?.message || m.error_message,
                    }
                  : m
              )
            );
          }
        } catch (err: any) {
          const httpStatus = err?.response?.status;
          const data = err?.response?.data;
          const code = data?.code;
          const isTimeout =
            httpStatus === 504 ||
            code === 'SEND_AMBIGUOUS' ||
            err?.code === 'ECONNABORTED' ||
            /timeout/i.test(String(err?.message || ''));
          setMessages((prev) =>
            prev.map((m) =>
              m.id === msg.id
                ? {
                    ...m,
                    ...(data?.message_row || {}),
                    status:
                      httpStatus === 409 && code === 'DUPLICATE_IN_FLIGHT'
                        ? 'pending'
                        : isTimeout
                          ? 'ambiguous'
                          : 'failed',
                    error_message: data?.message || m.error_message,
                  }
                : m
            )
          );
        }
      }
    },
    [executeTextSend, executeMediaUpload, fetchLatestWindow]
  );

  useEffect(() => {
    prewarmMediaPermissions();
  }, []);

  const handleDismissFailed = useCallback((msg: Message) => {
    if (!msg.client_temp_id) return;
    outboxService.remove(msg.client_temp_id);
    setMessages((prev) => prev.filter((m) => m.client_temp_id !== msg.client_temp_id));
  }, []);

  const pickMedia = useCallback(async () => {
    try {
      if (!cachedMediaPerm) {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          Alert.alert(t('الصلاحية مطلوبة'), t('يرجى السماح بالوصول لمعرض الصور والفيديو'));
          return;
        }
        cachedMediaPerm = true;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images', 'videos'],
        allowsEditing: false,
        allowsMultipleSelection: true,
        selectionLimit: 30,
        orderedSelection: true,
        quality: 1,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) return;

      const toPending = (asset: ImagePicker.ImagePickerAsset, idx: number): PendingMedia => {
        const isVideo = asset.type === 'video';
        const filename =
          asset.fileName ||
          asset.uri.split('/').pop() ||
          (isVideo ? `video_${Date.now()}_${idx}.mp4` : `photo_${Date.now()}_${idx}.jpg`);
        const mime = asset.mimeType || (isVideo ? 'video/mp4' : 'image/jpeg');
        const durSec = asset.duration
          ? asset.duration > 1000
            ? asset.duration / 1000
            : asset.duration
          : undefined;
        return {
          uri: asset.uri,
          name: filename,
          mimeType: mime,
          type: isVideo ? 'video' : 'image',
          width: asset.width,
          height: asset.height,
          durationSec: durSec,
          fileSize: asset.fileSize,
        };
      };

      const all = result.assets.map(toPending);
      setPendingMedia(all[0]);
      setMediaQueue(all.slice(1));
      setMediaQueueTotal(all.length);
    } catch (err: any) {
      Alert.alert(t('خطأ'), err.message || t('تعذر اختيار الملف'));
    }
  }, []);

  const pickDocument = useCallback(async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: false,
      });
      if (result.canceled || !result.assets || result.assets.length === 0) return;

      const asset = result.assets[0];
      setPendingMedia({
        uri: asset.uri,
        name: asset.name,
        mimeType: asset.mimeType || 'application/octet-stream',
        type: 'document',
        fileSize: asset.size,
      });
    } catch (err: any) {
      Alert.alert(t('خطأ'), err.message || t('تعذر اختيار المستند'));
    }
  }, []);

  // Clipboard image → media composer. The composer chip passes the image it
  // already read; the attach-sheet "لصق" item calls this bare and we read it.
  const pasteClipboardImage = useCallback(
    async (img?: { data: string; size?: { width: number; height: number } }) => {
      try {
        const clip = img ?? (await Clipboard.getImageAsync({ format: 'png' }));
        if (!clip?.data) {
          Alert.alert(t('مفيش صورة'), t('الحافظة مفيهاش صورة حالياً'));
          return;
        }
        const b64 = clip.data.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
        const name = `paste_${Date.now()}.png`;
        const uri = `${FileSystemLegacy.cacheDirectory}${name}`;
        await FileSystemLegacy.writeAsStringAsync(uri, b64, { encoding: 'base64' });
        setMediaQueue([]);
        setMediaQueueTotal(0);
        setPendingMedia({
          uri,
          name,
          mimeType: 'image/png',
          type: 'image',
          width: clip.size?.width,
          height: clip.size?.height,
        });
      } catch {
        Alert.alert(t('خطأ'), t('تعذر لصق الصورة من الحافظة'));
      }
    },
    []
  );

  const handleAttachSelect = useCallback(
    (kind: AttachmentKind) => {
      setAttachVisible(false);
      if (kind === 'document') {
        pickDocument();
      } else if (kind === 'camera') {
        // Slides up over the fading sheet — chat never flashes between steps.
        setCameraVisible(true);
      } else if (kind === 'paste') {
        void pasteClipboardImage();
      } else {
        pickMedia();
      }
    },
    [pickDocument, pickMedia, pasteClipboardImage]
  );

  const handleSendVoice = useCallback(
    (uri: string, durationSec: number) => {
      enqueueOptimisticMedia(
        {
          uri,
          name: `voice_${Date.now()}.m4a`,
          mimeType: 'audio/m4a',
          type: 'voice',
          durationSec,
        },
        '',
        null,
        durationSec
      );
    },
    [enqueueOptimisticMedia]
  );

  const handleSwipeReply = useCallback((m: Message) => {
    setReplyTarget(m);
    composerRef.current?.focus();
  }, []);

  const handleActionReply = useCallback((m: Message) => {
    setReplyTarget(m);
    setTimeout(() => composerRef.current?.focus(), 80);
  }, []);

  // WhatsApp edit flow — the composer prefills the old text under an
  // "تعديل الرسالة" bar; sending patches the same row instead of sending new.
  const handleActionEdit = useCallback((m: Message) => {
    setEditingMsg(m);
    setReplyTarget(null);
    composerRef.current?.setText(m.message || '');
  }, []);

  // Group member header tap — WhatsApp-style member card first; the
  // "مراسلة" action inside it resolves the number into a 1:1 chat.
  const [memberSheet, setMemberSheet] = useState<{
    phone: string | null;
    name: string | null;
    avatarUri?: string | null;
    color?: string;
  } | null>(null);
  const handlePressSender = useCallback(
    (sender: { phone: string | null; name: string | null; avatarUri?: string | null; color?: string }) =>
      setMemberSheet(sender),
    []
  );

  // Tap on an @mention chip — same member card as the sender header. The
  // backend-resolved mention already carries name + PN digits; a bare LID
  // leaves `phone` null so the message/call actions stay disabled.
  const handlePressMention = useCallback(
    (m: MentionRef) => {
      const digits = (m.jid || '').split('@')[0].replace(/\D/g, '');
      const seed = m.name || m.jid || digits || '?';
      const hash = Math.abs(seed.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0));
      setMemberSheet({
        phone: m.phone || (digits && digits.length < 15 ? digits : null),
        name: m.name || null,
        avatarUri:
          conversation.session_id && m.jid && token
            ? Config.getSenderAvatarUrl(conversation.session_id, m.jid, token)
            : null,
        color: REPLY_COLORS[hash % REPLY_COLORS.length],
      });
    },
    [conversation.session_id, token]
  );


  const openingSenderRef = useRef(false);
  const openSenderChat = useCallback(
    async (phone: string) => {
      if (!onOpenConversation || openingSenderRef.current) return;
      openingSenderRef.current = true;
      try {
        const res = await chatService.startConversation(phone);
        if (res?.success && res.conversation?.id) {
          onOpenConversation(res.conversation);
        } else {
          Alert.alert(t('خطأ'), res?.message || t('تعذر فتح المحادثة'));
        }
      } catch (err: any) {
        Alert.alert(t('خطأ'), err?.response?.data?.message || t('تعذر فتح المحادثة'));
      } finally {
        openingSenderRef.current = false;
      }
    },
    [onOpenConversation]
  );

  // Group "reply privately" — backend resolves PN/LID senders to a 1:1 chat.
  const handleReplyPrivately = useCallback(
    async (m: Message) => {
      if (!onOpenConversation || !m.from) return;
      try {
        const res = await chatService.openMemberConversation(conversation.id, m.from);
        if (res?.success && res.conversation?.id) {
          onOpenConversation(res.conversation);
        }
      } catch (err: any) {
        Alert.alert(t('خطأ'), err.response?.data?.message || t('تعذر فتح محادثة خاصة'));
      }
    },
    [conversation.id, onOpenConversation]
  );

  // Internal team note — optimistic patch, server persists for all devices.
  const handleInternalNote = useCallback((m: Message) => {
    setNoteDraft(m.internal_note || '');
    setNoteTarget(m);
  }, []);

  const saveInternalNote = useCallback(async () => {
    const m = noteTarget;
    if (!m) return;
    const trimmed = noteDraft.trim();
    setNoteTarget(null);
    setMessages((prev) =>
      prev.map((x) => (x.id === m.id ? { ...x, internal_note: trimmed || null } : x))
    );
    try {
      await chatService.setMessageNote(m.id, trimmed);
    } catch (err: any) {
      Alert.alert(t('خطأ'), err.response?.data?.message || t('فشل حفظ الملاحظة'));
      fetchLatestWindow('poll');
    }
  }, [noteTarget, noteDraft, fetchLatestWindow]);

  // Inline translation — cached per row key so it survives re-renders.
  // «حفظ في الملصقات» — pins the bubble's sticker into the tenant library;
  // backend dedupes by content hash so repeat taps are idempotent.
  const handleSaveSticker = useCallback((m: Message) => {
    const id = typeof m.id === 'number' && m.id > 0 ? m.id : null;
    if (!id) {
      Alert.alert(t('خطأ'), t('الملصق غير متاح بعد'));
      return;
    }
    chatService
      .favoriteSticker(id)
      .then((res) => {
        if (res?.success) Alert.alert(t('تم'), t('اتحفظ في ملصقاتك — هتلاقيه في لوحة الملصقات'));
        else Alert.alert(t('خطأ'), res?.message || t('فشل حفظ الملصق'));
      })
      .catch(() => Alert.alert(t('خطأ'), t('فشل حفظ الملصق')));
  }, []);

  const handleTranslate = useCallback(async (m: Message) => {
    const key = String(m.client_temp_id || m.id || m.message_id);
    if (translations[key] || translatingKey) return;
    setTranslatingKey(key);
    try {
      const res = await chatService.translate(m.message || '', getLang());
      const t = res?.translation || res?.translated || res?.text || '';
      if (t) {
        setTranslations((prev) => ({ ...prev, [key]: t }));
      }
    } catch {
      Alert.alert(t('خطأ'), t('تعذرت الترجمة الآن'));
    } finally {
      setTranslatingKey(null);
    }
  }, [translations, translatingKey]);

  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const closeSearch = useCallback(() => {
    setSearchMode(false);
    setSearchQuery('');
    setSearchMatches([]);
    setSearchIdx(0);
  }, []);

  // Android back — the in-tree states (overflow menu, emoji panel, search,
  // selection) have no native onRequestClose, so swallow them here before Back
  // falls through to index.tsx's overlay handler and closes the whole room.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (overflowFor) {
        setOverflowFor(null);
        return true;
      }
      if (emojiOpen) {
        setEmojiOpen(false);
        return true;
      }
      if (searchMode) {
        closeSearch();
        return true;
      }
      if (selectionMode) {
        clearSelection();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [overflowFor, emojiOpen, searchMode, selectionMode, closeSearch, clearSelection]);

  // Scheduled messages.
  const openSchedule = useCallback(async () => {
    setScheduleVisible(true);
    try {
      const res = await chatService.listScheduledMessages(initialConv.id);
      setScheduledList(res?.scheduled || []);
    } catch {}
  }, [initialConv.id]);

  const pickSchedulePreset = useCallback(
    async (sendAt: Date) => {
      const text = composerRef.current?.getText?.()?.trim();
      if (!text) {
        Alert.alert(t('رسالة مجدولة'), t('اكتب الرسالة أولاً ثم اختر وقت الإرسال'));
        return;
      }
      try {
        const res = await chatService.scheduleMessage(
          conversation.id,
          text,
          sendAt.toISOString()
        );
        if (res?.success) {
          composerRef.current?.setText?.('');
          if (res.scheduled?.id) {
            setScheduledList((prev) =>
              [...prev, res.scheduled].sort((a, b) => a.send_at.localeCompare(b.send_at))
            );
          }
          setScheduleVisible(false);
          Alert.alert(t('تم'), tf('سيتم الإرسال {}', sendAt.toLocaleString(locale())));
        }
      } catch (err: any) {
        Alert.alert(t('خطأ'), err.response?.data?.message || t('فشل جدولة الرسالة'));
      }
    },
    [conversation.id]
  );

  const cancelScheduled = useCallback(async (id: number) => {
    setScheduledList((prev) => prev.filter((s) => s.id !== id));
    try {
      await chatService.cancelScheduledMessage(id);
    } catch {}
  }, []);

  const handleActionPin = useCallback((m: Message) => {
    setSelectedMsgForPin(m);
    setPinDurationVisible(true);
  }, []);

  const handleSelectPinDuration = async (durationSecs: number) => {
    setPinDurationVisible(false);
    if (!selectedMsgForPin) return;
    try {
      const res = await chatService.pinMessage(selectedMsgForPin.id, durationSecs);
      if (res && res.success && res.pinned) {
        setPinnedMsg(res.pinned);
      }
    } catch (err: any) {
      Alert.alert(t('خطأ'), err.response?.data?.message || t('فشل تثبيت الرسالة'));
    } finally {
      setSelectedMsgForPin(null);
    }
  };

  const handleActionStar = useCallback(async (m: Message) => {
    const nextStar = m.starred_at ? null : new Date().toISOString();
    setMessages((prev) =>
      prev.map((x) => (x.id === m.id ? { ...x, starred_at: nextStar } : x))
    );
    try {
      await chatService.toggleStar(m.id);
    } catch {
      fetchLatestWindow('poll');
    }
  }, [fetchLatestWindow]);

  const handleActionDelete = useCallback(
    (m: Message) => {
      Alert.alert(t('حذف الرسالة'), t('هل تريد حذف هذه الرسالة؟'), [
        { text: t('إلغاء'), style: 'cancel' },
        {
          text: t('حذف لدي فقط'),
          style: 'destructive',
          onPress: async () => {
            try {
              await chatService.deleteMessage(m.id, conversation.id, false);
              setMessages((prev) => prev.filter((x) => x.id !== m.id));
            } catch (err: any) {
              Alert.alert(t('خطأ'), err.response?.data?.message || t('تعذر حذف الرسالة'));
            }
          },
        },
        ...(m.direction === 'outgoing'
          ? [
              {
                text: t('حذف لدى الجميع'),
                style: 'destructive' as const,
                onPress: async () => {
                  try {
                    await chatService.deleteMessage(m.id, conversation.id, true);
                    fetchLatestWindow('poll');
                  } catch (err: any) {
                    Alert.alert(t('خطأ'), err.response?.data?.message || t('تعذر الحذف لدى الجميع'));
                  }
                },
              },
            ]
          : []),
      ]);
    },
    [conversation.id, fetchLatestWindow]
  );

  const handleBulkDelete = useCallback(() => {
    const sel = selectedMessages;
    if (sel.length === 0) return;
    const allOutgoing = sel.every((m) => m.direction === 'outgoing');
    const doLocal = async () => {
      clearSelection();
      let failed = 0;
      for (const m of sel) {
        try {
          await chatService.deleteMessage(m.id, conversation.id, false);
          setMessages((prev) => prev.filter((x) => x.id !== m.id));
        } catch {
          failed++;
        }
      }
      if (failed) {
        Alert.alert(t('خطأ'), tf('تعذر حذف {} رسالة — تأكد أن الجهاز متصل', failed));
      }
    };
    const buttons: any[] = [
      { text: t('إلغاء'), style: 'cancel' },
      { text: t('حذف لدي فقط'), style: 'destructive', onPress: doLocal },
    ];
    if (allOutgoing) {
      buttons.push({
        text: t('حذف لدى الجميع'),
        style: 'destructive',
        onPress: async () => {
          clearSelection();
          let failed = 0;
          for (const m of sel) {
            try {
              await chatService.deleteMessage(m.id, conversation.id, true);
            } catch {
              failed++;
            }
          }
          fetchLatestWindow('poll');
          if (failed) {
            Alert.alert(t('خطأ'), tf('تعذر الحذف لدى الجميع لـ {} رسالة — تأكد أن الجهاز متصل', failed));
          }
        },
      });
    }
    Alert.alert(t('حذف الرسائل'), tf('حذف {} رسالة؟', sel.length), buttons);
  }, [selectedMessages, conversation.id, clearSelection, fetchLatestWindow]);

  const handleActionReaction = useCallback(
    async (m: Message, emoji: string | null) => {
      const key = msgKeyOf(m);
      const sessionDigits = (conversation.session?.phone_number || '').replace(/\D/g, '');
      // Optimistic: flip our own reaction locally so the badge appears
      // instantly; the poll response reconciles the full reactor list.
      // The backend stores our reactor id as the session phone — match it,
      // plus the 'me' placeholder the double-tap path seeds.
      const isMine = (r: MessageReaction) => {
        const d = (r.from || '').replace(/\D/g, '');
        return r.from === 'me' || (sessionDigits !== '' && d === sessionDigits);
      };
      setMessages((prev) =>
        prev.map((x) => {
          if (msgKeyOf(x) !== key) return x;
          const rest = (x.reactions || []).filter((r) => !isMine(r));
          return {
            ...x,
            reactions: emoji
              ? [...rest, { emoji, from: sessionDigits || 'me', timestamp: Date.now() / 1000 }]
              : rest,
          };
        })
      );
      try {
        await chatService.sendReaction(conversation.id, m.message_id || m.id, emoji);
        fetchLatestWindow('poll');
      } catch {}
    },
    [conversation.id, conversation.session?.phone_number, fetchLatestWindow]
  );

  const handleDoubleTapLike = useCallback(
    (m: Message) => {
      if (m.client_temp_id || isDeadConversation) return;
      const key = m.id || m.message_id;
      setMessages((prev) =>
        prev.map((msg) => {
          if ((msg.id || msg.message_id) !== key) return msg;
          const reactions = Array.isArray(msg.reactions) ? [...msg.reactions] : [];
          if (!reactions.some((r) => r.emoji === '👍')) {
            reactions.push({ emoji: '👍' });
          }
          return { ...msg, reactions };
        })
      );
      chatService
        .sendReaction(conversation.id, m.message_id || m.id, '👍')
        .then(() => fetchLatestWindow('poll'))
        .catch(() => {});
    },
    [conversation.id, fetchLatestWindow, isDeadConversation]
  );

  // Reactions badge tap → WhatsApp-style "who reacted" sheet. Keep the
  // live message so removals reflect instantly and auto-close the sheet.
  const reactionSheetMsg = useMemo(
    () =>
      reactionSheetKey != null
        ? messages.find((m) => (m.id || m.message_id) === reactionSheetKey) || null
        : null,
    [reactionSheetKey, messages]
  );

  const handlePressReactions = useCallback((m: Message) => {
    setReactionSheetKey(m.id || m.message_id);
  }, []);

  const handleRemoveMyReaction = useCallback(
    (m: Message) => {
      if (m.client_temp_id) return;
      const key = m.id || m.message_id;
      const sessionDigits = (conversation.session?.phone_number || '').replace(/\D/g, '');
      if (sessionDigits) {
        const remaining = (m.reactions || []).filter(
          (r) => (r.from || '').replace(/\D/g, '') !== sessionDigits
        );
        if (remaining.length === 0) setReactionSheetKey(null);
        setMessages((prev) =>
          prev.map((msg) => {
            if ((msg.id || msg.message_id) !== key) return msg;
            return { ...msg, reactions: remaining };
          })
        );
      }
      chatService
        .sendReaction(conversation.id, m.message_id || m.id, '')
        .then(() => fetchLatestWindow('poll'))
        .catch(() => fetchLatestWindow('poll'));
    },
    [conversation.id, conversation.session?.phone_number, fetchLatestWindow]
  );

  const handleUnpin = async () => {
    setPinnedMsg(null);
    try {
      await chatService.unpinMessage(conversation.id);
    } catch {}
  };

  const invertedMessages = useMemo(() => messages.slice().reverse(), [messages]);
  const invertedMessagesRef = useRef(invertedMessages);
  useEffect(() => {
    invertedMessagesRef.current = invertedMessages;
  }, [invertedMessages]);
  const rowRefCallbacks = useRef<Map<string | number, (v: React.ComponentRef<typeof View> | null) => void>>(new Map());
  const getRowRef = useCallback((key: string | number | undefined) => {
    if (key == null) return undefined;
    let cb = rowRefCallbacks.current.get(key);
    if (!cb) {
      cb = (v: React.ComponentRef<typeof View> | null) => {
        if (v) rowViewRefs.current.set(key, v);
        else rowViewRefs.current.delete(key);
      };
      rowRefCallbacks.current.set(key, cb);
    }
    return cb;
  }, []);

  const jumpSeq = useRef(0);
  const jumpToMessageKey = useCallback(
    (idOrWamid: string | number) => {
      const flashTarget = (target: Message) => {
        const key = target.client_temp_id || target.id || target.message_id;
        setHighlightedMsgKey(key);
        setTimeout(() => setHighlightedMsgKey(null), 1600);
      };
      const inv = invertedMessagesRef.current;
      const idx = inv.findIndex(
        (m) =>
          m.id === idOrWamid ||
          String(m.message_id) === String(idOrWamid) ||
          String(m.id) === String(idOrWamid)
      );
      if (idx !== -1) {
        try {
          flatListRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.5 });
          flashTarget(inv[idx]);
        } catch {}
        return;
      }

      // Older than the loaded window (pinned banner / quoted-reply taps) —
      // pull the slice centered on the target; the endpoint accepts DB ids
      // and WA stanza ids alike. jumpSeq keeps a second tap from being
      // overwritten by the first one's response.
      const seq = ++jumpSeq.current;
      chatService
        .getMessages(initialConv.id, { around_id: idOrWamid, limit: 80 })
        .then((res) => {
          if (seq !== jumpSeq.current || !res?.success || !Array.isArray(res.messages)) return;
          const rows = res.messages;
          const targetIdx = rows.findIndex(
            (m) =>
              m.id === idOrWamid ||
              String(m.message_id) === String(idOrWamid) ||
              String(m.id) === String(idOrWamid)
          );
          if (targetIdx === -1) return;
          setMessages((prev) => {
            const merged = mergeChronologicalMessages(prev, rows, 'replace_window');
            syncToCache(merged, res.pinned || null, Boolean(res.has_more));
            return merged;
          });
          if (res.pinned) setPinnedMsg(res.pinned);
          setHasMoreOlder(Boolean(res.has_more));
          setHasNewerTail(Boolean(res.has_newer));
          initialLoadDone.current = true;
          scrolledUpRef.current = true;
          setShowScrollBottom(true);
          setTimeout(() => {
            const invIdx = rows.length - 1 - targetIdx;
            try {
              flatListRef.current?.scrollToIndex({
                index: invIdx,
                animated: true,
                viewPosition: 0.5,
              });
            } catch {}
            flashTarget(rows[targetIdx]);
          }, 350);
        })
        .catch(() => {});
    },
    [initialConv.id, syncToCache]
  );

  // Status-reply quote card tap → open the story itself. The payload only
  // carries a snapshot, so fetch the row fresh (viewed/deleted state + lazy
  // media); a reply to an unstored phone-posted status falls back to the
  // حالتي ring (incoming replies are always to OUR status).
  const [statusQuoteGroup, setStatusQuoteGroup] = useState<StatusGroup | null>(null);
  const openStatusQuote = useCallback(async (ref: StatusQuoteRef) => {
    try {
      if (ref.status_id) {
        const res = await chatService.getStatusItems({ status_id: ref.status_id });
        const item = res?.items?.[0];
        if (item) {
          setStatusQuoteGroup({
            poster_phone: item.poster_phone || '',
            poster_name: item.poster_name,
            poster_avatar: item.poster_avatar,
            count: 1,
            items: [item],
          });
          return;
        }
      }
      if (ref.is_mine) {
        const res = await chatService.getStatusItems({ mine: true });
        const items = res?.items ?? [];
        if (items.length) {
          setStatusQuoteGroup({
            poster_phone: '',
            poster_name: t('حالتي'),
            poster_avatar: items[0].poster_avatar,
            count: items.length,
            items,
          });
        }
      }
    } catch {}
  }, []);

  // Reshare a viewed status as ours — same routing as the statuses tab:
  // media opens the editor (caption/trim/crop), text/voice seed the
  // composer. Privacy falls back to the stored session setting.
  const [statusReshareMedia, setStatusReshareMedia] = useState<PendingMedia | null>(null);
  const [statusComposerSeed, setStatusComposerSeed] = useState<{
    mode: 'text' | 'media';
    text?: string;
    bgColor?: string;
    font?: number;
    media?: StatusMediaInput | null;
  } | null>(null);
  const handleStatusReshare = useCallback(
    (seed: {
      mode: 'text' | 'media' | 'voice';
      text?: string;
      bgColor?: string;
      font?: number;
      media?: PendingMedia;
    }) => {
      if (seed.mode === 'text') {
        setStatusComposerSeed({ mode: 'text', text: seed.text, bgColor: seed.bgColor, font: seed.font });
        return;
      }
      if (!seed.media) return;
      if (seed.mode === 'voice') {
        setStatusComposerSeed({
          mode: 'media',
          media: {
            uri: seed.media.uri,
            kind: 'voice',
            mimeType: seed.media.mimeType,
            name: seed.media.name,
          },
        });
        return;
      }
      setStatusReshareMedia(seed.media);
    },
    []
  );
  const sendStatusReshare = useCallback(
    (caption: string, editSpec: MediaEditSpec | null) => {
      const m = statusReshareMedia;
      if (!m) return;
      setStatusReshareMedia(null);
      chatService
        .postStatus({
          type: m.type === 'video' ? 'video' : 'image',
          caption: caption.trim(),
          file: { uri: m.uri, name: m.name, mimeType: m.mimeType },
          editSpec,
        })
        .then((res) => {
          if (!res?.success) Alert.alert(t('خطأ'), res?.message || t('فشل نشر الحالة'));
        })
        .catch((e) =>
          Alert.alert(t('خطأ'), e?.response?.data?.message || e?.message || t('فشل نشر الحالة'))
        );
    },
    [statusReshareMedia]
  );

  // In-conversation search — server scan, jump + highlight per match.
  const runSearch = useCallback(
    async (q: string) => {
      const trimmed = q.trim();
      if (!trimmed) {
        setSearchMatches([]);
        setSearchIdx(0);
        return;
      }
      setSearchBusy(true);
      try {
        const res = await chatService.searchConversation(conversation.id, trimmed);
        const ids = (res?.messages || []).map((r) => r.id);
        setSearchMatches(ids);
        setSearchIdx(0);
        if (ids.length > 0) jumpToMessageKey(ids[0]);
      } catch {
      } finally {
        setSearchBusy(false);
      }
    },
    [conversation.id, jumpToMessageKey]
  );

  const onSearchChange = useCallback(
    (q: string) => {
      setSearchQuery(q);
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = setTimeout(() => runSearch(q), 400);
    },
    [runSearch]
  );

  const goSearchMatch = useCallback(
    (dir: 1 | -1) => {
      const next = searchIdx + dir;
      if (next < 0 || next >= searchMatches.length) return;
      setSearchIdx(next);
      jumpToMessageKey(searchMatches[next]);
    },
    [searchIdx, searchMatches, jumpToMessageKey]
  );

  const jumpToPinned = () => {
    if (!pinnedMsg) return;
    jumpToMessageKey(pinnedMsg.message_id || pinnedMsg.id);
  };

  const focusJumpDone = useRef(false);
  useEffect(() => {
    if (initialLoading || !focusMessageId || focusJumpDone.current) return;
    const target = invertedMessages.find(
      (m) =>
        m.id === focusMessageId ||
        String(m.message_id) === String(focusMessageId) ||
        String(m.id) === String(focusMessageId)
    );
    if (!target) return;
    focusJumpDone.current = true;
    scrolledUpRef.current = true;
    const t = setTimeout(() => {
      if (hasNewerTail) setShowScrollBottom(true);
      jumpToMessageKey(focusMessageId);
    }, 250);
    return () => clearTimeout(t);
  }, [initialLoading, focusMessageId, invertedMessages, hasNewerTail, jumpToMessageKey]);

  const contactTitle =
    conversation.contact_name ||
    (conversation.contact_username ? `@${conversation.contact_username}` : null) ||
    (conversation.contact_phone ? `+${conversation.contact_phone}` : t('عميل'));

  // Voice call via the WhatsApp call bridge — groups dial their @g.us JID,
  // contacts dial their phone number.
  const handleCallContact = useCallback(() => {
    const to = isGroup
      ? conversation.contact_jid || ''
      : conversation.contact_phone ||
        (conversation.contact_jid || '').replace(/\D/g, '');
    if (!to) {
      Alert.alert(t('غير متاح'), t('لا يوجد رقم لإجراء مكالمة'));
      return;
    }
    callService.dial(to, contactTitle);
  }, [isGroup, conversation, contactTitle]);

  const handleViewMedia = useCallback(
    (m: Message) => {
      const cachedUri = getCachedMediaUri(m);
      const mUri = cachedUri || mediaSrc(m, token);
      if (!mUri) return;
      const list: GalleryMediaItem[] = [];
      const curMsgs = messagesRef.current;
      for (let i = 0; i < curMsgs.length; i++) {
        const item = curMsgs[i];
        if (['image', 'video', 'sticker'].includes(item.message_type)) {
          const cUri = getCachedMediaUri(item);
          const u = cUri || mediaSrc(item, token);
          if (u) {
            list.push({
              id: item.id || item.message_id || `idx_${i}`,
              uri: u,
              downloadUri:
                cUri || (item.id > 0 && token ? Config.getMediaUrl(item.id, token, true) : u),
              kind: item.message_type === 'video' ? 'video' : 'image',
              caption: item.media_caption || (!isPlaceholderText(item) ? item.message : null),
              senderName:
                item.direction === 'outgoing' ? t('أنت') : item.sender_name || contactTitle,
              timestamp: item.timestamp,
            });
          }
        }
      }
      const idx = list.findIndex((it) => it.id === m.id || it.uri === mUri);
      setViewerState({
        items: list.length
          ? list
          : [
              {
                id: m.id,
                uri: mUri,
                downloadUri: cachedUri || (m.id > 0 && token ? Config.getMediaUrl(m.id, token, true) : mUri),
                kind: m.message_type === 'video' ? 'video' : 'image',
                caption: m.media_caption || m.message,
                senderName: m.direction === 'outgoing' ? t('أنت') : m.sender_name || contactTitle,
                timestamp: m.timestamp,
              },
            ],
        index: idx >= 0 ? idx : 0,
      });
    },
    [token, contactTitle]
  );

  const messagesByWamid = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) {
      if (m.message_id) map.set(String(m.message_id), m);
    }
    return map;
  }, [messages]);

  // Bubbles only read 4 conversation fields — handing them the whole object
  // meant every realtime patch (presence flip, unread bump, note count) minted
  // a new identity and busted React.memo on EVERY mounted bubble at once.
  // A stable pick keeps shallow-compare intact unless one of those 4 changes.
  const bubbleConversation = useMemo(
    () =>
      conversation
        ? {
            id: conversation.id,
            contact_jid: conversation.contact_jid,
            contact_avatar: conversation.contact_avatar,
            session_id: conversation.session_id,
          }
        : null,
    // Narrowed on purpose — bubbles read only these 4 fields; depending on
    // `conversation` itself would bust memo on every realtime patch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      conversation?.id,
      conversation?.contact_jid,
      conversation?.contact_avatar,
      conversation?.session_id,
    ]
  );

  const renderMessageItem = useCallback(
    ({ item, index }: { item: Message; index: number }) => {
      const olderMsg = index + 1 < invertedMessages.length ? invertedMessages[index + 1] : null;
      const isFirstOfDay =
        index === invertedMessages.length - 1 ||
        dayKey(item.timestamp) !== dayKey(olderMsg?.timestamp);
      const isUnreadAnchor =
        Boolean(initialUnreadAnchorIdRef.current) &&
        (item.id === initialUnreadAnchorIdRef.current ||
          item.message_id === initialUnreadAnchorIdRef.current);

      // WhatsApp run grouping: the avatar + sender name header only shows on
      // the first incoming message after a different sender / outgoing / day.
      const isFirstInRun =
        !isGroup ||
        item.direction !== 'incoming' ||
        !olderMsg ||
        isFirstOfDay ||
        olderMsg.direction !== 'incoming' ||
        (olderMsg.from || '') !== (item.from || '');

      const rowKey = item.client_temp_id || item.id || item.message_id;
      const regRow = getRowRef(rowKey);
      // One-shot: delete() returns true only the first time this key renders.
      const entryAnimation = freshAnimKeys.current.delete(String(rowKey))
        ? item.direction
        : null;
      // WhatsApp run spacing — bubbles in a same-sender streak sit almost
      // flush; a direction/sender switch (or a new day) re-opens the gap.
      const tightAbove =
        !isFirstOfDay &&
        olderMsg !== null &&
        olderMsg.direction === item.direction &&
        (!isGroup || item.direction !== 'incoming' || (olderMsg.from || '') === (item.from || ''));

      return (
        <View ref={regRow} collapsable={false}>
          {isFirstOfDay && (
            <View style={dirStyles(baseStyles).daySeparatorWrap}>
              <View style={[dirStyles(baseStyles).dayPill, darkChat && dirStyles(baseD).dayPill]}>
                <Text style={[dirStyles(baseStyles).dayPillText, darkChat && dirStyles(baseD).dayPillText]}>{dayLabel(item.timestamp)}</Text>
              </View>
            </View>
          )}

          {isUnreadAnchor && (
            <View style={dirStyles(baseStyles).unreadSeparatorWrap}>
              <View style={[dirStyles(baseStyles).unreadSeparatorLine, darkChat && dirStyles(baseD).unreadSeparatorLine]} />
              <View style={[dirStyles(baseStyles).unreadPill, darkChat && dirStyles(baseD).unreadPill]}>
                <Text style={[dirStyles(baseStyles).unreadPillText, darkChat && dirStyles(baseD).unreadPillText]}>{t('رسائل غير مقروءة')}</Text>
              </View>
              <View style={[dirStyles(baseStyles).unreadSeparatorLine, darkChat && dirStyles(baseD).unreadSeparatorLine]} />
            </View>
          )}

          <SwipeableMessageRow
            message={item}
            disabled={selectionMode}
            onSwipeReply={handleSwipeReply}
            highlighted={highlightedMsgKey !== null && highlightedMsgKey === rowKey}
            dark={darkChat}
          >
            <MessageBubble
              message={item}
              isGroup={isGroup}
              isFirstInRun={isFirstInRun}
              tightAbove={tightAbove}
              entryAnimation={entryAnimation}
              conversation={bubbleConversation}
              contactTitle={contactTitle}
              quoted={
                item.reply_to_id
                  ? messagesByWamid.get(String(item.reply_to_id)) || null
                  : null
              }
              onViewMedia={handleViewMedia}
              onPressQuoted={jumpToMessageKey}
              onPressStatusQuote={openStatusQuote}
              onRetry={handleRetryMessage}
              onDismissFailed={handleDismissFailed}
              onCallBack={handleCallContact}
              onDoubleTapLike={handleDoubleTapLike}
              onPressReactions={handlePressReactions}
              onPressSender={isGroup ? handlePressSender : undefined}
              onPressMention={isGroup ? handlePressMention : undefined}
              onPressPhone={onOpenConversation ? openSenderChat : undefined}
              selectionMode={selectionMode}
              isSelected={selectedIds.has(rowKey)}
              onToggleSelect={toggleSelect}
              dark={darkChat}
            />
          </SwipeableMessageRow>
          {item.internal_note ? (
            <View style={[dirStyles(baseStyles).internalNoteChip, darkChat && dirStyles(baseD).internalNoteChip]}>
              <Ionicons name="document-text-outline" size={12} color="#8B5CF6" />
              <Text style={[dirStyles(baseStyles).internalNoteText, darkChat && dirStyles(baseD).internalNoteText]} numberOfLines={3}>
                {item.internal_note}
                {item.internal_note_by ? ` — ${item.internal_note_by}` : ''}
              </Text>
            </View>
          ) : null}
          {translatingKey === rowKey ? (
            <View style={[dirStyles(baseStyles).translationChip, darkChat && dirStyles(baseD).translationChip]}>
              <ActivityIndicator size="small" color="#0EA5E9" />
              <Text style={[dirStyles(baseStyles).translationText, darkChat && dirStyles(baseD).translationText]}>{t('جاري الترجمة...')}</Text>
            </View>
          ) : translations[rowKey] ? (
            <View style={[dirStyles(baseStyles).translationChip, darkChat && dirStyles(baseD).translationChip]}>
              <Ionicons name="language-outline" size={12} color="#0EA5E9" />
              <Text style={[dirStyles(baseStyles).translationText, darkChat && dirStyles(baseD).translationText]} numberOfLines={4}>
                {translations[rowKey]}
              </Text>
            </View>
          ) : null}
        </View>
      );
    },
    [
      invertedMessages,
      handleSwipeReply,
      highlightedMsgKey,
      isGroup,
      bubbleConversation,
      contactTitle,
      messagesByWamid,
      handleViewMedia,
      jumpToMessageKey,
      openStatusQuote,
      handleRetryMessage,
      handleDismissFailed,
      handleCallContact,
      handleDoubleTapLike,
      handlePressReactions,
      handlePressSender,
      handlePressMention,
      onOpenConversation,
      openSenderChat,
      selectionMode,
      selectedIds,
      toggleSelect,
      translations,
      translatingKey,
      getRowRef,
      darkChat]
  );

  const handleToggleEmoji = useCallback(() => {
    if (emojiOpen) {
      // Switching Emoji → Keyboard: on the sync path keep emojiOpen true until
      // the keyboard's onEnd hands the dock back (onKeyboardTookOverEmoji) so
      // it never collapses & bounces. focus()/dismiss() must NOT live inside a
      // setState updater — React can double-invoke updaters (StrictMode).
      composerRef.current?.focus();
      if (!HAS_KEYBOARD_SYNC) setEmojiOpen(false);
    } else {
      Keyboard.dismiss();
      setEmojiOpen(true);
    }
  }, [emojiOpen]);

  const handleInputFocus = useCallback(() => {
    if (!HAS_KEYBOARD_SYNC && emojiOpen) {
      setEmojiOpen(false);
    }
  }, [emojiOpen]);

  const handleKeyboardTookOverEmoji = useCallback(() => {
    setEmojiOpen(false);
  }, []);

  const handlePickEmoji = useCallback((emoji: string) => {
    composerRef.current?.insertEmoji(emoji);
  }, []);

  // Sticker picked from the dock — instant send with an optimistic bubble,
  // same morph-on-response contract as text but no outbox (media rule).
  // The panel's stickers are server-side files already, so the request is a
  // tiny JSON post and the bubble renders from media_url immediately.
  const handlePickSticker = useCallback(
    (sticker: StickerItem) => {
      const tempId = `temp_stk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const nowIso = new Date().toISOString();
      const curUser = userRef.current;
      const optimisticMsg: Message = {
        id: -Date.now(),
        client_temp_id: tempId,
        message_id: tempId,
        conversation_id: initialConv.id,
        direction: 'outgoing',
        message_type: 'sticker',
        message: '',
        media_url: sticker.media_url,
        timestamp: nowIso,
        status: 'pending',
        sent_by: curUser ? { id: curUser.id, name: curUser.name } : null,
      };
      setMessages((prev) => {
        const next = mergeChronologicalMessages(prev, [optimisticMsg], 'append_newer');
        syncToCache(next);
        return next;
      });
      scrollToLatest();

      chatService
        .sendSticker(initialConv.id, sticker, {
          clientRef: tempId,
          sessionId: sessionIdRef.current ?? undefined,
        })
        .then((res) => {
          if (res && res.success !== false) {
            const serverMsg: Message | undefined = res.message;
            setMessages((prev) => {
              if (!prev.some((m) => m.client_temp_id === tempId)) {
                if (!serverMsg) return prev;
                const exists = prev.some(
                  (m) => m.id === serverMsg.id || m.message_id === serverMsg.message_id
                );
                return exists ? prev : mergeChronologicalMessages(prev, [serverMsg], 'append_newer');
              }
              const next = prev
                .filter(
                  (m) =>
                    !serverMsg ||
                    m.client_temp_id === tempId ||
                    (m.id !== serverMsg.id && m.message_id !== serverMsg.message_id)
                )
                .map((m) =>
                  m.client_temp_id === tempId
                    ? { ...(serverMsg || m), status: (serverMsg?.status || 'sent') as Message['status'] }
                    : m
                );
              syncToCache(next);
              return next;
            });
            chatCache.patchConversationEverywhere(initialConv.id, {
              last_message: '',
              last_message_type: 'sticker',
              last_message_direction: 'outgoing',
              last_message_status: 'sent',
              last_message_at: new Date().toISOString(),
            });
            if (!serverMsg || rtStatusRef.current !== 'connected') {
              fetchLatestWindow('poll');
            }
          } else {
            setMessages((prev) =>
              prev.map((m) =>
                m.client_temp_id === tempId ? { ...m, status: 'failed' as const } : m
              )
            );
          }
        })
        .catch(() => {
          setMessages((prev) =>
            prev.map((m) =>
              m.client_temp_id === tempId ? { ...m, status: 'failed' as const } : m
            )
          );
        });
    },
    [initialConv.id, scrollToLatest, syncToCache, fetchLatestWindow]
  );

  const handleOpenAttach = useCallback(() => {
    setAttachVisible(true);
    Clipboard.hasImageAsync()
      .then(setClipboardHasImage)
      .catch(() => {});
  }, []);

  const handlePasteImage = useCallback(() => {
    void pasteClipboardImage();
  }, [pasteClipboardImage]);

  const handleOpenCameraQuick = useCallback(() => setCameraVisible(true), []);
  const handleOpenQuickReplies = useCallback(() => setQuickRepliesVisible(true), []);

  return (
    <View style={styles.safeArea}>
      <StatusBar style="light" />

      <LinearGradient
        colors={[Colors.primaryMuted, Colors.headerBg, Colors.headerBgDark]}
        start={{ x: 0.15, y: 0 }}
        end={{ x: 0.9, y: 1 }}
        style={[styles.header, { paddingTop: Math.max(insets.top + 6, 16) }]}
      >
        {selectionMode ? (
        <>
        <View style={styles.headerRight}>
          <TouchableOpacity
            onPress={clearSelection}
            style={styles.backBtn}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="close" size={24} color="#FFFFFF" />
          </TouchableOpacity>
          <Text style={styles.selectionCount}>{selectedIds.size} {t('محدد')}</Text>
        </View>
        <View style={styles.headerActions}>
          {selectedIds.size === 1 && selectedMessages[0] ? (
            <TouchableOpacity
              onPress={() => {
                // The rest of the old long-press menu (pin, star, info,
                // translate, note…) now lives behind this overflow —
                // selection stays active while the dropdown is open.
                const m = selectedMessages[0];
                setOverflowFor(m);
              }}
              style={styles.actionIconBtn}
              hitSlop={8}
            >
              <Ionicons name="ellipsis-vertical" size={22} color="#FFFFFF" />
            </TouchableOpacity>
          ) : null}
          {selectedMessages.some((m) => !m.message) ? null : (
            <TouchableOpacity
              onPress={() => {
                const text = selectedMessages
                  .map((m) => m.message)
                  .filter(Boolean)
                  .join('\n');
                Clipboard.setStringAsync(text).catch(() => {});
                clearSelection();
              }}
              style={styles.actionIconBtn}
              hitSlop={8}
            >
              <Ionicons name="copy-outline" size={22} color="#FFFFFF" />
            </TouchableOpacity>
          )}
          <TouchableOpacity
            onPress={() => setForwardTargets(selectedMessages)}
            style={styles.actionIconBtn}
            hitSlop={8}
          >
            <Ionicons name="arrow-redo-outline" size={22} color="#FFFFFF" />
          </TouchableOpacity>
          {selectedIds.size === 1 && selectedMessages[0] && canEditSelected ? (
            <TouchableOpacity
              onPress={() => {
                const m = selectedMessages[0];
                clearSelection();
                if (m) handleActionEdit(m);
              }}
              style={styles.actionIconBtn}
              hitSlop={8}
            >
              <Ionicons name="create-outline" size={22} color="#FFFFFF" />
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            onPress={handleBulkDelete}
            style={styles.actionIconBtn}
            hitSlop={8}
          >
            <Ionicons name="trash-outline" size={22} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
        </>
      ) : (
        <>
        <View style={styles.headerRight}>
          <TouchableOpacity
            onPress={onBack}
            style={styles.backBtn}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name={dirIcon('arrow-forward', 'arrow-back')} size={24} color="#FFFFFF" />
          </TouchableOpacity>

          <GestureDetector gesture={headerTapGesture}>
            <View style={styles.headerContactTouch}>
            <View style={styles.avatarWrap}>
              <ChatAvatar conversation={conversation} title={contactTitle} size={40} badge />
            </View>

            <View style={styles.contactDetails}>
              <Text style={styles.contactName} numberOfLines={1}>
                {contactTitle}
              </Text>
              <Text
                style={[
                  styles.contactSub,
                  typing ? styles.contactSubTyping : null,
                  !typing && conversation.presence === 'available'
                    ? styles.contactSubOnline
                    : null,
                ]}
                numberOfLines={1}
              >
                {typing
                  ? typing.by
                    ? tf('{} يكتب الآن…', typing.by)
                    : t('يكتب الآن…')
                  : null}
                {!typing && !isGroup && conversation.presence === 'available'
                  ? t('متصل الآن')
                  : null}
                {!typing && !isGroup && conversation.presence !== 'available' && conversation.last_seen_at
                  ? formatLastSeen(conversation.last_seen_at)
                  : null}
                {!typing && (isGroup || !conversation.presence || (!conversation.last_seen_at && conversation.presence !== 'available')) && conversation.contact_phone ? `+${conversation.contact_phone}` : ''}
                {!typing && conversation.session?.device_name
                  ? ` • ${conversation.session.device_name}`
                  : ''}
                {!typing && conversation.assigned_agent
                  ? tf(' • مع {}', 
                      conversation.assigned_agent.id === user?.id
                        ? t('أنا')
                        : conversation.assigned_agent.name
                    )
                  : ''}
              </Text>
            </View>
            </View>
          </GestureDetector>
        </View>

        <View style={styles.headerActions}>
          {/* ⋮ stays at the screen edge (WhatsApp convention); resolve ✓ —
              the most-used agent action — sits innermost nearest the thumb. */}
          <TouchableOpacity
            onPress={() => setHeaderMenuVisible(true)}
            style={styles.actionIconBtn}
            hitSlop={8}
          >
            <MaterialCommunityIcons name="dots-vertical" size={22} color="#FFFFFF" />
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => setNotesVisible(true)}
            style={styles.actionIconBtn}
            hitSlop={8}
          >
            <MaterialCommunityIcons name="note-text-outline" size={22} color="#FFFFFF" />
            {notesCount > 0 && <View style={styles.notesDot} />}
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => setResolveVisible(true)}
            style={styles.actionIconBtn}
            hitSlop={8}
          >
            <MaterialCommunityIcons name="check-circle-outline" size={22} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
        </>
      )}
      </LinearGradient>

      {searchMode ? (
        <View style={[styles.searchBar, darkChat && d.searchBar]}>
          <TextInput
            style={[styles.searchInput, darkChat && d.searchInput]}
            value={searchQuery}
            onChangeText={onSearchChange}
            placeholder={t('ابحث في المحادثة...')}
            placeholderTextColor={darkChat ? ChatDark.meta : '#8696A0'}
            autoFocus
            textAlign={isRTL() ? 'right' : 'left'}
          />
          {searchBusy ? (
            <ActivityIndicator size="small" color="#00A884" />
          ) : (
            <Text style={[styles.searchCount, darkChat && d.searchCount]}>
              {searchQuery.trim() ? `${searchMatches.length ? searchIdx + 1 : 0}/${searchMatches.length}` : ''}
            </Text>
          )}
          <TouchableOpacity
            onPress={() => goSearchMatch(1)}
            disabled={searchIdx + 1 >= searchMatches.length}
            style={styles.searchNavBtn}
            hitSlop={8}
          >
            <Ionicons
              name="chevron-up"
              size={20}
              color={searchIdx + 1 >= searchMatches.length ? '#CBD5E1' : '#00A884'}
            />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => goSearchMatch(-1)}
            disabled={searchIdx <= 0}
            style={styles.searchNavBtn}
            hitSlop={8}
          >
            <Ionicons
              name="chevron-down"
              size={20}
              color={searchIdx <= 0 ? '#CBD5E1' : '#00A884'}
            />
          </TouchableOpacity>
          <TouchableOpacity onPress={closeSearch} style={styles.searchNavBtn} hitSlop={8}>
            <Ionicons name="close" size={20} color={darkChat ? ChatDark.meta : '#54656F'} />
          </TouchableOpacity>
        </View>
      ) : null}

      {pinnedMsg && (
        <View style={[styles.pinnedBanner, darkChat && d.pinnedBanner]}>
          <TouchableOpacity
            style={styles.pinnedContent}
            onPress={jumpToPinned}
            activeOpacity={0.8}
          >
            <MaterialCommunityIcons
              name="pin"
              size={16}
              color="#00A884"
              style={{ transform: [{ rotate: '45deg' }] }}
            />
            <View style={styles.pinnedTextWrap}>
              <Text style={styles.pinnedTitle}>{t('رسالة مثبتة')}</Text>
              <Text style={[styles.pinnedText, darkChat && d.pinnedText]} numberOfLines={1}>
                {msgLabel(pinnedMsg)}
              </Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity onPress={handleUnpin} style={styles.unpinBtn} hitSlop={8}>
            <Ionicons name="close" size={18} color="#8696A0" />
          </TouchableOpacity>
        </View>
      )}

      {conversation.transferred_by ? (
        <View style={[styles.transferBanner, darkChat && d.transferBanner]}>
          <Ionicons name="information-circle" size={15} color={darkChat ? '#00A884' : '#008069'} />
          <Text style={[styles.transferBannerText, darkChat && d.transferBannerText]}>{t('تم تحويل هذه المحادثة إليك')}</Text>
        </View>
      ) : null}

      <View style={[styles.chatBackground, darkChat && d.chatBackground]}>
        <ChatWallpaper customUri={customWallpaperUri} mode={wallpaperMode} />

        {(() => {
          const roomInner = (
            <>
              {initialLoading && invertedMessages.length === 0 ? (
                <View style={[styles.topSyncPill, darkChat && d.topSyncPill]}>
                  <ActivityIndicator color={Colors.primary} size="small" />
                  <Text style={[styles.topSyncText, darkChat && d.topSyncText]}>{t('جاري مزامنة المحادثة...')}</Text>
                </View>
              ) : null}

              <GestureDetector gesture={dragSelectGesture}>
                <View ref={dragSelectHostRef} style={styles.dragSelectHost} collapsable={false}>
                  <Animated.View style={{ flex: 1, opacity: listOpacity }}>
                    <FlatList
                      ref={flatListRef}
                      data={invertedMessages}
                      inverted
                      keyExtractor={(item) => String(item.client_temp_id || item.id || item.message_id)}
                      contentContainerStyle={styles.messagesList}
                      keyboardShouldPersistTaps="handled"
                      keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'none'}
                      // Clip offscreen cells — every mounted bubble holds its
                      // decoded image bitmap in the native heap; un-clipped
                      // lists on media-heavy chats blew RAM until Android
                      // killed the app outright (the "يفتح يقفل لوحده" OOM).
                      removeClippedSubviews
                      maxToRenderPerBatch={6}
                      updateCellsBatchingPeriod={40}
                      windowSize={5}
                      initialNumToRender={
                        needsUnreadJump
                          ? Math.min(Math.max(14, (initialConv.unread_count || 0) + 6), 30)
                          : 12
                      }
                      onEndReached={handleLoadOlder}
                      onEndReachedThreshold={0.35}
                      onContentSizeChange={tryUnreadJump}
                      onScrollToIndexFailed={(info) => {
                        if (pendingUnreadJumpRef.current && !revealedListRef.current) {
                          flatListRef.current?.scrollToOffset({
                            offset: info.averageItemLength * info.index,
                            animated: false,
                          });
                          if (unreadJumpAttemptsRef.current++ < 5) {
                            const target = unreadJumpTargetIdxRef.current;
                            setTimeout(() => {
                              if (revealedListRef.current || target < 0) return;
                              try {
                                flatListRef.current?.scrollToIndex({
                                  index: target,
                                  animated: false,
                                  viewPosition: 0.85,
                                });
                              } catch {}
                            }, 140);
                          }
                          return;
                        }
                        flatListRef.current?.scrollToOffset({
                          offset: info.averageItemLength * info.index,
                          animated: true,
                        });
                      }}
                      ListFooterComponent={
                        loadingOlder ? (
                          <View style={styles.olderLoaderWrap}>
                            <ActivityIndicator size="small" color={Colors.primary} />
                          </View>
                        ) : undefined
                      }
                      onScroll={(e) => {
                        const y = e.nativeEvent.contentOffset.y;
                        scrollOffsetRef.current = y;
                        const up = y > 220;
                        if (up !== scrolledUpRef.current) {
                          scrolledUpRef.current = up;
                          setShowScrollBottom(up);
                          if (!up) setNewBelowCount(0);
                        }
                      }}
                      scrollEventThrottle={120}
                      renderItem={renderMessageItem}
                    />
                  </Animated.View>
                </View>
              </GestureDetector>

              {typing && (
                <View style={styles.typingRow} pointerEvents="none">
                  <View style={[styles.typingBubble, darkChat && d.typingBubble]}>
                    <TypingDots dark={darkChat} />
                  </View>
                </View>
              )}

              {showScrollBottom && (
                <TouchableOpacity
                  style={[styles.scrollBottomBtn, darkChat && d.scrollBottomBtn]}
                  onPress={() => scrollToLatest(true)}
                  activeOpacity={0.85}
                >
                  <Ionicons name="chevron-down" size={22} color={darkChat ? ChatDark.text : '#54656F'} />
                  {newBelowCount > 0 && (
                    <View style={styles.scrollBottomBadge}>
                      <Text style={styles.scrollBottomBadgeText}>
                        {newBelowCount > 99 ? '99+' : newBelowCount}
                      </Text>
                    </View>
                  )}
                </TouchableOpacity>
              )}

              {replyTarget &&
                (() => {
                  const rColor = replySenderColor(replyTarget);
                  const thumbUri = replyQuoteThumbSrc(
                    replyTarget,
                    token,
                    getCachedMediaUri(replyTarget)
                  );
                  const chipIcon =
                    replyTarget.message_type === 'audio' ||
                    replyTarget.message_type === 'voice' ||
                    replyTarget.message_type === 'ptt'
                      ? 'mic'
                      : replyTarget.message_type === 'document'
                        ? 'document'
                        : null;
                  return (
                    <View style={[styles.replyPreviewBar, darkChat && d.replyPreviewBar]}>
                      <View style={[styles.replyStrip, { backgroundColor: rColor }]} />
                      {thumbUri ? (
                        <Image source={{ uri: thumbUri }} style={[styles.replyThumb, darkChat && d.replyThumb]} />
                      ) : chipIcon ? (
                        <View style={[styles.replyIconChip, darkChat && d.replyIconChip]}>
                          <Ionicons name={`${chipIcon}-outline` as never} size={18} color={darkChat ? ChatDark.meta : '#54656F'} />
                        </View>
                      ) : null}
                      <View style={styles.replyPreviewContent}>
                        <Text
                          style={[styles.replySenderName, { color: rColor }]}
                          numberOfLines={1}
                        >
                          {replyTarget.direction === 'outgoing'
                            ? t('أنت')
                            : replyTarget.sender_name || contactTitle}
                        </Text>
                        <Text style={[styles.replyMessageText, darkChat && d.replyMessageText]} numberOfLines={1}>
                          {msgLabel(replyTarget)}
                        </Text>
                      </View>
                      <TouchableOpacity
                        onPress={() => setReplyTarget(null)}
                        style={styles.closeReplyBtn}
                        hitSlop={8}
                      >
                        <Ionicons name="close" size={20} color={darkChat ? ChatDark.meta : '#54656F'} />
                      </TouchableOpacity>
                    </View>
                  );
                })()}

              {editingMsg ? (
                <View style={[styles.replyPreviewBar, darkChat && d.replyPreviewBar]}>
                  <View style={[styles.replyStrip, { backgroundColor: '#F59E0B' }]} />
                  <View style={[styles.replyIconChip, darkChat && d.replyIconChip]}>
                    <Ionicons name="create-outline" size={18} color={darkChat ? ChatDark.meta : '#54656F'} />
                  </View>
                  <View style={styles.replyPreviewContent}>
                    <Text style={[styles.replySenderName, { color: '#F59E0B' }]} numberOfLines={1}>
                      {t('تعديل الرسالة')}
                    </Text>
                    <Text style={[styles.replyMessageText, darkChat && d.replyMessageText]} numberOfLines={1}>
                      {editingMsg.message}
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => {
                      setEditingMsg(null);
                      composerRef.current?.setText('');
                    }}
                    style={styles.closeReplyBtn}
                    hitSlop={8}
                  >
                    <Ionicons name="close" size={20} color={darkChat ? ChatDark.meta : '#54656F'} />
                  </TouchableOpacity>
                </View>
              ) : null}

              {/* Stays mounted during selection — unmounting it dropped the
                  open keyboard every time a message was long-pressed. */}
              <ChatInputBar
                ref={composerRef}
                bottomInset={HAS_KEYBOARD_SYNC ? 0 : insets.bottom}
                isKeyboardVisible={HAS_KEYBOARD_SYNC ? false : isKeyboardVisible}
                emojiOpen={emojiOpen}
                onToggleEmoji={handleToggleEmoji}
                onFocusInput={HAS_KEYBOARD_SYNC ? undefined : handleInputFocus}
                onSendText={handleSendText}
                onSendVoice={handleSendVoice}
                onOpenAttach={handleOpenAttach}
                onPasteImage={handlePasteImage}
                onOpenCameraQuick={handleOpenCameraQuick}
                onOpenQuickReplies={handleOpenQuickReplies}
                onSchedule={openSchedule}
                conversationId={initialConv.id}
                mentionMembers={isGroup ? groupMembers : undefined}
                dark={darkChat}
              />
            </>
          );

          if (HAS_KEYBOARD_SYNC) {
            return (
              <ChatKeyboardSyncContainer
                emojiOpen={emojiOpen}
                bottomInset={insets.bottom}
                onKeyboardTookOverEmoji={handleKeyboardTookOverEmoji}
                onPickEmoji={handlePickEmoji}
                onPickSticker={handlePickSticker}
                dark={darkChat}
              >
                {roomInner}
              </ChatKeyboardSyncContainer>
            );
          }

          return (
            <KeyboardSafeView
              style={styles.keyboardArea}
              onKeyboardVisibleChange={setIsKeyboardVisible}
            >
              {roomInner}
              <LazyEmojiStickerDock
                open={emojiOpen}
                height={280}
                onPick={handlePickEmoji}
                onPickSticker={handlePickSticker}
                dark={darkChat}
                style={{ paddingBottom: Math.max(insets.bottom, 4), backgroundColor: darkChat ? ChatDark.bg : '#F0F2F5' }}
              />
            </KeyboardSafeView>
          );
        })()}
      </View>

      {quickRepliesVisible ? (
        <QuickReplyModal
          visible={quickRepliesVisible}
          onClose={() => setQuickRepliesVisible(false)}
          onSelectReply={(txt) => composerRef.current?.appendText(txt)}
        />
      ) : null}

      {memberSheet ? (
        <GroupMemberSheet
          member={memberSheet}
          onClose={() => setMemberSheet(null)}
          onMessage={(phone) => {
            setMemberSheet(null);
            openSenderChat(phone);
          }}
        />
      ) : null}

      {transferVisible ? (
        <TransferModal
          visible={transferVisible}
          conversationId={conversation.id}
          currentAgentId={user?.id}
          onClose={() => setTransferVisible(false)}
          onTransferred={() => {
            Alert.alert(t('نجاح'), t('تم تحويل المحادثة للزميل بنجاح'));
            onBack();
          }}
        />
      ) : null}

      {resolveVisible ? (
        <ResolveModal
          visible={resolveVisible}
          conversationId={conversation.id}
          onClose={() => setResolveVisible(false)}
          onResolved={() => {
            Alert.alert(t('نجاح'), t('تم إنهاء المحادثة (مكتمل) بنجاح'));
            if (isAgent) {
              onBack();
            } else {
              fetchLatestWindow('poll');
            }
          }}
        />
      ) : null}

      {notesVisible ? (
        <ConversationNotesModal
          conversation={conversation}
          currentUserId={user?.id}
          isAgent={isAgent}
          onClose={() => setNotesVisible(false)}
          onChanged={setNotesCount}
        />
      ) : null}

      {pinDurationVisible ? (
        <PinDurationModal
          visible={pinDurationVisible}
          onClose={() => setPinDurationVisible(false)}
          onSelectDuration={handleSelectPinDuration}
        />
      ) : null}

      {attachVisible ? (
        <AttachmentSheet
          visible={attachVisible}
          onClose={() => setAttachVisible(false)}
          onSelect={handleAttachSelect}
          hasClipboardImage={clipboardHasImage}
        />
      ) : null}

      {cameraVisible ? (
        <CameraCaptureModal
          visible={cameraVisible}
          paused={cameraPaused}
          onClose={() => {
            setCameraVisible(false);
            setCameraPaused(false);
          }}
          onCaptured={(media) => {
            // Camera stays mounted underneath — the composer fades in over it
            // with zero chat flash, and cancelling returns to a live camera.
            setCameraPaused(true);
            setPendingMedia(media);
            setMediaQueue([]);
            setMediaQueueTotal(1);
          }}
          onCapturedQueue={(items) => {
            setMediaQueue(items);
            setMediaQueueTotal(items.length + 1);
          }}
        />
      ) : null}

      {pendingMedia ? (
        <MediaComposerModal
          media={pendingMedia}
          recipientName={contactTitle}
          queueIndex={mediaQueueTotal - mediaQueue.length - 1}
          queueLength={mediaQueueTotal}
          onClose={() => {
            // Cancel drops the whole batch — WhatsApp does the same.
            setPendingMedia(null);
            setMediaQueue([]);
            setMediaQueueTotal(0);
            setCameraPaused(false);
          }}
          onSend={(caption, editSpec) => {
            if (pendingMedia) {
              enqueueOptimisticMedia(pendingMedia, caption, editSpec);
            }
            const [next, ...rest] = mediaQueue;
            setPendingMedia(next ?? null);
            setMediaQueue(rest);
            if (!next) {
              setMediaQueueTotal(0);
              setCameraVisible(false);
              setCameraPaused(false);
            }
          }}
        />
      ) : null}

      {viewerState ? (
        <MediaViewerModal
          visible={!!viewerState}
          items={viewerState.items}
          initialIndex={viewerState.index}
          onClose={() => setViewerState(null)}
        />
      ) : null}

      {contactInfoVisible ? (
        <ContactInfoModal
          visible={contactInfoVisible}
          conversation={conversation}
          onClose={() => setContactInfoVisible(false)}
          onViewMedia={handleViewMedia}
          onWallpaperChanged={loadWallpaper}
          onContactRenamed={(newName) => {
            setConversation((prev) => ({ ...prev, contact_name: newName }));
            chatCache.patchConversationEverywhere(conversation.id, { contact_name: newName });
          }}
        />
      ) : null}

      {reactionSheetMsg ? (
        <ReactionDetailsSheet
          conversation={conversation}
          message={reactionSheetMsg}
          contactTitle={contactTitle}
          selfName={user?.name}
          onClose={() => setReactionSheetKey(null)}
          onRemoveMine={handleRemoveMyReaction}
        />
      ) : null}

      {infoFor ? (
        <MessageInfoModal message={infoFor} onClose={() => setInfoFor(null)} />
      ) : null}

      {overflowFor ? (
        <SelectionOverflowMenu
          message={overflowFor}
          isGroup={isGroup}
          onClose={() => setOverflowFor(null)}
          onActionDone={clearSelection}
          onReact={(emoji) => overflowFor && handleActionReaction(overflowFor, emoji)}
          onReply={handleActionReply}
          onPin={handleActionPin}
          onStar={handleActionStar}
          onDelete={handleActionDelete}
          onEdit={handleActionEdit}
          onInfo={(m) => setInfoFor(m)}
          onReplyPrivately={handleReplyPrivately}
          onInternalNote={handleInternalNote}
          onTranslate={handleTranslate}
          onSaveSticker={handleSaveSticker}
        />
      ) : null}

      {(!!forwardTarget || forwardTargets.length > 0) ? (
        <ForwardModal
          visible
          message={forwardTarget}
          messages={forwardTargets}
          currentConversationId={conversation.id}
          onClose={() => {
            setForwardTarget(null);
            setForwardTargets([]);
            clearSelection();
          }}
        />
      ) : null}

      {/* Status-reply deep link — the quote card opens the story itself. */}
      <StatusViewer
        visible={!!statusQuoteGroup}
        group={statusQuoteGroup}
        token={token}
        onClose={() => setStatusQuoteGroup(null)}
        onReshare={handleStatusReshare}
        suspended={!!statusReshareMedia || !!statusComposerSeed}
      />

      {/* Reshare editor — image/video gets the full media editor; text and
          voice statuses seed the status composer. */}
      {statusReshareMedia ? (
        <MediaComposerModal
          media={statusReshareMedia}
          recipientName={t('حالتي')}
          onClose={() => setStatusReshareMedia(null)}
          onSend={sendStatusReshare}
        />
      ) : null}
      {statusComposerSeed ? (
        <StatusComposer
          visible
          mode={statusComposerSeed.mode}
          privacy={null}
          initialMedia={statusComposerSeed.media ?? null}
          initialText={statusComposerSeed.text ?? null}
          initialBgColor={statusComposerSeed.bgColor ?? null}
          initialFont={statusComposerSeed.font ?? null}
          onClose={() => setStatusComposerSeed(null)}
          onPosted={() => setStatusComposerSeed(null)}
        />
      ) : null}

      {/* Header ⋮ overflow menu — everything that used to crowd the bar. */}
      {headerMenuVisible ? (
        <Modal
          visible={headerMenuVisible}
          transparent
          animationType="fade"
          onRequestClose={() => setHeaderMenuVisible(false)}
        >
        <Pressable
          style={styles.menuBackdrop}
          onPress={() => setHeaderMenuVisible(false)}
        >
          <View style={[styles.headerMenu, darkChat && d.headerMenu, { top: insets.top + 46 }]}>
            {[
              {
                icon: <Ionicons name="search-outline" size={18} color={darkChat ? ChatDark.textSub : '#54656F'} />,
                label: t('بحث في المحادثة'),
                onPress: () => setSearchMode(true),
              },
              {
                icon: <Ionicons name="call-outline" size={18} color={darkChat ? ChatDark.textSub : '#54656F'} />,
                label: t('مكالمة صوتية'),
                onPress: handleCallContact,
              },
              {
                icon: (
                  <Ionicons name="information-circle-outline" size={18} color={darkChat ? ChatDark.textSub : '#54656F'} />
                ),
                label: isGroup ? t('معلومات الجروب') : t('معلومات جهة الاتصال'),
                onPress: () => setContactInfoVisible(true),
              },
              {
                icon: <Ionicons name="time-outline" size={18} color={darkChat ? ChatDark.textSub : '#54656F'} />,
                label: t('رسالة مجدولة'),
                onPress: openSchedule,
              },
              {
                icon: <Ionicons name="flash-outline" size={18} color={darkChat ? ChatDark.textSub : '#54656F'} />,
                label: t('ردود جاهزة'),
                onPress: () => setQuickRepliesVisible(true),
              },
              {
                icon: (
                  <MaterialCommunityIcons
                    name="account-arrow-left-outline"
                    size={18}
                    color={darkChat ? ChatDark.textSub : '#54656F'}
                  />
                ),
                label: t('تحويل المحادثة'),
                onPress: () => setTransferVisible(true),
              },
            ].map((item) => (
              <TouchableOpacity
                key={item.label}
                style={styles.headerMenuItem}
                onPress={() => {
                  setHeaderMenuVisible(false);
                  item.onPress();
                }}
                activeOpacity={0.7}
              >
                {item.icon}
                <Text style={[styles.headerMenuItemText, darkChat && d.headerMenuItemText]}>{item.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </Pressable>
      </Modal>
      ) : null}

      {/* Internal team note — staff-only, never sent to the customer. */}
      {noteTarget ? (
      <Modal
        visible
        transparent
        animationType="fade"
        onRequestClose={() => setNoteTarget(null)}
      >
        <Pressable style={styles.noteBackdrop} onPress={() => setNoteTarget(null)}>
          <Pressable style={[styles.noteCard, darkChat && d.noteCard]} onPress={() => {}}>
            <Text style={[styles.noteTitle, darkChat && d.noteTitle]}>{t('ملاحظة داخلية (الفريق فقط)')}</Text>
            <TextInput
              style={[styles.noteInput, darkChat && d.noteInput]}
              value={noteDraft}
              onChangeText={setNoteDraft}
              placeholder={t('اكتب ملاحظة للفريق على هذه الرسالة...')}
              placeholderTextColor={darkChat ? ChatDark.meta : '#8696A0'}
              multiline
              autoFocus
              textAlign={isRTL() ? 'right' : 'left'}
            />
            <View style={styles.noteActions}>
              <TouchableOpacity onPress={() => setNoteTarget(null)} hitSlop={8}>
                <Text style={[styles.noteCancel, darkChat && d.noteCancel]}>{t('إلغاء')}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={saveInternalNote} hitSlop={8}>
                <Text style={styles.noteSave}>{t('حفظ')}</Text>
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
      ) : null}

      {/* Scheduled messages — quick presets + pending list with cancel. */}
      {scheduleVisible ? (
      <Modal
        visible
        transparent
        animationType="slide"
        onRequestClose={() => setScheduleVisible(false)}
      >
        <Pressable style={styles.noteBackdrop} onPress={() => setScheduleVisible(false)}>
          <Pressable style={[styles.scheduleCard, darkChat && d.scheduleCard]} onPress={() => {}}>
            <Text style={[styles.noteTitle, darkChat && d.noteTitle]}>{t('رسالة مجدولة')}</Text>
            <Text style={[styles.scheduleHint, darkChat && d.scheduleHint]}>{t('اكتب الرسالة في الأسفل ثم اختر وقت الإرسال')}</Text>
            <ScheduleTimePicker
              dark={darkChat}
              onChange={(when) => setCustomScheduleAt(when)}
            />
            <TouchableOpacity
              style={styles.scheduleConfirm}
              onPress={() => {
                if (customScheduleAt) pickSchedulePreset(customScheduleAt);
              }}
            >
              <Text style={styles.scheduleConfirmText}>
                {customScheduleAt
                  ? tf('إرسال {}', customScheduleAt.toLocaleString(locale(), {
                      day: 'numeric',
                      month: 'short',
                      hour: 'numeric',
                      minute: '2-digit',
                    }))
                  : t('اختر الوقت')}
              </Text>
            </TouchableOpacity>
            {scheduledList.length > 0 ? (
              <View style={[styles.scheduleList, darkChat && d.scheduleList]}>
                <Text style={[styles.scheduleListTitle, darkChat && d.scheduleListTitle]}>{t('مجدولة حالياً')}</Text>
                {scheduledList.map((s) => (
                  <View key={s.id} style={styles.scheduleRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.scheduleRowText, darkChat && d.scheduleRowText]} numberOfLines={1}>{s.body}</Text>
                      <Text style={[styles.scheduleRowAt, darkChat && d.scheduleRowAt]}>
                        {new Date(s.send_at).toLocaleString(locale())}
                      </Text>
                    </View>
                    <TouchableOpacity onPress={() => cancelScheduled(s.id)} hitSlop={8}>
                      <Ionicons name="close-circle" size={20} color="#EF4444" />
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            ) : null}
          </Pressable>
        </Pressable>
      </Modal>
      ) : null}
    </View>
  );
};

const baseStyles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: Colors.headerBg,
  },
  header: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Colors.headerBg,
    paddingHorizontal: 10,
    paddingBottom: 10,
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1.5 },
    shadowOpacity: 0.16,
    shadowRadius: 2.5,
    zIndex: 10,
  },
  headerRight: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    flex: 1,
  },
  headerContactTouch: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    flex: 1,
    gap: 9,
  },
  backBtn: {
    padding: 6,
    marginLeft: 2,
  },
  avatarWrap: {
    position: 'relative',
  },
  contactDetails: {
    flex: 1,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  contactName: {
    fontSize: 15.5,
    fontWeight: '800',
    color: '#FFFFFF',
    textAlign: 'right',
    width: '100%',
  },
  contactSub: {
    fontSize: 11,
    color: 'rgba(255, 255, 255, 0.82)',
    marginTop: 1.5,
    textAlign: 'right',
    width: '100%',
  },
  contactSubTyping: {
    color: '#53DEBD',
    fontWeight: '600',
  },
  contactSubOnline: {
    color: '#7DF3C4',
    fontWeight: '700',
  },
  typingRow: {
    alignItems: 'flex-start',
    paddingHorizontal: 10,
    marginTop: 2,
    marginBottom: 4,
  },
  typingBubble: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderTopStartRadius: 3,
    paddingHorizontal: 10,
    paddingVertical: 6,
    elevation: 1,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    marginRight: 4,
  },
  actionIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notesDot: {
    position: 'absolute',
    top: 5,
    right: 5,
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: '#F59E0B',
    borderWidth: 1.5,
    borderColor: Colors.headerBg,
  },
  selectionCount: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
    marginRight: 10,
  },
  pinnedBanner: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    borderRightWidth: 4,
    borderRightColor: '#00A884',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
    zIndex: 9,
  },
  pinnedContent: {
    flex: 1,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
  },
  pinnedTextWrap: {
    flex: 1,
    alignItems: 'flex-end',
  },
  pinnedTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: '#00A884',
    textAlign: 'right',
  },
  pinnedText: {
    fontSize: 12,
    color: '#111B21',
    marginTop: 1,
    textAlign: 'right',
  },
  unpinBtn: {
    padding: 4,
  },
  transferBanner: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#E7FCE8',
    paddingVertical: 5,
    paddingHorizontal: 12,
    gap: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#B6E3D4',
  },
  transferBannerText: {
    fontSize: 11.5,
    color: '#008069',
    fontWeight: '600',
  },
  chatBackground: {
    flex: 1,
    backgroundColor: '#ECE5DD',
    position: 'relative',
    overflow: 'hidden',
  },
  keyboardArea: {
    flex: 1,
  },
  topSyncPill: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(255, 255, 255, 0.92)',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    marginTop: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 3,
    elevation: 3,
    zIndex: 10,
  },
  topSyncText: {
    fontSize: 12,
    color: '#008069',
    fontWeight: '600',
  },
  centerLoading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  loadingText: {
    fontSize: 13,
    color: '#667781',
  },
  messagesList: {
    paddingVertical: 10,
    paddingHorizontal: 4,
  },
  dragSelectHost: {
    flex: 1,
  },
  olderLoaderWrap: {
    paddingVertical: 12,
    alignItems: 'center',
  },
  daySeparatorWrap: {
    alignItems: 'center',
    marginVertical: 8,
  },
  dayPill: {
    backgroundColor: 'rgba(255, 255, 255, 0.92)',
    paddingHorizontal: 12,
    paddingVertical: 4.5,
    borderRadius: 9,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.07,
    shadowRadius: 1.5,
    elevation: 1,
  },
  dayPillText: {
    color: '#54656F',
    fontSize: 11.5,
    fontWeight: '700',
  },
  unreadSeparatorWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    marginVertical: 10,
    paddingHorizontal: 16,
  },
  unreadSeparatorLine: {
    flex: 1,
    height: 1,
    backgroundColor: '#CBD5E1',
  },
  unreadPill: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 10,
    marginHorizontal: 8,
    elevation: 1,
  },
  unreadPillText: {
    color: '#00A884',
    fontSize: 11,
    fontWeight: '800',
  },
  scrollBottomBtn: {
    position: 'absolute',
    left: 14,
    bottom: 66,
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.16,
    shadowRadius: 3,
    zIndex: 15,
  },
  scrollBottomBadge: {
    position: 'absolute',
    top: -6,
    right: -4,
    backgroundColor: '#25D366',
    borderRadius: 9,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollBottomBadgeText: {
    color: '#FFFFFF',
    fontSize: 9.5,
    fontWeight: '800',
  },
  replyPreviewBar: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    marginHorizontal: 10,
    marginBottom: 4,
    borderRadius: 12,
    overflow: 'hidden',
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 2,
  },
  replyStrip: {
    width: 4,
    alignSelf: 'stretch',
  },
  replyThumb: {
    width: 42,
    height: 42,
    borderRadius: 8,
    marginVertical: 6,
    marginHorizontal: 6,
    backgroundColor: '#E9EDEF',
  },
  replyIconChip: {
    width: 42,
    height: 42,
    borderRadius: 8,
    marginVertical: 6,
    marginHorizontal: 6,
    backgroundColor: '#F0F2F5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  replyPreviewContent: {
    flex: 1,
    alignItems: 'flex-end',
    paddingVertical: 8,
    marginHorizontal: 8,
  },
  replySenderName: {
    fontSize: 11.5,
    fontWeight: '800',
    textAlign: 'right',
  },
  replyMessageText: {
    fontSize: 12,
    color: '#54656F',
    textAlign: 'right',
    marginTop: 1,
  },
  closeReplyBtn: {
    padding: 6,
    marginHorizontal: 4,
  },
  // In-conversation search bar (under the header).
  searchBar: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: '#111B21',
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  searchCount: {
    fontSize: 12,
    color: '#54656F',
    minWidth: 34,
    textAlign: 'center',
  },
  searchNavBtn: {
    padding: 5,
  },
  // Internal note chip — purple, team-only, under the bubble.
  internalNoteChip: {
    flexDirection: 'row-reverse',
    alignItems: 'flex-start',
    alignSelf: 'flex-end',
    backgroundColor: '#F3E8FF',
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 5,
    marginTop: 2,
    marginHorizontal: 8,
    maxWidth: '78%',
    gap: 5,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#DDD6FE',
  },
  internalNoteText: {
    flex: 1,
    fontSize: 11.5,
    color: '#6D28D9',
    textAlign: 'right',
    lineHeight: 16,
  },
  // Translation chip — sky blue, under the bubble.
  translationChip: {
    flexDirection: 'row-reverse',
    alignItems: 'flex-start',
    alignSelf: 'flex-start',
    backgroundColor: '#E0F2FE',
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 5,
    marginTop: 2,
    marginHorizontal: 8,
    maxWidth: '78%',
    gap: 5,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#BAE6FD',
  },
  translationText: {
    flex: 1,
    fontSize: 11.5,
    color: '#0369A1',
    textAlign: 'right',
    lineHeight: 16,
  },
  // Header ⋮ overflow dropdown.
  menuBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.18)',
  },
  headerMenu: {
    position: 'absolute',
    left: 10,
    minWidth: 210,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingVertical: 6,
    elevation: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.22,
    shadowRadius: 10,
  },
  headerMenuItem: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 11,
    paddingHorizontal: 14,
  },
  headerMenuItemText: {
    fontSize: 14,
    color: '#111B21',
    fontWeight: '600',
  },
  // Internal note modal.
  noteBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  noteCard: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    padding: 18,
  },
  noteTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#111B21',
    textAlign: 'right',
    marginBottom: 10,
  },
  noteInput: {
    minHeight: 80,
    fontSize: 14,
    color: '#111B21',
    backgroundColor: '#F4F6F8',
    borderRadius: 12,
    padding: 12,
    textAlignVertical: 'top',
  },
  noteActions: {
    flexDirection: 'row-reverse',
    justifyContent: 'flex-start',
    gap: 24,
    marginTop: 14,
  },
  noteCancel: {
    fontSize: 14,
    color: '#54656F',
    fontWeight: '600',
  },
  noteSave: {
    fontSize: 14,
    color: '#00A884',
    fontWeight: '700',
  },
  // Scheduled-message sheet.
  scheduleCard: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    padding: 18,
    paddingBottom: 26,
    maxHeight: '92%',
  },
  scheduleHint: {
    fontSize: 12,
    color: '#54656F',
    textAlign: 'right',
    marginBottom: 10,
  },
  schedulePreset: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F1F5F9',
  },
  schedulePresetText: {
    fontSize: 14.5,
    color: '#111B21',
    fontWeight: '600',
  },
  scheduleConfirm: {
    marginTop: 12,
    backgroundColor: '#00A884',
    borderRadius: 24,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scheduleConfirmText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  scheduleList: {
    marginTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E2E8F0',
    paddingTop: 10,
  },
  scheduleListTitle: {
    fontSize: 12,
    color: '#54656F',
    fontWeight: '700',
    textAlign: 'right',
    marginBottom: 6,
  },
  scheduleRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 7,
  },
  scheduleRowText: {
    fontSize: 13,
    color: '#111B21',
    textAlign: 'right',
  },
  scheduleRowAt: {
    fontSize: 11,
    color: '#8696A0',
    textAlign: 'right',
    marginTop: 2,
  },
});

// WhatsApp dark-theme overrides — applied over the light styles when the
// waDark wallpaper is on (see ChatDark in constants/theme). Header untouched.
const baseD = StyleSheet.create({
  chatBackground: { backgroundColor: ChatDark.bg },
  searchBar: { backgroundColor: ChatDark.surface, borderBottomColor: ChatDark.surfaceAlt },
  searchInput: { color: ChatDark.text },
  searchCount: { color: ChatDark.meta },
  pinnedBanner: { backgroundColor: ChatDark.surface, borderBottomColor: ChatDark.surfaceAlt },
  pinnedText: { color: ChatDark.textSub },
  transferBanner: { backgroundColor: ChatDark.surface, borderBottomColor: ChatDark.surfaceAlt },
  transferBannerText: { color: ChatDark.meta },
  topSyncPill: { backgroundColor: ChatDark.surface },
  topSyncText: { color: '#00A884' },
  typingBubble: { backgroundColor: ChatDark.bubbleIn },
  dayPill: { backgroundColor: ChatDark.insetBg },
  dayPillText: { color: ChatDark.meta },
  unreadSeparatorLine: { backgroundColor: ChatDark.surfaceAlt },
  unreadPill: { backgroundColor: ChatDark.insetBg },
  unreadPillText: { color: ChatDark.text },
  scrollBottomBtn: { backgroundColor: ChatDark.surface },
  replyPreviewBar: { backgroundColor: ChatDark.surface },
  replyIconChip: { backgroundColor: ChatDark.surfaceAlt },
  replyThumb: { backgroundColor: ChatDark.surfaceAlt },
  replyMessageText: { color: ChatDark.meta },
  internalNoteChip: {
    backgroundColor: 'rgba(139,92,246,0.16)',
    borderColor: 'rgba(139,92,246,0.35)',
  },
  internalNoteText: { color: '#C4B5FD' },
  translationChip: {
    backgroundColor: 'rgba(14,165,233,0.14)',
    borderColor: 'rgba(14,165,233,0.3)',
  },
  translationText: { color: '#7DD3FC' },
  headerMenu: { backgroundColor: ChatDark.surface, borderWidth: 1, borderColor: ChatDark.hairline },
  headerMenuItemText: { color: ChatDark.text },
  noteCard: { backgroundColor: ChatDark.surface },
  noteTitle: { color: ChatDark.text },
  noteInput: { color: ChatDark.text, backgroundColor: ChatDark.insetBg },
  noteCancel: { color: ChatDark.textSub },
  scheduleCard: { backgroundColor: ChatDark.surface },
  scheduleHint: { color: ChatDark.textSub },
  schedulePreset: { borderBottomColor: ChatDark.hairline },
  schedulePresetText: { color: ChatDark.text },
  scheduleList: { borderTopColor: ChatDark.hairline },
  scheduleListTitle: { color: ChatDark.textSub },
  scheduleRowText: { color: ChatDark.text },
  scheduleRowAt: { color: ChatDark.meta },
});
