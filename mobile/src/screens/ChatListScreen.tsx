import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View,
  StyleSheet,
  FlatList,
  RefreshControl,
  ActivityIndicator,
  Text,
  TouchableOpacity,
  Vibration,
  Alert,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS, useSharedValue } from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import * as Notifications from 'expo-notifications';
import * as ImagePicker from 'expo-image-picker';
import { Header } from '../components/Header';
import { SearchBar } from '../components/SearchBar';
import { FilterBar, buildFilterItems } from '../components/FilterBar';
import { ChatListItem, CHAT_LIST_ITEM_HEIGHT, type ChatListTag } from '../components/ChatListItem';
import {
  SwipeableConversationRow,
  ConvSwipeAction,
} from '../components/SwipeableConversationRow';
import { BottomNav, BottomTabType } from '../components/BottomNav';
import { ThreeDotMenu } from '../components/ThreeDotMenu';
import { NewChatModal } from '../components/NewChatModal';
import { QuickReplyModal } from '../components/QuickReplyModal';
import { ChatContextMenuModal } from '../components/ChatContextMenuModal';
import { AddToListModal } from '../components/AddToListModal';
import { SnoozeModal } from '../components/SnoozeModal';
import { SupportModal } from '../components/SupportModal';
import { ConversationNotesModal } from '../components/ConversationNotesModal';
import { prewarmMediaPermissions } from './ChatRoomScreen';
import { chatService } from '../services/chatService';
import { statusCache } from '../services/statusCache';
import { chatCache } from '../services/chatCache';
import { chatPrefs, FAVORITES_LIST_NAME } from '../services/chatPrefs';
import { drafts } from '../services/drafts';
import { purgeLocalConversations } from '../services/chatPurge';
import { BatteryOptimizationPrompt } from '../components/BatteryOptimizationPrompt';
import { initNotifications } from '../services/notifications';
import { realtime } from '../services/realtime';
import { appEvents } from '../services/appEvents';
import { useAuth } from '../context/AuthContext';
import { ChatAvatar } from '../components/ChatAvatar';
import { AvatarPeekModal } from '../components/AvatarPeekModal';
import { MediaViewerModal, GalleryMediaItem } from '../components/MediaViewerModal';
import { ContactInfoModal } from '../components/ContactInfoModal';
import { MyChatsSheet } from '../components/MyChatsSheet';
import { TransferModal } from '../components/TransferModal';
import { ResolveModal } from '../components/ResolveModal';
import { DeviceFilterSheet } from '../components/DeviceFilterSheet';
import { avatarSrc, mediaSrc } from '../services/media';
import { ChatList, Conversation, FilterScope, Message, SessionDevice, StarredMessageItem } from '../types/crm';
import { Colors, ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { dirIcon, dirStyles, isRTL, t, tf, useDirStyles } from '../services/i18n';

interface ChatListScreenProps {
  activeConversationId?: number | null;
  onOpenConversation: (conversation: Conversation, focusMessageId?: number | string | null) => void;
  onOpenProfile: () => void;
  onOpenStats: () => void;
  onOpenStarred?: () => void;
  onOpenCalls?: () => void;
  onOpenStatuses?: () => void;
  onOpenMediaLibrary?: () => void;
  onOpenSellerBot?: () => void;
  onOpenWaRegister?: () => void;
  onOpenScheduled?: () => void;
  onOpenManager?: () => void;
  onOpenWaitingRoom?: () => void;
  /** True while an overlay screen (chat room, starred, settings…) covers
   *  the list — pauses the poll + thread prefetch churn underneath it. */
  suspended?: boolean;
  /** Bumped by index.tsx when the FAB fires on another screen — the modal
   *  opens here because the devices/contacts data lives on the list. */
  newChatSignal?: number;
}

// Pin-slot key — the server's pinned_at (fall back to created_at for rows
// that predate the column) keeps a pinned chat in the slot it was pinned
// into; last_message_at must NOT participate or new messages reshuffle
// the pinned block.
const pinOrderMs = (c: Conversation): number =>
  (c.pinned_at ? Date.parse(c.pinned_at) : NaN) ||
  (c.created_at ? Date.parse(c.created_at) : NaN) ||
  0;

const sortConversations = (list: Conversation[]): Conversation[] =>
  list.slice().sort((a, b) => {
    const pinDiff = (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    if (a.is_pinned) return pinOrderMs(b) - pinOrderMs(a) || b.id - a.id;
    const ta = a.last_message_at ? new Date(a.last_message_at).getTime() : 0;
    const tb = b.last_message_at ? new Date(b.last_message_at).getTime() : 0;
    return tb - ta || b.id - a.id;
  });

// Cache-bucket key — must match what fetchConversations writes under, so the
// cold-start paint reads the same slot the last refresh stored.
const scopeCacheKey = (scope: string, q: string, deviceId: number | null) =>
  `${scope}|${q}|${deviceId ?? 'all'}`;

const DEFAULT_CONVS_CACHE_KEY = scopeCacheKey('chats', '', null);

type ConvTag = ChatListTag;
const EMPTY_TAGS: ConvTag[] = [];

/** Fields the row actually renders — used for structural sharing so a poll
 *  that changed nothing visible keeps the old object identity, letting the
 *  memoized row skip the re-render entirely. */
const convRowChanged = (a: Conversation, b: Conversation): boolean =>
  a.id !== b.id ||
  a.unread_count !== b.unread_count ||
  a.last_message_at !== b.last_message_at ||
  a.last_message !== b.last_message ||
  a.last_message_status !== b.last_message_status ||
  a.last_message_direction !== b.last_message_direction ||
  a.last_message_type !== b.last_message_type ||
  a.is_pinned !== b.is_pinned ||
  a.archived_at !== b.archived_at ||
  a.resolved_at !== b.resolved_at ||
  a.snoozed_until !== b.snoozed_until ||
  a.cleared_at !== b.cleared_at ||
  a.cleared_before !== b.cleared_before ||
  a.contact_name !== b.contact_name ||
  a.contact_phone !== b.contact_phone ||
  a.assigned_agent_id !== b.assigned_agent_id ||
  a.assigned_agent?.name !== b.assigned_agent?.name ||
  a.contact_avatar !== b.contact_avatar ||
  a.custom_avatar !== b.custom_avatar ||
  Boolean(a.typing) !== Boolean(b.typing) ||
  a.typing?.by !== b.typing?.by;

interface ConversationRowProps {
  item: Conversation;
  currentUserId?: number;
  isMuted: boolean;
  isFavorite: boolean;
  isMarkedUnread: boolean;
  listTags: ConvTag[];
  selectionMode: boolean;
  isSelected: boolean;
  dark: boolean;
  swipeLock: SharedValue<number>;
  buildSwipeActions: (item: Conversation) => {
    leftActions: ConvSwipeAction[];
    rightActions: ConvSwipeAction[];
  };
  onPress: (conv: Conversation) => void;
  onPressIn: (conv: Conversation) => void;
  onLongPress: (conv: Conversation) => void;
  onAvatarPress: (conv: Conversation) => void;
}

/** One chat-list row, memoized — the 6.5s silent poll only repaints rows
 *  whose underlying conversation object actually changed. */
const ConversationRow = React.memo<ConversationRowProps>(function ConversationRow(
  {
    item,
    currentUserId,
    isMuted,
    isFavorite,
    isMarkedUnread,
    listTags,
    selectionMode,
    isSelected,
    dark,
    swipeLock,
    buildSwipeActions,
    onPress,
    onPressIn,
    onLongPress,
    onAvatarPress,
  }
) {
    const { leftActions, rightActions } = useMemo(
      () => buildSwipeActions(item),
      [buildSwipeActions, item]
    );
    return (
      <SwipeableConversationRow
        // Edges are physical — in English the semantic groups mirror to the
        // opposite edge so the natural leftward pull reveals the same actions.
        leftActions={isRTL() ? leftActions : rightActions}
        rightActions={isRTL() ? rightActions : leftActions}
        disabled={selectionMode}
        swipeLock={swipeLock}
        dark={dark}
      >
        <ChatListItem
          conversation={item}
          currentUserId={currentUserId}
          isMuted={isMuted}
          isFavorite={isFavorite}
          isMarkedUnread={isMarkedUnread}
          listTags={listTags}
          selectionMode={selectionMode}
          isSelected={isSelected}
          dark={dark}
          onPress={() => onPress(item)}
          onPressIn={() => onPressIn(item)}
          onLongPress={() => onLongPress(item)}
          onAvatarPress={() => onAvatarPress(item)}
        />
      </SwipeableConversationRow>
    );
  }
);

export const ChatListScreen: React.FC<ChatListScreenProps> = ({
  activeConversationId,
  onOpenConversation,
  onOpenProfile,
  onOpenStats,
  onOpenStarred,
  onOpenCalls,
  onOpenStatuses,
  onOpenMediaLibrary,
  onOpenSellerBot,
  onOpenWaRegister,
  onOpenScheduled,
  onOpenManager,
  onOpenWaitingRoom,
  suspended = false,
  newChatSignal = 0,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const { user, token, refreshUser, isAdmin, isOwner } = useAuth();
  // «الوضع الداكن» — same pref the chat wallpaper reads; subscribed so a
  // settings flip restyles the list live, no remount.
  const darkMode = useDarkMode();
  const insets = useSafeAreaInsets();
  const isAgent = user?.crm_role === 'agent';

  const [conversations, setConversations] = useState<Conversation[]>(
    () => chatCache.getConversations(DEFAULT_CONVS_CACHE_KEY) || []
  );
  const conversationsRef = useRef<Conversation[]>(conversations);
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);
  const activeConvIdRef = useRef(activeConversationId);
  useEffect(() => {
    activeConvIdRef.current = activeConversationId;
  }, [activeConversationId]);
  const [chatLists, setChatLists] = useState<ChatList[]>(() => chatCache.getChatLists());
  const [initialLoading, setInitialLoading] = useState(
    () => !chatCache.getConversations(DEFAULT_CONVS_CACHE_KEY)
  );
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [msgResults, setMsgResults] = useState<StarredMessageItem[]>([]);
  const msgSearchSeq = useRef(0);
  const [selectedScope, setSelectedScope] = useState<FilterScope>('chats');
  // Device filter — null = «كل الأجهزة» like the web toolbar select.
  const [devices, setDevices] = useState<SessionDevice[]>([]);
  const [deviceFilter, setDeviceFilter] = useState<number | null>(null);
  const [devicePickerVisible, setDevicePickerVisible] = useState(false);
  const [activeTab, setActiveTab] = useState<BottomTabType>('chats');
  const [prefsTick, setPrefsTick] = useState(0);
  const [groupsInChats, setGroupsInChats] = useState(() => chatPrefs.isGroupsInChats());

  const [menuVisible, setMenuVisible] = useState(false);
  const [supportVisible, setSupportVisible] = useState(false);
  const [waitingCount, setWaitingCount] = useState(0);
  const [liveActiveChats, setLiveActiveChats] = useState<number | null>(null);
  const [newChatVisible, setNewChatVisible] = useState(false);
  const lastNewChatSignal = useRef(newChatSignal);
  useEffect(() => {
    if (newChatSignal !== lastNewChatSignal.current) {
      lastNewChatSignal.current = newChatSignal;
      setNewChatVisible(true);
    }
  }, [newChatSignal]);
  const [quickRepliesVisible, setQuickRepliesVisible] = useState(false);
  const [contextConvs, setContextConvs] = useState<Conversation[] | null>(null);
  const [snoozeConv, setSnoozeConv] = useState<Conversation | null>(null);
  const [notesConv, setNotesConv] = useState<Conversation | null>(null);
  const [transferConvId, setTransferConvId] = useState<number | null>(null);
  const [resolveConvId, setResolveConvId] = useState<number | null>(null);
  const [listModalState, setListModalState] = useState<{
    visible: boolean;
    convs: Conversation[];
    createOnly: boolean;
  }>({ visible: false, convs: [], createOnly: false });

  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [peekConv, setPeekConv] = useState<Conversation | null>(null);
  const [infoConv, setInfoConv] = useState<Conversation | null>(null);
  const [avatarViewer, setAvatarViewer] = useState<{ items: GalleryMediaItem[]; index: number } | null>(null);
  const [myChatsVisible, setMyChatsVisible] = useState(false);
  // Bumped after a successful snooze so the "my chats" sheet drops that row.
  const [snoozedSheetConvId, setSnoozedSheetConvId] = useState<number | null>(null);
  const canPermanentlyDelete = isOwner || isAdmin;

  const reqSeq = useRef(0);
  const permanentDeletePending = useRef(false);
  const suspendedRef = useRef(!!suspended);
  const dirtyWhileSuspendedRef = useRef(false);
  const lastFetchedAtRef = useRef(0);
  const lastOpenAtRef = useRef(0);

  // Owned by this screen and handed to each conversation row: a row that has
  // claimed a horizontal swipe blocks the container's filter-tab switch.
  const rowSwipeLock = useSharedValue(0);
  const tabSwipeStartX = useSharedValue(0);
  const tabSwipeStartY = useSharedValue(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
    }, 220);
    return () => clearTimeout(t);
  }, [searchQuery]);

  // WhatsApp-style global search: while the conversation filter runs on the
  // server via the `search` param, this parallel query finds matches inside
  // message bodies, media captions and file names.
  useEffect(() => {
    const q = debouncedSearch;
    // Bump the sequence on every change — an empty query simply never
    // renders msgResults, and stale async replies are discarded.
    const seq = ++msgSearchSeq.current;
    if (!q) return;
    let alive = true;
    chatService
      .searchMessages(q)
      .then((res) => {
        if (alive && seq === msgSearchSeq.current && res?.success) {
          setMsgResults(res.messages || []);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [debouncedSearch]);

  const loadChatLists = useCallback(async () => {
    try {
      const res = await chatService.getChatLists();
      if (res?.success && Array.isArray(res.lists)) {
        setChatLists(res.lists);
        chatCache.setChatLists(res.lists);
        const favList = res.lists.find((l) => l.name === FAVORITES_LIST_NAME);
        if (favList) {
          chatPrefs.syncFavoritesFromServer(favList.conversation_ids || []);
        }
      }
    } catch {}
  }, []);

  useEffect(() => {
    drafts.ensureLoaded();
    let alive = true;
    Promise.all([chatCache.hydrate(), chatPrefs.init()]).then(() => {
      if (!alive) return;
      const cached = chatCache.getConversations(DEFAULT_CONVS_CACHE_KEY);
      if (cached && cached.length > 0) {
        setConversations((prev) => (prev.length === 0 ? cached : prev));
        setInitialLoading(false);
        chatCache.prefetchConversations(cached.slice(0, 10).map((c) => c.id));
      }
      const cachedLists = chatCache.getChatLists();
      if (cachedLists.length > 0) {
        setChatLists((prev) => (prev.length === 0 ? cachedLists : prev));
      }
      setPrefsTick((n) => n + 1);
    });
    const unsub = chatPrefs.subscribe(() => {
      setPrefsTick((n) => n + 1);
      setGroupsInChats(chatPrefs.isGroupsInChats());
      // Groups-merged-into-chats hides the dedicated chip — drop back to the
      // chats tab if it was selected when the pref flipped on.
      setSelectedScope((prev) =>
        chatPrefs.isGroupsInChats() && prev === 'groups' ? 'chats' : prev
      );
    });
    Promise.resolve().then(() => {
      loadChatLists();
    });
    chatService
      .getDevices()
      .then((r) => {
        if (r?.success && Array.isArray(r.devices)) setDevices(r.devices);
      })
      .catch((e) => console.warn('devices load failed:', e));
    initNotifications().catch(() => {});
    prewarmMediaPermissions().catch(() => {});
    return () => {
      alive = false;
      unsub();
    };
  }, [loadChatLists]);

  const buildScopeCacheKey = useCallback(
    (scope: FilterScope, q: string, deviceId: number | null) =>
      scopeCacheKey(scope, q, deviceId),
    []
  );

  const fetchConversations = useCallback(
    async (mode: 'initial' | 'pull' | 'silent' = 'silent') => {
      if (mode === 'silent' && suspendedRef.current) {
        dirtyWhileSuspendedRef.current = true;
        return;
      }
      dirtyWhileSuspendedRef.current = false;
      lastFetchedAtRef.current = Date.now();
      const curSeq = ++reqSeq.current;
      const isCustomList = String(selectedScope).startsWith('list:');
      const isFavoritesScope = selectedScope === 'favorites';
      const backendScopeKey = isCustomList || isFavoritesScope ? 'all' : selectedScope;
      const cacheKey = buildScopeCacheKey(backendScopeKey as FilterScope, debouncedSearch, deviceFilter);

      if (mode === 'pull') {
        setRefreshing(true);
      } else if (mode === 'initial') {
        // Wait for the AsyncStorage snapshot to land in memory before
        // reading it — otherwise the cold start always misses the cache.
        await chatCache.hydrate();
        const cached = chatCache.getConversations(cacheKey);
        if (cached && cached.length > 0) {
          setConversations(cached);
          setInitialLoading(false);
        } else {
          setInitialLoading(true);
        }
      }

      try {
        const params: any = {
          scope: backendScopeKey,
          search: debouncedSearch || undefined,
          per_page: isCustomList || isFavoritesScope ? 100 : 60,
        };

        if (selectedScope === 'unread') {
          params.unread_only = true;
          delete params.scope;
        } else if (selectedScope === 'groups') {
          params.groups_only = true;
          delete params.scope;
        } else if (selectedScope === 'archived') {
          params.archived = true;
          delete params.scope;
        } else if (isCustomList || isFavoritesScope) {
          delete params.scope;
        }

        if (selectedScope === 'chats' && groupsInChats) {
          params.include_groups = true;
        }
        if (deviceFilter != null) {
          params.session_id = deviceFilter;
        }

        const res = await chatService.getConversations(params);
        if (curSeq === reqSeq.current && res.success && res.conversations) {
          const clearPurgeIds = Array.from(
            new Set([
              ...(res.cleared_conversation_ids || []),
              ...res.conversations
                .filter((conv) => chatCache.needsClearPurge(conv))
                .map((conv) => conv.id),
            ])
          );
          if (clearPurgeIds.length) {
            await purgeLocalConversations(clearPurgeIds);
            setSelectionMode(false);
            setSelectedIds(new Set());
            setContextConvs(null);
            setChatLists((prev) => {
              const idSet = new Set(clearPurgeIds);
              const next = prev.map((list) => ({
                ...list,
                conversation_ids: (list.conversation_ids || []).filter((id) => !idSet.has(id)),
              }));
              chatCache.setChatLists(next);
              return next;
            });
          }
          if (curSeq !== reqSeq.current) return;

          // Manager waiting-room counter — one tiny page-1 request rides each
          // refresh cycle; the banner only shows for owner/admin.
          if (!isAgent) {
            chatService.getConversations({
              scope: 'waiting',
              per_page: 1,
              include_groups: true,
              session_id: deviceFilter ?? undefined,
            })
              .then((w) => setWaitingCount(w.pagination?.total ?? 0))
              .catch(() => {});
          }
          if (isAgent) {
            // Live workload pill — the cached user object only refreshes on
            // cold start, so the header badge lies when assignments move.
            chatService.getConversations({ scope: 'mine', per_page: 1 })
              .then((m) => setLiveActiveChats(m.pagination?.total ?? 0))
              .catch(() => {});
          }
          chatCache.setConversations(cacheKey, res.conversations);
          // Mirror server-side mutes into chatPrefs — mutes made on another
          // device (or before a reinstall) show the icon via is_muted but
          // otherwise keep playing the in-app ding.
          chatPrefs.setServerMuted(res.conversations);
          if (!suspendedRef.current) {
            chatCache.prefetchConversations(res.conversations.slice(0, 4).map((c) => c.id));
          }

          setConversations((prev) => {
            // Structural sharing: keep the previous object for every row that
            // didn't visibly change so React.memo rows skip re-rendering on
            // the 6.5s silent poll — only the changed row(s) repaint.
            const prevById = new Map(prev.map((c) => [c.id, c]));
            let changed = prev.length !== res.conversations.length;
            const next = res.conversations.map((b, i) => {
              if (prev[i]?.id !== b.id) changed = true;
              const a = prevById.get(b.id);
              if (!a) {
                changed = true;
                return b;
              }
              if (convRowChanged(a, b)) {
                changed = true;
                return b;
              }
              return a;
            });
            return changed ? next : prev;
          });
        }
      } catch (err) {
        if (mode !== 'silent') {
          console.warn('Error fetching conversations:', err);
        }
      } finally {
        if (curSeq === reqSeq.current) {
          setInitialLoading(false);
          setRefreshing(false);
        }
      }
    },
    [selectedScope, debouncedSearch, buildScopeCacheKey, groupsInChats, isAgent, deviceFilter]
  );

  useEffect(() => {
    Promise.resolve().then(() => {
      fetchConversations('initial');
    });
  }, [fetchConversations]);

  // While an overlay screen covers the list, the 6.5s poll + prefetch churn
  // keeps the JS thread busy underneath it — pause it. Realtime patches
  // still land, so the list stays warm for the moment it is uncovered.
  useEffect(() => {
    const was = suspendedRef.current;
    suspendedRef.current = !!suspended;
    if (
      was &&
      !suspended &&
      (dirtyWhileSuspendedRef.current || Date.now() - lastFetchedAtRef.current > 4000)
    ) {
      fetchConversations('silent');
    }
  }, [suspended, fetchConversations]);

  // While realtime is connected the 6.5s silent poll is redundant — events
  // patch rows instantly — so it drops to a 30s reconciliation net. When the
  // socket drops, the fast cadence comes back.
  const rtStatusRef = useRef(realtime.getStatus());
  useEffect(
    () =>
      realtime.onStatus((s) => {
        rtStatusRef.current = s;
      }),
    []
  );

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      if (!suspendedRef.current) fetchConversations('silent');
      timer = setTimeout(tick, rtStatusRef.current === 'connected' ? 30_000 : 6_500);
    };
    timer = setTimeout(tick, rtStatusRef.current === 'connected' ? 30_000 : 6_500);
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [fetchConversations]);

  // Foreground return — the OS may have suspended socket+timers; pull a
  // fresh list immediately instead of resuming a stale view.
  useEffect(
    () =>
      appEvents.onForeground(() => {
        if (suspendedRef.current) {
          dirtyWhileSuspendedRef.current = true;
          return;
        }
        fetchConversations('silent');
        refreshUser();
      }),
    [fetchConversations, refreshUser]
  );

  // Live presence — the "متصل الآن" dot should flip the moment a stanza
  // lands, not on the next 6.5s poll.
  useEffect(() => {
    const off = realtime.on((ev) => {
      if (ev.type !== 'presence') return;
      const d = ev.data || {};
      if (!d.conversation_id) return;
      const patch = {
        presence: d.state,
        last_seen_at: d.last_seen_at ?? null,
      };
      setConversations((prev) =>
        prev.map((c) => (c.id === d.conversation_id ? { ...c, ...patch } : c))
      );
      chatCache.patchConversationEverywhere(d.conversation_id, patch);
    });
    return off;
  }, []);

  // Status rings on chat avatars + the الحالة tab dot — the sqlite
  // snapshot paints instantly; the silent refresh keeps them honest.
  // statusCache.save() publishes into the shared statusRings store.
  useEffect(() => {
    void statusCache.load();
    const refresh = () => {
      chatService
        .getStatuses()
        .then((res) => {
          if (res?.success) statusCache.save(res);
        })
        .catch(() => {});
    };
    refresh();
    const off = realtime.on((ev) => {
      if (ev.type === 'status.new' || ev.type === 'status.deleted' || ev.type === 'status.media') {
        refresh();
      }
    });
    return off;
  }, []);

  // Instant inbox updates — `message.new`/`message.status` land on the CRM
  // channel the moment they hit the backend, so rows update in place
  // instead of waiting for the silent poll. Structural events (transfer,
  // new/removed conversations) still go through one debounced refetch.
  useEffect(() => {
    let refetchTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefetch = () => {
      if (suspendedRef.current) {
        dirtyWhileSuspendedRef.current = true;
        return;
      }
      if (refetchTimer) clearTimeout(refetchTimer);
      refetchTimer = setTimeout(() => fetchConversations('silent'), 900);
    };

    const off = realtime.on((ev) => {
      const d = ev.data || {};
      if (ev.type === 'conversation.cleared') {
        const ids: number[] = Array.from(
          new Set<number>(
            (Array.isArray(d.conversation_ids) ? d.conversation_ids : [])
              .map((id: unknown) => Number(id))
              .filter((id: number) => Number.isFinite(id) && id > 0)
          )
        );
        if (!ids.length) return;

        reqSeq.current += 1;
        const idSet = new Set(ids);
        setConversations((prev) => prev.filter((conv) => !idSet.has(conv.id)));
        setSelectionMode(false);
        setSelectedIds(new Set());
        setContextConvs(null);
        setChatLists((prev) => {
          const next = prev.map((list) => ({
            ...list,
            conversation_ids: (list.conversation_ids || []).filter((id) => !idSet.has(id)),
          }));
          chatCache.setChatLists(next);
          return next;
        });
        void purgeLocalConversations(ids);
        scheduleRefetch();
        return;
      }
      if (ev.type === 'message.new') {
        if (!d.conversation_id) return;
        const patchConv = d.conversation;
        if (patchConv && chatCache.needsClearPurge(patchConv)) {
          void purgeLocalConversations([d.conversation_id]).then(() => {
            chatCache._persistConversationNow(patchConv);
            fetchConversations('silent');
          });
        }
        const found = conversationsRef.current.some((c) => c.id === d.conversation_id);
        setConversations((prev) => {
          if (!found) return prev;
          return sortConversations(
            prev.map((c) => {
              if (c.id !== d.conversation_id) return c;
              if (!patchConv) {
                // No snapshot — bump the preview from the message itself.
                const m = d.message || {};
                return {
                  ...c,
                  last_message: m.message ?? c.last_message,
                  last_message_type: m.message_type ?? c.last_message_type,
                  last_message_direction: m.direction ?? c.last_message_direction,
                  last_message_at: m.timestamp ?? c.last_message_at,
                  unread_count:
                    m.direction === 'incoming' && c.id !== activeConvIdRef.current
                      ? (c.unread_count || 0) + 1
                      : c.unread_count,
                };
              }
              return {
                ...c,
                ...patchConv,
                // The open room reports its own read state — don't flash an
                // unread badge on the chat the agent is staring at.
                unread_count:
                  c.id === activeConvIdRef.current
                    ? 0
                    : (patchConv.unread_count ?? c.unread_count),
              };
            })
          );
        });
        if (patchConv) {
          chatCache.patchConversationEverywhere(d.conversation_id, patchConv);
        }
        // Unknown conversation (brand-new chat, or one outside the loaded
        // page) → pull the real list; debounce absorbs history-sync bursts.
        if (!found) scheduleRefetch();
        return;
      }
      if (ev.type === 'message.status') {
        const items: { conversation_id?: number; conversation_last_status?: any }[] =
          Array.isArray(d.items) ? d.items : [];
        const convPatches = new Map<number, any>();
        for (const i of items) {
          if (i.conversation_id != null && i.conversation_last_status) {
            convPatches.set(i.conversation_id, i.conversation_last_status);
          }
        }
        if (!convPatches.size) return;
        setConversations((prev) =>
          prev.map((c) =>
            convPatches.has(c.id)
              ? { ...c, last_message_status: convPatches.get(c.id) }
              : c
          )
        );
        return;
      }
      if (
        ev.type === 'conversation.update' ||
        ev.type === 'conversation.transferred' ||
        ev.type === 'message.revoked' ||
        ev.type === 'message.deleted'
      ) {
        scheduleRefetch();
      }
    });
    return () => {
      off();
      if (refetchTimer) clearTimeout(refetchTimer);
    };
  }, [fetchConversations]);

  const displayedConversations = useMemo(() => {
    void prefsTick;
    let list = conversations;

    if (selectedScope === 'favorites') {
      const favSet = new Set(chatPrefs.getFavoriteIds());
      list = list.filter((c) => favSet.has(c.id) && !c.archived_at);
    } else if (String(selectedScope).startsWith('list:')) {
      const listId = Number(String(selectedScope).slice(5));
      const targetList = chatLists.find((l) => l.id === listId);
      const idSet = new Set(targetList?.conversation_ids || []);
      list = list.filter((c) => idSet.has(c.id) && !c.archived_at);
    }

    const q = searchQuery.trim().toLowerCase();
    if (q && q !== debouncedSearch.toLowerCase()) {
      list = list.filter(
        (c) =>
          (c.contact_name || '').toLowerCase().includes(q) ||
          (c.contact_phone || '').includes(q) ||
          (c.contact_username || '').toLowerCase().includes(q) ||
          (c.last_message || '').toLowerCase().includes(q)
      );
    }

    return list;
  }, [conversations, selectedScope, chatLists, searchQuery, debouncedSearch, prefsTick]);

  const listTagsByConvId = useMemo(() => {
    const map = new Map<number, { name: string; color?: string | null }[]>();
    for (const l of chatLists) {
      if (l.name === FAVORITES_LIST_NAME) continue;
      for (const cid of l.conversation_ids || []) {
        const arr = map.get(cid) || [];
        arr.push({ name: l.name, color: l.color });
        map.set(cid, arr);
      }
    }
    return map;
  }, [chatLists]);

  const unreadCount = useMemo(() => {
    void prefsTick;
    return conversations.reduce(
      (acc, c) =>
        acc + ((c.unread_count || 0) > 0 || !!c.marked_unread || chatPrefs.isMarkedUnread(c.id) ? 1 : 0),
      0
    );
  }, [conversations, prefsTick]);

  const totalUnreadMessages = useMemo(() => {
    void prefsTick;
    return conversations.reduce(
      (acc, c) =>
        acc + (c.unread_count || (chatPrefs.isMarkedUnread(c.id) || !!c.marked_unread ? 1 : 0)),
      0
    );
  }, [conversations, prefsTick]);

  const favoritesCount = useMemo(() => {
    void prefsTick;
    return chatPrefs.getFavoriteIds().length;
  }, [prefsTick]);

  // App-icon badge mirrors the total unread count — respects the settings
  // toggle (chatPrefs.appBadge); when off we force the badge to 0.
  useEffect(() => {
    Notifications.setBadgeCountAsync(
      chatPrefs.isAppBadgeEnabled() ? totalUnreadMessages : 0
    ).catch(() => {});
  }, [totalUnreadMessages, prefsTick]);

  const handleTogglePin = useCallback(async (conv: Conversation) => {
    const nextPinned = !conv.is_pinned;
    const nextPinAt = nextPinned ? new Date().toISOString() : null;
    setConversations((prev) =>
      sortConversations(
        prev.map((c) =>
          c.id === conv.id ? { ...c, is_pinned: nextPinned, pinned_at: nextPinAt } : c
        )
      )
    );
    chatCache.patchConversationEverywhere(conv.id, { is_pinned: nextPinned, pinned_at: nextPinAt });
    try {
      await chatService.pinConversation(conv.id, nextPinned);
    } catch {
      fetchConversations('silent');
    }
  }, [fetchConversations]);

  const handleToggleArchive = useCallback(async (conv: Conversation) => {
    const nextArchived = !conv.archived_at;
    const nextAt = nextArchived ? new Date().toISOString() : null;
    setConversations((prev) => {
      const inArchiveTab = selectedScope === 'archived';
      if ((nextArchived && !inArchiveTab) || (!nextArchived && inArchiveTab)) {
        return prev.filter((c) => c.id !== conv.id);
      }
      return prev.map((c) => (c.id === conv.id ? { ...c, archived_at: nextAt } : c));
    });
    chatCache.patchConversationEverywhere(conv.id, { archived_at: nextAt });
    try {
      await chatService.archiveConversation(conv.id, nextArchived);
    } catch {
      fetchConversations('silent');
    }
  }, [selectedScope, fetchConversations]);

  const handleMute = useCallback((conv: Conversation, duration: number | 'forever' | null) => {
    // Local first (instant badge + foreground ding), then mirror to the
    // backend so pushes go silent too — fire-and-forget, mute must never
    // break on a flaky network.
    if (duration === null) {
      chatPrefs.unmute(conv.id, conv.contact_jid);
      chatService.muteConversation(conv.id, false).catch(() => {});
    } else {
      chatPrefs.mute(conv.id, duration, conv.contact_jid);
      const until = duration === 'forever' ? null : new Date(Date.now() + duration).toISOString();
      chatService.muteConversation(conv.id, true, until).catch(() => {});
    }
  }, []);

  // Local mute (same-device, instant) OR the server-side mirror (mute set
  // on another device / survived reinstalls) — either one silences + badges.
  // The jid key covers session/LID twin rows of the same chat.
  const isConvMuted = useCallback((item: Conversation) =>
    chatPrefs.isMuted(item.id, item.contact_jid) || !!item.is_muted, []);

  const handleToggleFavorite = useCallback(async (conv: Conversation) => {
    const nextFav = !chatPrefs.isFavorite(conv.id);
    chatPrefs.setFavoriteLocal(conv.id, nextFav);

    try {
      const favList = chatLists.find((l) => l.name === FAVORITES_LIST_NAME);
      if (nextFav) {
        const res = await chatService.saveChatList({
          id: favList?.id,
          name: FAVORITES_LIST_NAME,
          conversation_ids: [conv.id],
        });
        if (res?.success) {
          await loadChatLists();
        }
      } else if (favList) {
        await chatService.removeChatListMembers(favList.id, [conv.id]);
        await loadChatLists();
      }
    } catch {}
  }, [chatLists, loadChatLists]);

  const handleToggleUnread = useCallback((conv: Conversation) => {
    const cur = chatPrefs.isMarkedUnread(conv.id) || !!conv.marked_unread;
    const next = !cur;
    chatPrefs.setMarkedUnread(conv.id, next);
    // Persist server-side too — the unread filter is a server query, so a
    // local-only flag never appeared in "غير مقروءة" (and didn't sync
    // across devices). Fire-and-forget like mutes; local flag stays the
    // instant/offline path.
    chatService.markConversationUnread(conv.id, next).catch(() => {});
    setConversations((prev) =>
      prev.map((c) => (c.id === conv.id ? { ...c, marked_unread: next ? 1 : 0 } : c))
    );
    chatCache.patchConversationEverywhere(conv.id, { marked_unread: next ? 1 : 0 });
  }, []);

  // Batch patch every touched conv in ONE render pass + one cache sweep —
  // multi-select actions must not re-render per chat (fluidity rule).
  const patchConvs = useCallback((ids: number[], patch: Partial<Conversation>) => {
    const idSet = new Set(ids);
    setConversations((prev) => prev.map((c) => (idSet.has(c.id) ? { ...c, ...patch } : c)));
    for (const id of ids) chatCache.patchConversationEverywhere(id, patch);
  }, []);

  const clearSelection = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, []);

  const handlePermanentlyDelete = useCallback(
    (convs: Conversation[]) => {
      if (!canPermanentlyDelete || !convs.length || permanentDeletePending.current) return;
      const requestedIds = convs.map((conv) => conv.id);
      const count = requestedIds.length;
      const description =
        count === 1
          ? t('المحادثة ورسائلها ستختفي نهائيًا من التطبيق عند كل أعضاء الفريق. لن تُحذف من قاعدة البيانات، ولن يمكن استرجاعها من التطبيق.')
          : tf('سيتم إخفاء {} محادثات ورسائلها نهائيًا عن كل أعضاء الفريق. ستبقى في قاعدة البيانات ولا يمكن استرجاعها من التطبيق.', count);

      Alert.alert(t('حذف نهائي من التطبيق'), description, [
        { text: t('إلغاء'), style: 'cancel' },
        {
          text: t('حذف نهائيًا'),
          style: 'destructive',
          onPress: () => {
            if (permanentDeletePending.current) return;
            permanentDeletePending.current = true;
            void (async () => {
              try {
                const res = await chatService.permanentlyDeleteConversations(requestedIds);
                if (!res?.success) {
                  throw new Error(res?.message || t('تعذر حذف المحادثة'));
                }
                const removedIds = Array.from(
                  new Set((res.conversation_ids?.length ? res.conversation_ids : requestedIds).map(Number))
                );
                const removedSet = new Set(removedIds);

                reqSeq.current += 1;
                conversationsRef.current = conversationsRef.current.filter(
                  (conv) => !removedSet.has(conv.id)
                );
                setConversations((prev) => prev.filter((conv) => !removedSet.has(conv.id)));
                setSelectionMode(false);
                setSelectedIds(new Set());
                setContextConvs(null);
                setChatLists((prev) => {
                  const next = prev.map((list) => ({
                    ...list,
                    conversation_ids: (list.conversation_ids || []).filter(
                      (id) => !removedSet.has(id)
                    ),
                  }));
                  chatCache.setChatLists(next);
                  return next;
                });

                await purgeLocalConversations(removedIds);
                await loadChatLists();
                fetchConversations('silent');
              } catch (err: any) {
                Alert.alert(
                  t('خطأ'),
                  err?.response?.data?.message || err?.message || t('تعذر حذف المحادثة')
                );
              } finally {
                permanentDeletePending.current = false;
              }
            })();
          },
        },
      ]);
    },
    [canPermanentlyDelete, loadChatLists, fetchConversations]
  );

  // «تميّز بصورة» — one picked image replaces the avatar of EVERY selected
  // chat for me only; the backend normalizes once and shares the file.
  const handlePickCustomAvatar = useCallback(
    async (convs: Conversation[]) => {
      try {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          Alert.alert(t('الإذن مطلوب'), t('اسمح للتطبيق بالوصول للصور لاختيار صورة التمييز'));
          return;
        }
        const result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.85,
        });
        if (result.canceled || !result.assets?.[0]?.uri) return;
        const asset = result.assets[0];
        const res = await chatService.setConversationsAvatar(
          convs.map((c) => c.id),
          {
            uri: asset.uri,
            name: asset.fileName || 'avatar.jpg',
            mimeType: asset.mimeType || 'image/jpeg',
          }
        );
        const path = res?.custom_avatar || `local-${Date.now()}`;
        patchConvs(convs.map((c) => c.id), { custom_avatar: path });
        clearSelection();
      } catch (err: any) {
        Alert.alert(t('خطأ'), err?.response?.data?.message || t('تعذر تعيين صورة التمييز'));
      }
    },
    [patchConvs, clearSelection]
  );

  const handleRemoveCustomAvatar = useCallback(
    (convs: Conversation[]) => {
      const ids = convs.map((c) => c.id);
      patchConvs(ids, { custom_avatar: null });
      clearSelection();
      chatService.removeConversationsAvatar(ids).catch(() => {
        fetchConversations('silent');
      });
    },
    [patchConvs, clearSelection, fetchConversations]
  );

  // Bulk pin — when any selected chat is unpinned, pin them all; only unpin
  // when every one is already pinned (WhatsApp's all-or-nothing toggle).
  const handleBulkPin = useCallback(
    async (convs: Conversation[]) => {
      const next = !convs.every((c) => c.is_pinned);
      const pinAt = next ? new Date().toISOString() : null;
      const idSet = new Set(convs.map((c) => c.id));
      setConversations((prev) =>
        sortConversations(
          prev.map((c) => (idSet.has(c.id) ? { ...c, is_pinned: next, pinned_at: pinAt } : c))
        )
      );
      for (const id of idSet) {
        chatCache.patchConversationEverywhere(id, { is_pinned: next, pinned_at: pinAt });
      }
      clearSelection();
      try {
        await Promise.all(convs.map((c) => chatService.pinConversation(c.id, next)));
      } catch {
        fetchConversations('silent');
      }
    },
    [clearSelection, fetchConversations]
  );

  const handleBulkArchive = useCallback(
    async (convs: Conversation[]) => {
      const next = !convs.every((c) => c.archived_at);
      const at = next ? new Date().toISOString() : null;
      const targets = convs.filter((c) => Boolean(c.archived_at) !== next);
      const idSet = new Set(targets.map((c) => c.id));
      const inArchiveTab = selectedScope === 'archived';
      setConversations((prev) => {
        if ((next && !inArchiveTab) || (!next && inArchiveTab)) {
          return prev.filter((c) => !idSet.has(c.id));
        }
        return prev.map((c) => (idSet.has(c.id) ? { ...c, archived_at: at } : c));
      });
      for (const id of idSet) chatCache.patchConversationEverywhere(id, { archived_at: at });
      clearSelection();
      try {
        await Promise.all(targets.map((c) => chatService.archiveConversation(c.id, next)));
      } catch {
        fetchConversations('silent');
      }
    },
    [selectedScope, clearSelection, fetchConversations]
  );

  const handleBulkMute = useCallback(
    (convs: Conversation[], duration: number | 'forever' | null) => {
      for (const conv of convs) {
        if (duration === null) chatPrefs.unmute(conv.id, conv.contact_jid);
        else chatPrefs.mute(conv.id, duration, conv.contact_jid);
      }
      const until =
        duration !== null && duration !== 'forever'
          ? new Date(Date.now() + duration).toISOString()
          : null;
      void Promise.all(
        convs.map((c) => chatService.muteConversation(c.id, duration !== null, until))
      ).catch(() => {});
      clearSelection();
    },
    [clearSelection]
  );

  const handleBulkFavorite = useCallback(
    async (convs: Conversation[]) => {
      const next = !convs.every((c) => chatPrefs.isFavorite(c.id));
      for (const c of convs) chatPrefs.setFavoriteLocal(c.id, next);
      clearSelection();
      const favList = chatLists.find((l) => l.name === FAVORITES_LIST_NAME);
      try {
        if (next) {
          const res = await chatService.saveChatList({
            id: favList?.id,
            name: FAVORITES_LIST_NAME,
            conversation_ids: convs.map((c) => c.id),
          });
          if (res?.success) await loadChatLists();
        } else if (favList) {
          await chatService.removeChatListMembers(favList.id, convs.map((c) => c.id));
          await loadChatLists();
        }
      } catch {}
    },
    [chatLists, loadChatLists, clearSelection]
  );

  const handleBulkUnread = useCallback(
    (convs: Conversation[]) => {
      const next = !convs.every((c) => chatPrefs.isMarkedUnread(c.id) || !!c.marked_unread);
      for (const c of convs) chatPrefs.setMarkedUnread(c.id, next);
      patchConvs(convs.map((c) => c.id), { marked_unread: next ? 1 : 0 });
      void Promise.all(
        convs.map((c) => chatService.markConversationUnread(c.id, next))
      ).catch(() => {});
      clearSelection();
    },
    [patchConvs, clearSelection]
  );

  // Snooze — the server hides the chat from every normal scope until the
  // timer expires; mirror that locally instead of waiting for the poll.
  const handleSnooze = useCallback(
    async (conv: Conversation, minutes: number | null) => {
      try {
        if (minutes === null) {
          await chatService.unsnoozeConversation(conv.id);
          const patch = { snoozed_until: null, snoozed_by: null };
          setConversations((prev) =>
            prev.map((c) => (c.id === conv.id ? { ...c, ...patch } : c))
          );
          chatCache.patchConversationEverywhere(conv.id, patch);
        } else {
          const res = await chatService.snoozeConversation(conv.id, { minutes });
          const until =
            res?.snoozed_until || new Date(Date.now() + minutes * 60000).toISOString();
          chatCache.patchConversationEverywhere(conv.id, { snoozed_until: until });
          setConversations((prev) =>
            selectedScope === 'snoozed'
              ? prev.map((c) => (c.id === conv.id ? { ...c, snoozed_until: until } : c))
              : prev.filter((c) => c.id !== conv.id)
          );
          setSnoozedSheetConvId(conv.id);
        }
      } catch (err: any) {
        Alert.alert(t('تنبيه'), err?.response?.data?.message || t('تعذر تأجيل المحادثة'));
        fetchConversations('silent');
      }
    },
    [selectedScope, fetchConversations]
  );

  const handleClaimToMine = useCallback(async (conv: Conversation) => {
    try {
      const res = await chatService.claimConversation(conv.id);
      if (res?.success) {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conv.id
              ? {
                  ...c,
                  assigned_agent_id: user?.id,
                  assigned_agent: user ? { id: user.id, name: user.name } : c.assigned_agent,
                }
              : c
          )
        );
      }
    } catch (err: any) {
      Alert.alert(t('تنبيه'), err?.response?.data?.message || t('تعذر استلام المحادثة'));
    }
  }, [user]);

  const handleToggleListMember = useCallback(
    async (list: ChatList, convIds: number[], shouldBeMember: boolean) => {
      try {
        if (shouldBeMember) {
          await chatService.saveChatList({
            id: list.id,
            name: list.name,
            conversation_ids: convIds,
          });
        } else {
          await chatService.removeChatListMembers(list.id, convIds);
        }
        await loadChatLists();
      } catch {
        Alert.alert(t('خطأ'), t('تعذر تحديث القائمة حالياً'));
      }
    },
    [loadChatLists]
  );

  const handleCreateList = useCallback(
    async (name: string, convIds: number[], color?: string | null) => {
      try {
        const res = await chatService.saveChatList({
          name,
          color,
          conversation_ids: convIds,
        });
        if (res?.success && res.list) {
          await loadChatLists();
          setSelectionMode(false);
          setSelectedIds(new Set());
          if (convIds.length > 0) {
            setSelectedScope(`list:${res.list.id}`);
          }
        }
      } catch {
        Alert.alert(t('خطأ'), t('تعذر إنشاء القائمة'));
      }
    },
    [loadChatLists]
  );

  const handleSetListColor = useCallback(
    async (list: ChatList, color: string | null) => {
      try {
        await chatService.saveChatList({ id: list.id, name: list.name, color });
        await loadChatLists();
      } catch {
        Alert.alert(t('خطأ'), t('تعذر تحديث لون القائمة'));
      }
    },
    [loadChatLists]
  );

  const handleDeleteList = useCallback(
    async (list: ChatList) => {
      try {
        await chatService.deleteChatList(list.id);
        await loadChatLists();
        if (selectedScope === `list:${list.id}`) {
          setSelectedScope('chats');
        }
      } catch {
        Alert.alert(t('خطأ'), t('تعذر حذف القائمة'));
      }
    },
    [loadChatLists, selectedScope]
  );

  const handleLongPressItem = useCallback((conv: Conversation) => {
    try {
      Vibration.vibrate(14);
    } catch {}
    // Long-press always toggles selection — the actions menu is reached
    // through the ⋮ overflow in the selection bar, same as message select.
    if (selectionMode) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(conv.id)) next.delete(conv.id);
        else next.add(conv.id);
        if (next.size === 0) setSelectionMode(false);
        return next;
      });
      return;
    }
    setSelectionMode(true);
    setSelectedIds(new Set([conv.id]));
  }, [selectionMode]);

  const handlePressItem = useCallback(
    (conv: Conversation) => {
      if (selectionMode) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(conv.id)) next.delete(conv.id);
          else next.add(conv.id);
          if (next.size === 0) setSelectionMode(false);
          return next;
        });
        return;
      }
      if (suspendedRef.current) return;
      const now = Date.now();
      if (now - lastOpenAtRef.current < 350) return;
      lastOpenAtRef.current = now;
      if (chatPrefs.isMarkedUnread(conv.id) || conv.marked_unread) {
        chatPrefs.setMarkedUnread(conv.id, false);
        // Server clears the mark itself on the messages fetch (per-user);
        // patch locally so the row + cache stop showing the flag now.
        setConversations((prev) =>
          prev.map((c) => (c.id === conv.id ? { ...c, marked_unread: 0 } : c))
        );
        chatCache.patchConversationEverywhere(conv.id, { marked_unread: 0 });
      }
      if (conv.unread_count > 0) {
        setConversations((prev) =>
          prev.map((c) => (c.id === conv.id ? { ...c, unread_count: 0 } : c))
        );
        chatCache.patchConversationEverywhere(conv.id, { unread_count: 0 });
      }
      onOpenConversation(conv);
    },
    [selectionMode, onOpenConversation]
  );

  const handleEnterSelectMode = useCallback((conv: Conversation) => {
    setSelectionMode(true);
    setSelectedIds(new Set([conv.id]));
  }, []);

  const selectedConversations = useMemo(
    () => conversations.filter((c) => selectedIds.has(c.id)),
    [conversations, selectedIds]
  );

  const allSelPinned = useMemo(
    () => selectedConversations.length > 0 && selectedConversations.every((c) => c.is_pinned),
    [selectedConversations]
  );
  const allSelArchived = useMemo(
    () => selectedConversations.length > 0 && selectedConversations.every((c) => c.archived_at),
    [selectedConversations]
  );

  // Same chip order the FilterBar renders — needed to resolve which scope a
  // horizontal swipe lands on.
  const scopeOrder = useMemo(
    () =>
      buildFilterItems({
        unreadCount,
        favoritesCount,
        chatLists,
        isAgent,
        hideGroups: groupsInChats,
      }).map((f) => f.id),
    [unreadCount, favoritesCount, chatLists, isAgent, groupsInChats]
  );

  const stepScope = useCallback(
    (dir: 1 | -1) => {
      try {
        Vibration.vibrate(10);
      } catch {}
      setSelectedScope((prev) => {
        const idx = scopeOrder.indexOf(prev);
        if (idx === -1) return prev;
        return scopeOrder[idx + dir] ?? prev;
      });
    },
    [scopeOrder]
  );

  // Tab-switch swipe. Manually activated so it loses every conflict it should:
  // a claimed row swipe (rowSwipeLock) and any vertically-dominant scroll.
  const chipSwipeSign: 1 | -1 = isRTL() ? 1 : -1;
  const tabSwipeGesture = Gesture.Pan()
    .enabled(!selectionMode)
    .manualActivation(true)
    .onTouchesDown((e) => {
      'worklet';
      const t = e.allTouches[0];
      if (t) {
        tabSwipeStartX.value = t.absoluteX;
        tabSwipeStartY.value = t.absoluteY;
      }
    })
    .onTouchesMove((e, state) => {
      'worklet';
      const t = e.allTouches[0];
      if (!t) return;
      const dx = t.absoluteX - tabSwipeStartX.value;
      const dy = t.absoluteY - tabSwipeStartY.value;
      // Two fingers never hit a row swipe (rows are single-pointer), so the
      // tab switch activates immediately — it works even over a full list.
      if (e.numberOfTouches >= 2) {
        if (Math.abs(dy) > 20 && Math.abs(dy) > Math.abs(dx)) {
          state.fail();
          return;
        }
        if (Math.abs(dx) > 40) state.activate();
        return;
      }
      if (rowSwipeLock.value) {
        state.fail();
        return;
      }
      if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx) * 1.1) {
        state.fail();
        return;
      }
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        state.activate();
      }
    })
    .onEnd((e) => {
      'worklet';
      // Chips follow the visual order (row-reverse in ar, row in en) — a
      // drag toward the next chip advances the scope in both languages.
      if (e.translationX < -24) runOnJS(stepScope)(chipSwipeSign);
      else if (e.translationX > 24) runOnJS(stepScope)(chipSwipeSign === 1 ? -1 : 1);
    });

  // Row swipe shortcuts — the same rules the long-press context menu uses.
  const buildSwipeActions = useCallback(
    (item: Conversation): { leftActions: ConvSwipeAction[]; rightActions: ConvSwipeAction[] } => {
      const isGroup = Boolean(item.is_group);
      const heldByMe = Boolean(user?.id && item.assigned_agent_id === user.id);
      const canClaim = Boolean(isAgent && !item.assigned_agent_id && !isGroup);
      const canResolve = Boolean(!isGroup && (!isAgent || heldByMe));

      const rightActions: ConvSwipeAction[] = [];
      if (canResolve) {
        rightActions.push({
          key: 'resolve',
          label: t('إنهاء'),
          icon: 'check-circle-outline',
          iconSet: 'mci',
          color: '#FFFFFF',
          bg: '#059669',
          onPress: () => setResolveConvId(item.id),
        });
      } else if (canClaim) {
        rightActions.push({
          key: 'claim',
          label: t('استلام'),
          icon: 'hand-back-right-outline',
          iconSet: 'mci',
          color: '#FFFFFF',
          bg: '#00A884',
          onPress: () => handleClaimToMine(item),
        });
      } else if (!isAgent) {
        rightActions.push({
          key: 'archive',
          label: item.archived_at ? t('إلغاء الأرشفة') : t('أرشفة'),
          icon: item.archived_at ? 'archive-arrow-up-outline' : 'archive-arrow-down-outline',
          iconSet: 'mci',
          color: '#FFFFFF',
          bg: '#2563EB',
          onPress: () => handleToggleArchive(item),
        });
      } else {
        rightActions.push({
          key: 'more',
          label: t('المزيد'),
          icon: 'dots-horizontal',
          iconSet: 'mci',
          color: '#FFFFFF',
          bg: '#54656F',
          onPress: () => setContextConvs([item]),
        });
      }
      rightActions.push({
        key: 'snooze',
        label: t('تأجيل'),
        icon: 'alarm-snooze',
        iconSet: 'mci',
        color: '#FFFFFF',
        bg: '#6366F1',
        onPress: () => setSnoozeConv(item),
      });

      const muted = isConvMuted(item);
      const markedUnread = chatPrefs.isMarkedUnread(item.id) || !!item.marked_unread;
      const leftActions: ConvSwipeAction[] = [
        {
          key: 'pin',
          label: item.is_pinned ? t('إلغاء تثبيت') : t('تثبيت'),
          icon: item.is_pinned ? 'pin-off-outline' : 'pin-outline',
          iconSet: 'mci',
          color: '#FFFFFF',
          bg: '#0D9488',
          onPress: () => handleTogglePin(item),
        },
      ];
      if ((item.unread_count || 0) === 0) {
        leftActions.push({
          key: 'unread',
          label: markedUnread ? t('كمقروءة') : t('غير مقروءة'),
          icon: markedUnread ? 'email-open-outline' : 'email-mark-as-unread',
          iconSet: 'mci',
          color: '#FFFFFF',
          bg: '#54656F',
          onPress: () => handleToggleUnread(item),
        });
      } else {
        leftActions.push({
          key: 'mute',
          label: muted ? t('إلغاء الكتم') : t('كتم'),
          icon: muted ? 'bell-ring-outline' : 'bell-off-outline',
          iconSet: 'mci',
          color: '#FFFFFF',
          bg: '#D97706',
          onPress: () => handleMute(item, muted ? null : 'forever'),
        });
      }
      return { leftActions, rightActions };
    },
    [user, isAgent, handleClaimToMine, handleToggleArchive, handleTogglePin, handleToggleUnread, handleMute, isConvMuted]
  );

  const handleBottomTabPress = useCallback(
    (tab: BottomTabType) => {
      // Only 'chats' owns the highlighted state on THIS screen — every other
      // tab pushes a different screen on top, so leaving its icon lit would
      // show it as active when the user comes back to the list.
      if (tab === 'chats') {
        setActiveTab('chats');
      } else if (tab === 'starred') {
        onOpenStarred?.();
      } else if (tab === 'statuses') {
        onOpenStatuses?.();
      } else if (tab === 'settings') {
        onOpenProfile();
      }
    },
    [onOpenStarred, onOpenStatuses, onOpenProfile]
  );

  const handleBottomTabLongPress = useCallback(
    (tab: BottomTabType) => {
      try {
        Vibration.vibrate(12);
      } catch {}
      if (tab === 'chats') {
        // Shortcut: jump straight into the first unread conversation in the
        // current scope — the most common "get me back to work" action.
        const firstUnread = displayedConversations.find(
          (c) => (c.unread_count || 0) > 0 || !!c.marked_unread || chatPrefs.isMarkedUnread(c.id)
        );
        if (firstUnread) handlePressItem(firstUnread);
      } else if (tab === 'starred') {
        onOpenStarred?.();
      }
    },
    [displayedConversations, handlePressItem, onOpenStarred]
  );

  const noopPrefetch = useCallback(() => {}, []);

  const renderItem = useCallback(
    ({ item }: { item: Conversation }) => (
      <ConversationRow
        item={item}
        currentUserId={user?.id}
        isMuted={isConvMuted(item)}
        isFavorite={chatPrefs.isFavorite(item.id)}
        isMarkedUnread={chatPrefs.isMarkedUnread(item.id) || !!item.marked_unread}
        listTags={listTagsByConvId.get(item.id) || EMPTY_TAGS}
        selectionMode={selectionMode}
        isSelected={selectedIds.has(item.id)}
        dark={darkMode}
        swipeLock={rowSwipeLock}
        buildSwipeActions={buildSwipeActions}
        onPress={handlePressItem}
        onPressIn={noopPrefetch}
        onLongPress={handleLongPressItem}
        onAvatarPress={setPeekConv}
      />
    ),
    [
      user?.id,
      listTagsByConvId,
      selectionMode,
      selectedIds,
      handlePressItem,
      noopPrefetch,
      handleLongPressItem,
      buildSwipeActions,
      rowSwipeLock,
      isConvMuted,
      darkMode,
    ]
  );

  const highlightQuery = useCallback((text: string, q: string): React.ReactNode => {
    const needle = q.toLowerCase();
    if (!needle) return text;
    const lower = text.toLowerCase();
    const parts: React.ReactNode[] = [];
    let i = 0;
    while (i < text.length) {
      const idx = lower.indexOf(needle, i);
      if (idx === -1) {
        parts.push(text.slice(i));
        break;
      }
      if (idx > i) parts.push(text.slice(i, idx));
      parts.push(
        <Text key={`h-${idx}`} style={dirStyles(baseStyles).msgHit}>
          {text.slice(idx, idx + needle.length)}
        </Text>
      );
      i = idx + needle.length;
    }
    return parts;
  }, []);

  const msgResultTime = useCallback((iso?: string | null): string => {
    if (!iso) return '';
    try {
      const date = new Date(iso);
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
  }, []);

  const renderMessageResult = useCallback(
    (item: StarredMessageItem) => {
      const conv = item.conversation;
      if (!conv) return null;
      const title =
        conv.contact_name ||
        (conv.contact_username ? `@${conv.contact_username}` : null) ||
        (conv.contact_phone ? `+${conv.contact_phone}` : t('عميل'));
      const typeLabel =
        item.message_type === 'image'
          ? { icon: 'image-outline' as const, label: t('صورة') }
          : item.message_type === 'video'
            ? { icon: 'videocam-outline' as const, label: t('فيديو') }
            : item.message_type === 'audio' || item.message_type === 'voice'
              ? { icon: 'mic-outline' as const, label: t('رسالة صوتية') }
              : item.message_type === 'document'
                ? { icon: 'document-outline' as const, label: t('مستند') }
                : item.message_type === 'sticker'
                  ? { icon: 'happy-outline' as const, label: t('ملصق') }
                  : null;
      const body = (item.message || '').trim();
      const isPlaceholder = !!typeLabel && /^\[.+\]$/.test(body);
      const text = isPlaceholder
        ? (item.media_caption || '').trim() || typeLabel!.label
        : body || (item.media_caption || '').trim() || t('رسالة');

      return (
        <TouchableOpacity
          key={`msg-${item.id}`}
          style={dirStyles(baseStyles).msgRow}
          activeOpacity={0.65}
          onPress={() => onOpenConversation(conv, item.id)}
        >
          <ChatAvatar conversation={conv} title={title} size={46} />
          <View style={[dirStyles(baseStyles).msgRowBody, darkMode && dirStyles(baseDl).msgRowBody]}>
            <View style={dirStyles(baseStyles).msgRowTop}>
              <Text style={[dirStyles(baseStyles).msgRowTitle, darkMode && dirStyles(baseDl).msgRowTitle]} numberOfLines={1}>
                {title}
              </Text>
              <Text style={[dirStyles(baseStyles).msgRowTime, darkMode && dirStyles(baseDl).msgRowTime]}>{msgResultTime(item.timestamp)}</Text>
            </View>
            <View style={dirStyles(baseStyles).msgRowPreview}>
              {typeLabel ? (
                <Ionicons
                  name={typeLabel.icon}
                  size={14}
                  color={darkMode ? ChatDark.meta : '#8696A0'}
                  style={isRTL() ? { marginLeft: 3 } : { marginRight: 3 }}
                />
              ) : null}
              {item.direction === 'outgoing' ? (
                <Ionicons
                  name="checkmark-done"
                  size={14}
                  color={darkMode ? ChatDark.meta : '#8696A0'}
                  style={isRTL() ? { marginLeft: 3 } : { marginRight: 3 }}
                />
              ) : null}
              <Text style={[dirStyles(baseStyles).msgRowText, darkMode && dirStyles(baseDl).msgRowText]} numberOfLines={2}>
                {highlightQuery(text, debouncedSearch)}
              </Text>
            </View>
          </View>
        </TouchableOpacity>
      );
    },
    [onOpenConversation, debouncedSearch, highlightQuery, msgResultTime, darkMode,]
  );

  const peekTitle = peekConv
    ? peekConv.contact_name ||
      (peekConv.contact_username ? `@${peekConv.contact_username}` : null) ||
      (peekConv.contact_phone ? `+${peekConv.contact_phone}` : t('عميل'))
    : '';

  const handleExpandAvatar = useCallback(() => {
    if (!peekConv || !token) return;
    const uri = avatarSrc(peekConv, token);
    if (!uri) return;
    setAvatarViewer({
      items: [
        {
          id: `avatar-${peekConv.id}`,
          uri,
          downloadUri: avatarSrc(peekConv, token, true),
          kind: 'image',
          senderName: peekTitle,
        },
      ],
      index: 0,
    });
  }, [peekConv, token, peekTitle]);

  const handleInfoViewMedia = useCallback(
    (m: Message) => {
      const uri = mediaSrc(m, token);
      if (!uri) return;
      setAvatarViewer({
        items: [
          {
            id: m.id,
            uri,
            downloadUri: uri,
            kind: m.message_type === 'video' ? 'video' : 'image',
            caption: m.media_caption || m.message,
            senderName: m.direction === 'outgoing' ? t('أنت') : m.sender_name || null,
            timestamp: m.timestamp,
          },
        ],
        index: 0,
      });
    },
    [token]
  );

  const messageSection =
    debouncedSearch.length > 0 && msgResults.length > 0 ? (
      <View style={[styles.msgSection, darkMode && dl.msgSection]}>
        <Text style={[styles.msgSectionTitle, darkMode && dl.msgSectionTitle]}>{t('الرسائل')}</Text>
        {msgResults.slice(0, 40).map(renderMessageResult)}
      </View>
    ) : null;

  return (
    <View style={[styles.container, darkMode && dl.container]}>
      <StatusBar style="light" />

      {selectionMode && selectedIds.size > 0 ? (
        <View style={[styles.selectionTopBar, { paddingTop: Math.max(insets.top, 6) }]}>
          <TouchableOpacity onPress={clearSelection} style={styles.topBarBtn} hitSlop={8}>
            <Ionicons name="close" size={22} color="#FFFFFF" />
          </TouchableOpacity>
          <Text style={styles.selectionTopCount}>{selectedIds.size}</Text>
          <View style={{ flex: 1 }} />
          <TouchableOpacity
            style={styles.topBarBtn}
            onPress={() => handleBulkPin(selectedConversations)}
            hitSlop={6}
          >
            <MaterialCommunityIcons
              name={allSelPinned ? 'pin-off-outline' : 'pin-outline'}
              size={20}
              color="#FFFFFF"
            />
          </TouchableOpacity>
          {!isAgent && (
            <TouchableOpacity
              style={styles.topBarBtn}
              onPress={() => handleBulkArchive(selectedConversations)}
              hitSlop={6}
            >
              <MaterialCommunityIcons
                name={allSelArchived ? 'archive-arrow-up-outline' : 'archive-arrow-down-outline'}
                size={20}
                color="#FFFFFF"
              />
            </TouchableOpacity>
          )}
          {canPermanentlyDelete && (
            <TouchableOpacity
              style={styles.topBarBtn}
              onPress={() => handlePermanentlyDelete(selectedConversations)}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t('حذف المحدد نهائيًا')}
            >
              <MaterialCommunityIcons name="delete-outline" size={20} color="#FFFFFF" />
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={styles.topBarBtn}
            onPress={() => setContextConvs(selectedConversations)}
            hitSlop={6}
          >
            <MaterialCommunityIcons name="dots-vertical" size={20} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
      ) : (
        <Header
          onOpenMenu={() => setMenuVisible(true)}
          onOpenProfile={onOpenProfile}
          onOpenMyChats={() => setMyChatsVisible(true)}
          activeChatsOverride={liveActiveChats}
        />
      )}

      <View style={[styles.searchRow, darkMode && dl.searchRow]}>
        <View style={styles.searchGrow}>
          <SearchBar
            value={searchQuery}
            onChangeText={setSearchQuery}
            onClear={() => setSearchQuery('')}
            dark={darkMode}
          />
        </View>
        {(!isAgent || devices.length > 1) && (
          <TouchableOpacity
            style={[styles.deviceChip, darkMode && dl.deviceChip, deviceFilter != null && styles.deviceChipActive]}
            onPress={() => setDevicePickerVisible(true)}
            activeOpacity={0.75}
          >
            <Ionicons
              name="phone-portrait-outline"
              size={13}
              color={deviceFilter != null ? '#FFFFFF' : darkMode ? ChatDark.meta : '#667781'}
            />
            <Text
              style={[styles.deviceChipText, darkMode && dl.deviceChipText, deviceFilter != null && styles.deviceChipTextActive]}
              numberOfLines={1}
            >
              {deviceFilter != null
                ? devices.find((d) => d.id === deviceFilter)?.device_name ||
                  tf('جهاز {}', deviceFilter)
                : t('كل الأجهزة')}
            </Text>
            <Ionicons
              name="chevron-down"
              size={12}
              color={deviceFilter != null ? '#FFFFFF' : darkMode ? ChatDark.meta : '#8696A0'}
            />
          </TouchableOpacity>
        )}
      </View>

      <FilterBar
        selectedScope={selectedScope}
        onSelectScope={setSelectedScope}
        unreadCount={unreadCount}
        favoritesCount={favoritesCount}
        chatLists={chatLists}
        isAgent={isAgent}
        hideGroups={groupsInChats}
        dark={darkMode}
        onPressCreateList={() =>
          setListModalState({ visible: true, convs: [], createOnly: true })
        }
        onLongPressCustomList={(list) => {
          Alert.alert(list.name, t('إدارة القائمة المخصصة'), [
            { text: t('إلغاء'), style: 'cancel' },
            {
              text: t('حذف القائمة'),
              style: 'destructive',
              onPress: () => handleDeleteList(list),
            },
          ]);
        }}
        onLongPressScope={(scope) => {
          if (scope === 'mine') setMyChatsVisible(true);
        }}
      />

      {!isAgent && waitingCount > 0 && onOpenWaitingRoom && chatPrefs.isWaitingBannerEnabled() ? (
        <TouchableOpacity style={styles.waitingBanner} activeOpacity={0.8} onPress={onOpenWaitingRoom}>
          <Ionicons name="hourglass" size={14} color="#FFFFFF" />
          <Text style={styles.waitingBannerText}>
            {waitingCount} {t('محادثة مستنية رد — اضغط لصالة الانتظار')}
          </Text>
          <Ionicons name={dirIcon('chevron-back', 'chevron-forward')} size={14} color="rgba(255,255,255,0.8)" />
        </TouchableOpacity>
      ) : null}

      <GestureDetector gesture={tabSwipeGesture}>
        <View style={[styles.listContainer, darkMode && dl.listContainer]} collapsable={false}>
        {initialLoading && displayedConversations.length === 0 ? (
          <View style={styles.centerLoading}>
            <ActivityIndicator size="large" color={Colors.primary} />
            <Text style={[styles.loadingText, darkMode && dl.loadingText]}>{t('جاري تحميل المحادثات...')}</Text>
          </View>
        ) : displayedConversations.length === 0 && !messageSection ? (
          <View style={styles.emptyContainer}>
            <MaterialCommunityIcons
              name={selectedScope === 'favorites' ? 'heart-outline' : 'chat-outline'}
              size={54}
              color={darkMode ? ChatDark.meta : '#8696A0'}
            />
            <Text style={[styles.emptyTitle, darkMode && dl.emptyTitle]}>
              {selectedScope === 'favorites'
                ? t('لا توجد محادثات في المفضلة')
                : t('لا توجد محادثات مطابقة')}
            </Text>
            <Text style={[styles.emptySub, darkMode && dl.emptySub]}>
              {selectedScope === 'favorites'
                ? t('اضغط ضغطة مطولة على أي محادثة لإضافتها إلى المفضلة للوصول السريع')
                : searchQuery
                  ? t('لم نجد أي محادثة تطابق بحثك الحالي')
                  : t('ستظهر المحادثات هنا فور استلامها أو بدئها')}
            </Text>
          </View>
        ) : (
          <FlatList
            data={displayedConversations}
            extraData={prefsTick}
            keyExtractor={(item) => String(item.id)}
            maxToRenderPerBatch={14}
            windowSize={9}
            initialNumToRender={16}
            getItemLayout={(_, index) => ({
              length: CHAT_LIST_ITEM_HEIGHT,
              offset: CHAT_LIST_ITEM_HEIGHT * index,
              index,
            })}
            renderItem={renderItem}
            ListFooterComponent={messageSection ?? undefined}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => {
                  loadChatLists();
                  fetchConversations('pull');
                }}
                colors={[Colors.primary]}
                tintColor={Colors.primary}
              />
            }
          />
        )}
        </View>
      </GestureDetector>

      <BottomNav
        dark={darkMode}
        activeTab={activeTab}
        onTabPress={handleBottomTabPress}
        onTabLongPress={handleBottomTabLongPress}
        onNewChatPress={() => setNewChatVisible(true)}
        totalUnread={totalUnreadMessages}
        showStatuses
      />

      {menuVisible ? (
        <ThreeDotMenu
          visible={menuVisible}
          onClose={() => setMenuVisible(false)}
          onOpenNewChat={() => setNewChatVisible(true)}
          onOpenQuickReplies={() => setQuickRepliesVisible(true)}
          onOpenStarred={onOpenStarred}
          onOpenCalls={onOpenCalls}
          onOpenScheduled={onOpenScheduled}
          onOpenMediaLibrary={onOpenMediaLibrary}
          onOpenSellerBot={onOpenSellerBot}
          onOpenWaRegister={onOpenWaRegister}
          onOpenManager={onOpenManager}
          onOpenWaitingRoom={onOpenWaitingRoom}
          onOpenStats={onOpenStats}
          onOpenArchived={!isAgent ? () => setSelectedScope('archived') : undefined}
          onOpenProfile={onOpenProfile}
          onOpenSupport={() => setSupportVisible(true)}
        />
      ) : null}

      {supportVisible ? (
        <SupportModal visible={supportVisible} onClose={() => setSupportVisible(false)} />
      ) : null}

      {newChatVisible ? (
        <NewChatModal
          visible={newChatVisible}
          onClose={() => setNewChatVisible(false)}
          onChatStarted={(conv) => {
            fetchConversations('pull');
            if (conv) onOpenConversation(conv);
          }}
        />
      ) : null}

      {quickRepliesVisible ? (
        <QuickReplyModal
          visible={quickRepliesVisible}
          onClose={() => setQuickRepliesVisible(false)}
          onSelectReply={() => {}}
        />
      ) : null}

      {contextConvs ? (
        <ChatContextMenuModal
          conversations={contextConvs}
          isMuted={contextConvs.every(isConvMuted)}
          isFavorite={contextConvs.every((c) => chatPrefs.isFavorite(c.id))}
          isMarkedUnread={contextConvs.every(
            (c) => chatPrefs.isMarkedUnread(c.id) || !!c.marked_unread
          )}
          canArchive={!isAgent}
          canPermanentlyDelete={canPermanentlyDelete}
          currentUserId={user?.id}
          isAgent={isAgent}
          onClose={() => setContextConvs(null)}
          onTogglePin={handleBulkPin}
          onPickCustomAvatar={handlePickCustomAvatar}
          onRemoveCustomAvatar={handleRemoveCustomAvatar}
          onToggleArchive={handleBulkArchive}
          onMute={handleBulkMute}
          onToggleFavorite={handleBulkFavorite}
          onToggleUnread={handleBulkUnread}
          onPermanentlyDelete={handlePermanentlyDelete}
          onOpenAddToList={(convs) =>
            setListModalState({ visible: true, convs, createOnly: false })
          }
          onEnterSelectMode={handleEnterSelectMode}
          onClaim={handleClaimToMine}
          onTransfer={(conv) => setTransferConvId(conv.id)}
          onResolve={(conv) => setResolveConvId(conv.id)}
          onSnooze={(conv) => setSnoozeConv(conv)}
          onOpenNotes={(conv) => setNotesConv(conv)}
        />
      ) : null}

      {/* Sideloaded builds get no OEM whitelisting — ask once for the
          battery exemption so pushes survive aggressive killers. */}
      <BatteryOptimizationPrompt />

      {/* Rendered BEFORE the modals it can spawn — the snooze modal must
          stack on top of this sheet, not behind it. */}
      {myChatsVisible ? (
        <MyChatsSheet
          visible={myChatsVisible}
          onClose={() => setMyChatsVisible(false)}
          onOpenConversation={(conv) => {
            setMyChatsVisible(false);
            handlePressItem(conv);
          }}
          // The sheet stays mounted under the SnoozeModal — on success the row
          // drops out via snoozedConvId, on cancel it simply stays put.
          onSnooze={(conv) => setSnoozeConv(conv)}
          snoozedConvId={snoozedSheetConvId}
          onChanged={() => {
            fetchConversations('silent');
            refreshUser().catch(() => {});
          }}
        />
      ) : null}

      {snoozeConv ? (
        <SnoozeModal
          conversation={snoozeConv}
          onClose={() => setSnoozeConv(null)}
          onSnooze={handleSnooze}
        />
      ) : null}

      {notesConv ? (
        <ConversationNotesModal
          conversation={notesConv}
          currentUserId={user?.id}
          isAgent={isAgent}
          onClose={() => setNotesConv(null)}
        />
      ) : null}

      {transferConvId !== null ? (
        <TransferModal
          visible={transferConvId !== null}
          conversationId={transferConvId}
          currentAgentId={user?.id}
          onClose={() => setTransferConvId(null)}
          onTransferred={() => {
            setTransferConvId(null);
            fetchConversations('silent');
          }}
        />
      ) : null}

      {resolveConvId !== null ? (
        <ResolveModal
          visible={resolveConvId !== null}
          conversationId={resolveConvId}
          onClose={() => setResolveConvId(null)}
          onResolved={() => {
            setResolveConvId(null);
            fetchConversations('silent');
          }}
        />
      ) : null}

      {listModalState.visible ? (
        <AddToListModal
          visible={listModalState.visible}
          conversations={listModalState.convs}
          chatLists={chatLists}
          currentUserId={user?.id}
          isAgent={isAgent}
          isFavoriteCheck={(id) => chatPrefs.isFavorite(id)}
          initialCreateOnly={listModalState.createOnly}
          onClose={() => setListModalState({ visible: false, convs: [], createOnly: false })}
          onToggleListMember={handleToggleListMember}
          onCreateList={handleCreateList}
          onSetListColor={handleSetListColor}
          onDeleteList={handleDeleteList}
          onToggleFavorite={handleToggleFavorite}
          onClaimToMine={handleClaimToMine}
          onToggleArchive={handleToggleArchive}
        />
      ) : null}

      {peekConv ? (
        <AvatarPeekModal
          conversation={peekConv}
          title={peekTitle}
          onClose={() => setPeekConv(null)}
          onExpand={handleExpandAvatar}
          onOpenChat={() => {
            const c = peekConv;
            setPeekConv(null);
            if (c) onOpenConversation(c);
          }}
          onOpenInfo={() => {
            setInfoConv(peekConv);
            setPeekConv(null);
          }}
        />
      ) : null}

      {avatarViewer ? (
        <MediaViewerModal
          visible={!!avatarViewer}
          items={avatarViewer.items}
          initialIndex={avatarViewer.index}
          onClose={() => setAvatarViewer(null)}
        />
      ) : null}

      {infoConv ? (
        <ContactInfoModal
          visible={!!infoConv}
          conversation={infoConv}
          onClose={() => setInfoConv(null)}
          onViewMedia={handleInfoViewMedia}
          onContactRenamed={(newName) => {
            setInfoConv((prev) => (prev ? { ...prev, contact_name: newName } : prev));
            setConversations((prev) =>
              prev.map((c) => (c.id === infoConv.id ? { ...c, contact_name: newName } : c))
            );
            chatCache.patchConversationEverywhere(infoConv.id, { contact_name: newName });
          }}
        />
      ) : null}

      {devicePickerVisible ? (
        <DeviceFilterSheet
          visible={devicePickerVisible}
          devices={devices}
          selected={deviceFilter}
          onSelect={setDeviceFilter}
          onClose={() => setDevicePickerVisible(false)}
        />
      ) : null}
    </View>
  );
};

const baseStyles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  searchRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    paddingLeft: 12,
  },
  searchGrow: {
    flex: 1,
  },
  deviceChip: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 5,
    maxWidth: 132,
    height: 36,
    paddingHorizontal: 10,
    borderRadius: 14,
    backgroundColor: '#F0F2F5',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  deviceChipActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  deviceChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#54656F',
    flexShrink: 1,
  },
  deviceChipTextActive: {
    color: '#FFFFFF',
  },
  waitingBanner: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    backgroundColor: '#DC2626',
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  waitingBannerText: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '800',
    textAlign: 'right',
  },
  listContainer: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  centerLoading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  loadingText: {
    fontSize: 12.5,
    color: '#8696A0',
  },
  emptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 6,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#111B21',
    marginTop: 8,
    textAlign: 'center',
  },
  emptySub: {
    fontSize: 12,
    color: '#667781',
    textAlign: 'center',
    lineHeight: 18,
  },
  msgSection: {
    borderTopWidth: 8,
    borderTopColor: '#F0F2F5',
    paddingTop: 6,
    paddingBottom: 12,
  },
  msgSectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#8696A0',
    paddingHorizontal: 16,
    paddingVertical: 6,
    textAlign: 'right',
  },
  msgRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    gap: 10,
  },
  msgRowBody: {
    flex: 1,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E9EDEF',
    paddingBottom: 8,
  },
  msgRowTop: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  msgRowTitle: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
    color: '#111B21',
    textAlign: 'right',
  },
  msgRowTime: {
    fontSize: 11.5,
    color: '#8696A0',
  },
  msgRowPreview: {
    flexDirection: 'row-reverse',
    alignItems: 'flex-start',
    marginTop: 2,
  },
  msgRowText: {
    flex: 1,
    fontSize: 13,
    color: '#667781',
    textAlign: 'right',
    lineHeight: 18,
  },
  msgHit: {
    color: '#00A884',
    fontWeight: '800',
  },
  selectionTopBar: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: Colors.primaryDark,
    paddingHorizontal: 10,
    paddingBottom: 10,
    gap: 6,
  },
  topBarBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectionTopCount: {
    fontSize: 17,
    fontWeight: '800',
    color: '#FFFFFF',
    minWidth: 22,
    textAlign: 'center',
  },
});

// «الوضع الداكن» overrides — the header/selection bar already live in the
// brand-green family so they stay untouched; everything below is the light
// chrome retinted onto the shared ChatDark palette (same one the chat room
// uses, so the whole app slides into one hue family).
const baseDl = StyleSheet.create({
  container: { backgroundColor: ChatDark.bg },
  searchRow: { backgroundColor: ChatDark.bg },
  deviceChip: { backgroundColor: ChatDark.surface, borderColor: ChatDark.hairline },
  deviceChipText: { color: ChatDark.textSub },
  listContainer: { backgroundColor: ChatDark.bg },
  loadingText: { color: ChatDark.meta },
  emptyTitle: { color: ChatDark.text },
  emptySub: { color: ChatDark.textSub },
  msgSection: { borderTopColor: ChatDark.insetBg },
  msgSectionTitle: { color: ChatDark.meta },
  msgRowBody: { borderBottomColor: ChatDark.hairline },
  msgRowTitle: { color: ChatDark.text },
  msgRowTime: { color: ChatDark.meta },
  msgRowText: { color: ChatDark.textSub },
});
