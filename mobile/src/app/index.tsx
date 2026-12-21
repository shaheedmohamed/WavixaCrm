/* eslint-disable react-hooks/immutability --
   Reanimated slideProgress shared value is driven inside UI worklets/callbacks. */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useDarkMode } from '../hooks/useDarkMode';
import { AppBottomNav, type NavTarget } from '../components/AppBottomNav';
import type { BottomTabType } from '../components/BottomNav';
import { ChromeProvider } from '../context/ChromeContext';
import {
  View,
  Text,
  Image,
  StyleSheet,
  AppState,
  BackHandler,

  useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import ReAnimated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useAuth } from '../context/AuthContext';
import { realtime } from '../services/realtime';
import { appEvents } from '../services/appEvents';
import {
  fetchConversationById,
  setOpenConversationHandler,
} from '../services/pushNav';
import {
  consumeInitialNotificationResponse,
  setActiveConversationId,
  setupPush,
} from '../services/notifications';
import { chatPrefs } from '../services/chatPrefs';
import { wallpaperPrefs } from '../services/wallpaperPrefs';
import { chatCache } from '../services/chatCache';
import { outboxService } from '../services/outboxService';
import { statusOutbox } from '../services/statusOutbox';
import { chatService } from '../services/chatService';
import { LoginScreen } from '../screens/LoginScreen';
import { WelcomeScreen } from '../screens/WelcomeScreen';
import { ChatListScreen } from '../screens/ChatListScreen';
import { ChatRoomScreen } from '../screens/ChatRoomScreen';
import { StarredMessagesScreen } from '../screens/StarredMessagesScreen';
import { CallsScreen } from '../screens/CallsScreen';
import { ScheduledMessagesScreen } from '../screens/ScheduledMessagesScreen';
import { MediaLibraryScreen } from '../screens/MediaLibraryScreen';
import { SellerBotScreen } from '../screens/SellerBotScreen';
import { WaRegisterScreen } from '../screens/WaRegisterScreen';
import { ManagerHubScreen, type ManagerRoute } from '../screens/manager/ManagerHubScreen';
import { StatusesScreen } from '../screens/StatusesScreen';
import { ProfileScreen } from '../screens/ProfileScreen';
import { StatsScreen } from '../screens/StatsScreen';
import { GesturesGuideScreen } from '../screens/GesturesGuideScreen';
import { Conversation } from '../types/crm';
import { Colors, ChatDark} from '../constants/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isRTL, t, useDirStyles } from '../services/i18n';

type OverlayView =
  | 'none'
  | 'welcome'
  | 'chat-room'
  | 'profile'
  | 'stats'
  | 'starred'
  | 'calls'
  | 'scheduled'
  | 'statuses'
  | 'gestures'
  | 'media-library'
  | 'seller-bot'
  | 'manager'
  | 'wa-register';

// Overlays that share the fixed shell chrome — the AppHeader + AppBottomNav
// rendered OUTSIDE the animated layer, so navigation moves only the body.
const CHROME_OVERLAYS = new Set<OverlayView>([
  'starred', 'calls', 'scheduled', 'profile', 'stats',
  'statuses', 'media-library', 'seller-bot', 'gestures',
]);

const navTabFor = (v: OverlayView): BottomTabType | 'none' =>
  v === 'starred' ? 'starred'
  : v === 'statuses' ? 'statuses'
  : v === 'profile' ? 'settings'
  : 'none';

export default function IndexPage() {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const { user, token, isLoading } = useAuth();
  // Warm the AsyncStorage chat snapshot BEFORE any screen mounts — every
  // cache read (chat list, room threads) is synchronous in-memory, so the
  // hydrate has to finish first or cold starts always miss and show a
  // spinner instead of the cached chats.
  const [cacheReady, setCacheReady] = useState(false);
  const dark = useDarkMode();
  const [overlayView, setOverlayView] = useState<OverlayView>('none');
  const [overlayMounted, setOverlayMounted] = useState(false);
  const [selectedConversation, setSelectedConversation] = useState<Conversation | null>(null);
  const [focusMessageId, setFocusMessageId] = useState<number | string | null>(null);
  const [managerInitialRoute, setManagerInitialRoute] = useState<ManagerRoute | null>(null);

  const slideProgress = useSharedValue(0);
  const { width: screenWidth } = useWindowDimensions();
  const overlaySeqRef = useRef(0);
  const openByIdSeqRef = useRef(0);
  const overlayViewRef = useRef<OverlayView>(overlayView);
  const appStateRef = useRef(AppState.currentState);
  const lastForegroundAtRef = useRef(0);

  const openOverlay = useCallback(
    (next: OverlayView, conv: Conversation | null = null) => {
      overlaySeqRef.current += 1;
      if (conv) setSelectedConversation(conv);
      setOverlayView(next);
      setOverlayMounted(true);
      slideProgress.value = 1;
      slideProgress.value = withTiming(0, {
        duration: 185,
        easing: Easing.out(Easing.cubic),
      });
    },
    [slideProgress]
  );

  const finishClose = useCallback((seq: number) => {
    if (overlaySeqRef.current !== seq) return;
    setOverlayView('none');
    setOverlayMounted(false);
    setSelectedConversation(null);
    setFocusMessageId(null);
  }, []);

  const closeOverlay = useCallback(() => {
    if (overlayViewRef.current === 'none') return;
    openByIdSeqRef.current += 1;
    const seq = ++overlaySeqRef.current;
    slideProgress.value = withTiming(
      1,
      {
        duration: 165,
        easing: Easing.in(Easing.cubic),
      },
      (finished) => {
        'worklet';
        if (finished) {
          runOnJS(finishClose)(seq);
        }
      }
    );
  }, [slideProgress, finishClose]);

  useEffect(() => {
    overlayViewRef.current = overlayView;
  }, [overlayView]);

  // The foreground push handler silences banners for the chat on screen —
  // keep it posted on which room (if any) is open.
  useEffect(() => {
    setActiveConversationId(
      overlayView === 'chat-room' ? (selectedConversation?.id ?? null) : null
    );
  }, [overlayView, selectedConversation?.id]);

  useEffect(() => {
    // Registered ONCE on mount so IndexPage always stays at the bottom of the
    // BackHandler LIFO stack — child overlays (ChatRoom, Profile, ManagerHub)
    // always get first crack at hardware Back regardless of mount timing.
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (overlayViewRef.current !== 'none') {
        closeOverlay();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [closeOverlay]);

  const authUid = user?.id ?? null;
  useEffect(() => {
    if (isLoading) return;
    let alive = true;
    chatCache
      .hydrate(authUid)
      .catch(() => {})
      .finally(() => {
        if (alive) setCacheReady(true);
      });
    return () => {
      alive = false;
    };
  }, [isLoading, authUid]);

  useEffect(() => {
    if (token && user) {
      setupPush().catch(() => {});
    }
  }, [token, user]);

  // Upload local mutes once per login — mutes stored before server-side
  // muting existed (or toggled offline) never reached the backend, so the
  // push layer kept ringing them.
  const mutesSyncedForRef = useRef<number | null>(null);
  useEffect(() => {
    const uid = user?.id ?? null;
    if (!token || !uid || mutesSyncedForRef.current === uid) return;
    mutesSyncedForRef.current = uid;
    outboxService.init();
    void outboxService.flush();
    // Status uploads resume here too — a story queued when the app died
    // restarts on login, not when the user happens to open the status tab.
    statusOutbox.init();
    void chatPrefs.init().then(() => {
      const mutes = chatPrefs.activeMutes();
      if (mutes.length) chatService.syncMutes(mutes).catch(() => {});
      // Same rescue for local "mark as unread" flags — without the server
      // copy they never appear in the unread filter or on other devices.
      const marks = chatPrefs.markedUnreadIds();
      if (marks.length) chatService.syncUnreadMarks(marks).catch(() => {});
    });
  }, [token, user]);

  const handleOpenConversation = useCallback(
    (conv: Conversation, focusId: number | string | null = null) => {
      openByIdSeqRef.current += 1;
      setFocusMessageId(focusId);
      openOverlay('chat-room', conv);
    },
    [openOverlay]
  );

  // Notification taps resolve an id → fetch the row → open the room. The
  // same path serves warm taps, cold-start taps and the in-app banner.
  const openConversationById = useCallback(
    (conversationId: number | string) => {
      const id = Number(conversationId);
      // WhatsApp behavior: the tap opens NOW from the push-synced sqlite
      // snapshot. The room's normal messages request refreshes every header/
      // preview field a beat later; blocking navigation on that network call
      // is exactly the empty-waiting-room lag users feel.
      const cached = chatCache.findConversation(id);
      if (cached) {
        handleOpenConversation(cached);
        return;
      }
      const seq = ++openByIdSeqRef.current;
      void fetchConversationById(id)
        .then((conv) => {
          if (openByIdSeqRef.current !== seq || !conv) return;
          handleOpenConversation(conv);
        })
        .catch(() => {});
    },
    [handleOpenConversation]
  );

  const authUserId = user?.id ?? null;
  // Warm the wallpaper-mode cache post-login so a room's very first frame
  // already reads the stored mode — an async read on mount would flash the
  // light doodle before the dark one.
  useEffect(() => {
    if (authUserId) void wallpaperPrefs.init(authUserId);
  }, [authUserId]);
  useEffect(() => {
    if (!token || !authUserId) return;
    setOpenConversationHandler(openConversationById);
    void consumeInitialNotificationResponse();
    return () => setOpenConversationHandler(null);
  }, [token, authUserId, openConversationById]);

  // Foreground return → wake the socket + fan a refetch out only on real
  // background→active transitions (throttled so system/IME focus blips
  // don't storm /me + /conversations + /messages).
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      const prev = appStateRef.current;
      appStateRef.current = state;
      if (state === 'active') {
        const now = Date.now();
        if (prev === 'background' || now - lastForegroundAtRef.current > 5000) {
          lastForegroundAtRef.current = now;
          realtime.kick();
          appEvents.emitForeground();
        }
      }
    });
    return () => sub.remove();
  }, []);

  const handleOpenStarred = useCallback(() => {
    openOverlay('starred');
  }, [openOverlay]);

  const handleOpenCalls = useCallback(() => {
    openOverlay('calls');
  }, [openOverlay]);

  const handleOpenScheduled = useCallback(() => {
    openOverlay('scheduled');
  }, [openOverlay]);

  const handleOpenProfile = useCallback(() => {
    openOverlay('profile');
  }, [openOverlay]);

  const handleOpenStats = useCallback(() => {
    openOverlay('stats');
  }, [openOverlay]);

  const handleOpenStatuses = useCallback(() => {
    openOverlay('statuses');
  }, [openOverlay]);

  const handleOpenGestures = useCallback(() => {
    openOverlay('gestures');
  }, [openOverlay]);

  const handleOpenMediaLibrary = useCallback(() => {
    openOverlay('media-library');
  }, [openOverlay]);

  const handleOpenSellerBot = useCallback(() => {
    openOverlay('seller-bot');
  }, [openOverlay]);

  const handleOpenWaRegister = useCallback(() => {
    openOverlay('wa-register');
  }, [openOverlay]);

  const handleOpenManager = useCallback(() => {
    setManagerInitialRoute(null);
    openOverlay('manager');
  }, [openOverlay]);

  const handleOpenWaitingRoom = useCallback(() => {
    setManagerInitialRoute('waiting');
    openOverlay('manager');
  }, [openOverlay]);

  // App-wide BottomNav — every overlay screen mounts an AppBottomNav wired
  // to this; 'new-chat' drops back to the list which owns the sheet's data.
  const [newChatTick, setNewChatTick] = useState(0);
  const handleNav = useCallback(
    (target: NavTarget) => {
      if (target === 'new-chat') {
        closeOverlay();
        setNewChatTick((n) => n + 1);
        return;
      }
      const view: Record<string, OverlayView> = {
        chats: 'none',
        statuses: 'statuses',
        starred: 'starred',
        settings: 'profile',
      };
      const next = view[target];
      if (!next || next === overlayViewRef.current) return;
      if (next === 'none') closeOverlay();
      else openOverlay(next);
    },
    [closeOverlay, openOverlay]
  );

  // isRTL() is a JS-thread call — it can't run inside the UI-thread worklet,
  // so the slide direction is captured here as a plain constant.
  const overlaySlideSign = isRTL() ? -1 : 1;
  const overlayStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: overlaySlideSign * slideProgress.value * screenWidth }],
  }), [screenWidth, overlaySlideSign]);

  const insets = useSafeAreaInsets();
  const chromeVisible = CHROME_OVERLAYS.has(overlayView);
  // Same metrics the shared AppHeader/BottomNav use, so the sliding body
  // starts/ends exactly under them.
  const shellTopPad = Math.max(insets.top + 6, 16) + 52;
  const shellBottomPad = 58 + Math.max(insets.bottom, 6);

  if (isLoading || !cacheReady) {
    return <BootSplash />;
  }

  if (!token || !user) {
    return (
      <LoginScreen
        onLoginSuccess={() => {
          openOverlay('welcome');
        }}
      />
    );
  }

  if (overlayView === 'welcome') {
    return (
      <WelcomeScreen
        onContinue={() => {
          setOverlayView('none');
        }}
      />
    );
  }

  return (
    <ChromeProvider>
    <View style={[styles.root, dark && dl.root]}>
      <View
        style={styles.baseLayer}
        pointerEvents={overlayView === 'none' ? 'auto' : 'none'}
      >
        <ChatListScreen
          activeConversationId={
            overlayView === 'chat-room' ? selectedConversation?.id ?? null : null
          }
          suspended={overlayView !== 'none'}
          onOpenConversation={handleOpenConversation}
          onOpenProfile={handleOpenProfile}
          onOpenStats={handleOpenStats}
          onOpenStarred={handleOpenStarred}
          onOpenCalls={handleOpenCalls}
          onOpenScheduled={handleOpenScheduled}
          onOpenStatuses={handleOpenStatuses}
          onOpenMediaLibrary={handleOpenMediaLibrary}
          onOpenSellerBot={handleOpenSellerBot}
          onOpenWaRegister={handleOpenWaRegister}
          onOpenManager={handleOpenManager}
          onOpenWaitingRoom={handleOpenWaitingRoom}
          newChatSignal={newChatTick}
        />
      </View>

      {overlayView !== 'none' && (
        <ReAnimated.View
          style={[
            styles.overlayLayer,
            dark && dl.overlayLayer,
            chromeVisible && {
              paddingTop: shellTopPad,
              paddingBottom: shellBottomPad,
            },
            overlayStyle,
          ]}
        >
          {overlayMounted &&
            (overlayView === 'chat-room' && selectedConversation ? (
              <ChatRoomScreen
                key={`room-${selectedConversation.id}`}
                conversation={selectedConversation}
                onBack={closeOverlay}
                focusMessageId={focusMessageId}
                onOpenConversation={handleOpenConversation}
              />
            ) : overlayView === 'starred' ? (
              <StarredMessagesScreen
                onBack={closeOverlay}
                onOpenMessage={(conv, messageId) =>
                  handleOpenConversation(conv, messageId)
                }
               
              />
            ) : overlayView === 'calls' ? (
              <CallsScreen
                onBack={closeOverlay}
                onOpenConversation={(conv) => handleOpenConversation(conv)}
              />
            ) : overlayView === 'scheduled' ? (
              <ScheduledMessagesScreen
                onBack={closeOverlay}
                onOpenConversation={(conv) => handleOpenConversation(conv)}
               
              />
            ) : overlayView === 'profile' ? (
              <ProfileScreen
                onBack={closeOverlay}
                onOpenManager={(r) => {
                  setManagerInitialRoute(r);
                  setOverlayView('manager');
                }}
                onOpenGestures={handleOpenGestures}
              />
            ) : overlayView === 'stats' ? (
              <StatsScreen onBack={closeOverlay} />
            ) : overlayView === 'statuses' ? (
              <StatusesScreen
                onBack={closeOverlay}
                onOpenConversation={openConversationById}
              />
            ) : overlayView === 'media-library' ? (
              <MediaLibraryScreen
                onBack={closeOverlay}
                onOpenConversation={(conv, messageId) =>
                  handleOpenConversation(conv, messageId)
                }
               
              />
            ) : overlayView === 'seller-bot' ? (
              <SellerBotScreen onBack={closeOverlay} />
            ) : overlayView === 'gestures' ? (
              <GesturesGuideScreen onBack={closeOverlay} />
            ) : overlayView === 'manager' ? (
              <ManagerHubScreen
                key={managerInitialRoute ?? 'hub'}
                onBack={closeOverlay}
                onOpenConversation={(conv) => handleOpenConversation(conv)}
                initialRoute={managerInitialRoute ?? undefined}
              />
            ) : overlayView === 'wa-register' ? (
              <WaRegisterScreen onBack={closeOverlay} />
            ) : null)}
        </ReAnimated.View>
      )}

      {/* Fixed shell chrome — rendered AFTER the animated layer so it sits
          on top and never moves; only the overlay body slides under it. */}
      {chromeVisible && (
        <View style={styles.shellNav} pointerEvents="box-none">
          <AppBottomNav activeTab={navTabFor(overlayView)} onNavTab={handleNav} />
        </View>
      )}
    </View>
    </ChromeProvider>
  );
}

// Boot splash — brand gradient + soft logo tile + thin sliding load bar.
// Same 3-stop gradient as the login/list headers so the app opens on one
// continuous identity instead of a flat screen + bare spinner.
const BootSplash: React.FC = () => {
  const styles = useDirStyles(baseStyles);
  const enter = useSharedValue(0);
  const slide = useSharedValue(0);

  useEffect(() => {
    enter.value = withTiming(1, { duration: 480, easing: Easing.out(Easing.cubic) });
    slide.value = withRepeat(
      withTiming(1, { duration: 1250, easing: Easing.inOut(Easing.ease) }),
      -1,
      false
    );
  }, [enter, slide]);

  const enterStyle = useAnimatedStyle(() => ({
    opacity: enter.value,
    transform: [{ scale: 0.92 + enter.value * 0.08 }],
  }));

  const barStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -56 + slide.value * 216 }],
  }));

  return (
    <LinearGradient
      colors={[Colors.primaryMuted, Colors.headerBg, Colors.headerBgDark]}
      start={{ x: 0.15, y: 0 }}
      end={{ x: 0.9, y: 1 }}
      style={styles.splashContainer}
    >
      <ReAnimated.View style={[styles.splashCore, enterStyle]}>
        <View style={styles.splashLogoRing}>
          <Image
            source={require('../../assets/logo.png')}
            style={styles.splashLogo}
          />
        </View>
        <Text style={styles.splashBrand}>CareBot</Text>
        <Text style={styles.splashTag}>{t('مساحة عمل موحدة لفريقك')}</Text>
      </ReAnimated.View>

      <View style={styles.splashTrack}>
        <ReAnimated.View style={[styles.splashBar, barStyle]} />
      </View>
    </LinearGradient>
  );
};

const baseStyles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  baseLayer: {
    flex: 1,
  },
  overlayLayer: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#FFFFFF',
  },
  shellNav: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 20,
    elevation: 20,
  },
  splashContainer: {
    flex: 1,
    backgroundColor: Colors.headerBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  splashCore: {
    alignItems: 'center',
  },
  splashLogoRing: {
    width: 118,
    height: 118,
    borderRadius: 59,
    backgroundColor: 'rgba(255, 255, 255, 0.13)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.3)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  splashLogo: {
    width: 84,
    height: 84,
    borderRadius: 42,
  },
  splashBrand: {
    marginTop: 20,
    fontSize: 30,
    fontWeight: '800',
    letterSpacing: 0.6,
    color: '#FFFFFF',
  },
  splashTag: {
    marginTop: 7,
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.2,
    color: 'rgba(255, 255, 255, 0.72)',
  },
  splashTrack: {
    marginTop: 34,
    width: 160,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    overflow: 'hidden',
  },
  splashBar: {
    width: 56,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.9)',
  },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  root: { backgroundColor: ChatDark.bg },
  overlayLayer: { backgroundColor: ChatDark.surface },
});
