import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  StyleSheet,
  ActivityIndicator,
  AppState,
  BackHandler,
  Animated,
  Dimensions,
  Easing,
} from 'react-native';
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

  const [slideAnim] = useState(() => new Animated.Value(0));
  const screenWidth = Dimensions.get('window').width;

  const openOverlay = useCallback(
    (next: OverlayView, conv: Conversation | null = null) => {
      if (conv) setSelectedConversation(conv);
      setOverlayView(next);
      setOverlayMounted(true);
      slideAnim.setValue(1);
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    },
    [slideAnim]
  );

  const closeOverlay = useCallback(() => {
    Animated.timing(slideAnim, {
      toValue: 1,
      duration: 190,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) {
        setOverlayView('none');
        setOverlayMounted(false);
        setSelectedConversation(null);
        setFocusMessageId(null);
      }
    });
  }, [slideAnim]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (overlayView !== 'none') {
        closeOverlay();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [overlayView, closeOverlay]);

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
    });
  }, [token, user]);

  const handleOpenConversation = useCallback(
    (conv: Conversation, focusId: number | string | null = null) => {
      setFocusMessageId(focusId);
      openOverlay('chat-room', conv);
    },
    [openOverlay]
  );

  // Notification taps resolve an id → fetch the row → open the room. The
  // same path serves warm taps, cold-start taps and the in-app banner.
  const openConversationById = useCallback(
    (conversationId: number | string) => {
      void fetchConversationById(Number(conversationId))
        .then((conv) => {
          if (conv) handleOpenConversation(conv);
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

  // Foreground return → wake the socket instantly + fan a refetch out to
  // every subscribed screen (chat list, room, update gate).
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        realtime.kick();
        appEvents.emitForeground();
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

  // Slide the full screen width — a 30% parallax used to leave the overlay
  // half-onscreen at unmount, which read as a broken split view mid-pop.
  const translateX = slideAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -screenWidth],
  });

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
        <Animated.View
          style={[
            styles.overlayLayer,
            { transform: [{ translateX }] },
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
        </Animated.View>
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
