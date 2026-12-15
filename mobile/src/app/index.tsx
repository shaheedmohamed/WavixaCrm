/* eslint-disable react-hooks/immutability --
   Reanimated slideProgress shared value is driven inside UI worklets/callbacks. */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  StyleSheet,
  ActivityIndicator,
  AppState,
  BackHandler,
  useWindowDimensions,
} from 'react-native';
import ReAnimated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useAuth } from '../context/AuthContext';
import { realtime } from '../services/realtime';
import { appEvents } from '../services/appEvents';
import {
  fetchConversationById,
  setOpenConversationHandler,
} from '../services/pushNav';
import { consumeInitialNotificationResponse, setupPush } from '../services/notifications';
import { chatPrefs } from '../services/chatPrefs';
import { chatService } from '../services/chatService';
import { LoginScreen } from '../screens/LoginScreen';
import { WelcomeScreen } from '../screens/WelcomeScreen';
import { ChatListScreen } from '../screens/ChatListScreen';
import { ChatRoomScreen } from '../screens/ChatRoomScreen';
import { StarredMessagesScreen } from '../screens/StarredMessagesScreen';
import { ScheduledMessagesScreen } from '../screens/ScheduledMessagesScreen';
import { MediaLibraryScreen } from '../screens/MediaLibraryScreen';
import { SellerBotScreen } from '../screens/SellerBotScreen';
import { WaRegisterScreen } from '../screens/WaRegisterScreen';
import { ManagerHubScreen, type ManagerRoute } from '../screens/manager/ManagerHubScreen';
import { StatusesScreen } from '../screens/StatusesScreen';
import { ProfileScreen } from '../screens/ProfileScreen';
import { StatsScreen } from '../screens/StatsScreen';
import { GesturesGuideScreen } from '../screens/GesturesGuideScreen';
import { CareBotLogo } from '../components/CareBotLogo';
import { Conversation } from '../types/crm';
import { Colors } from '../constants/theme';

type OverlayView =
  | 'none'
  | 'welcome'
  | 'chat-room'
  | 'profile'
  | 'stats'
  | 'starred'
  | 'scheduled'
  | 'statuses'
  | 'gestures'
  | 'media-library'
  | 'seller-bot'
  | 'manager'
  | 'wa-register';

export default function IndexPage() {
  const { user, token, isLoading } = useAuth();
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
      const seq = ++openByIdSeqRef.current;
      void fetchConversationById(Number(conversationId))
        .then((conv) => {
          if (openByIdSeqRef.current !== seq || !conv) return;
          handleOpenConversation(conv);
        })
        .catch(() => {});
    },
    [handleOpenConversation]
  );

  const authUserId = user?.id ?? null;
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

  const overlayStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -slideProgress.value * screenWidth }],
  }), [screenWidth]);

  if (isLoading) {
    return (
      <View style={styles.splashContainer}>
        <CareBotLogo size="large" lightText />
        <ActivityIndicator
          size="small"
          color="#FFFFFF"
          style={{ marginTop: 24 }}
        />
      </View>
    );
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
    <View style={styles.root}>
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
          onOpenScheduled={handleOpenScheduled}
          onOpenStatuses={handleOpenStatuses}
          onOpenGestures={handleOpenGestures}
          onOpenMediaLibrary={handleOpenMediaLibrary}
          onOpenSellerBot={handleOpenSellerBot}
          onOpenWaRegister={handleOpenWaRegister}
          onOpenManager={handleOpenManager}
          onOpenWaitingRoom={handleOpenWaitingRoom}
        />
      </View>

      {overlayView !== 'none' && (
        <ReAnimated.View style={[styles.overlayLayer, overlayStyle]}>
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
              />
            ) : overlayView === 'stats' ? (
              <StatsScreen onBack={closeOverlay} />
            ) : overlayView === 'statuses' ? (
              <StatusesScreen onBack={closeOverlay} />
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
    </View>
  );
}

const styles = StyleSheet.create({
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
  splashContainer: {
    flex: 1,
    backgroundColor: Colors.headerBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
