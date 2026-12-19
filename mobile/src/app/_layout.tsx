// Must stay the first import — react-native-gesture-handler requires its
// module to initialize before anything else mounts on Android.
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import React, { useEffect } from 'react';
import { Alert, BackHandler, I18nManager, Text, TouchableOpacity, View } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ShareIntentProvider } from 'expo-share-intent';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { HAS_KEYBOARD_SYNC } from '../components/KeyboardSafeView';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { CallScreen } from '../components/CallScreen';
import { UpdateGate } from '../components/UpdateGate';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { IncomingShareController } from '../components/IncomingShareController';
import { LinkConfirmHost } from '../components/LinkConfirmHost';
import { realtime, ownerIdFor } from '../services/realtime';
import { chatCache } from '../services/chatCache';
import { wallpaperPrefs } from '../services/wallpaperPrefs';
import { ChatDark } from '../constants/theme';
import { callService } from '../services/callService';
import { installGlobalErrorReporter, reportAppError } from '../services/crashReport';
import {
  initCallChannel,
  handleInitialCallNotification,
  cancelCallNotificationOnIdle,
} from '../services/callPush';
import { init as initI18n, t, useLang } from '../services/i18n';

// Lock native Yoga LTR (matching original app) — Arabic uses exact original
// styles, English mirrors cleanly in JS without native restart/OS-locale bugs.
I18nManager.allowRTL(false);
I18nManager.forceRTL(false);

installGlobalErrorReporter();
void initI18n();

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; errorMsg: string }
> {
  state = { hasError: false, errorMsg: '' };

  static getDerivedStateFromError(error: unknown) {
    const msg = error instanceof Error ? error.message : String(error || '');
    return { hasError: true, errorMsg: msg.slice(0, 180) };
  }

  componentDidCatch(error: unknown) {
    console.error('[AppErrorBoundary]', error);
    reportAppError('error-boundary', error);
  }

  render() {
    if (this.state.hasError) {
      const dark = wallpaperPrefs.getCachedMode() === 'waDark';
      return (
        <View
          style={{
            flex: 1,
            backgroundColor: dark ? ChatDark.bg : '#FFFFFF',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
          }}
        >
          <Text
            style={{
              fontSize: 17,
              fontWeight: '700',
              color: dark ? ChatDark.text : '#111B21',
              marginBottom: 8,
              textAlign: 'center',
            }}
          >
            {t('حدث خطأ غير متوقع في الواجهة')}
          </Text>
          <Text
            style={{
              fontSize: 13.5,
              color: dark ? ChatDark.textSub : '#667781',
              marginBottom: 18,
              textAlign: 'center',
            }}
          >
            {t('اضغط لإعادة تحميل الشاشة بدون فقدان الجلسة')}
          </Text>
          <TouchableOpacity
            onPress={() => this.setState({ hasError: false, errorMsg: '' })}
            style={{
              backgroundColor: '#00A884',
              paddingHorizontal: 22,
              paddingVertical: 11,
              borderRadius: 22,
            }}
          >
            <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 14 }}>
              {t('إعادة المحاولة')}
            </Text>
          </TouchableOpacity>
          {this.state.errorMsg ? (
            <Text
              style={{
                fontSize: 10.5,
                color: dark ? ChatDark.meta : '#94A3B8',
                marginTop: 14,
                textAlign: 'center',
              }}
              numberOfLines={3}
            >
              {this.state.errorMsg}
            </Text>
          ) : null}
        </View>
      );
    }
    return this.props.children;
  }
}

const SHARE_INTENT_OPTIONS = {
  resetOnBackground: false,
};

const RootShell: React.FC = () => {
  const lang = useLang();
  return (
    <View key={lang} style={{ flex: 1 }}>
      <StatusBar style="light" />
      <Stack
        screenOptions={{
          headerShown: false,
          animation: lang === 'ar' ? 'slide_from_left' : 'slide_from_right',
        }}
      >
        <Stack.Screen name="index" />
      </Stack>
      <RealtimeGate />
      <CallScreen />
      <UpdateGate />
      <ConnectionBanner />
      <IncomingShareController />
      <LinkConfirmHost />
    </View>
  );
};

export default function RootLayout() {
  useEffect(() => {
    // Safety net for devices that had native forceRTL=true persisted from an
    // earlier test build — forceRTL(false) above already cleared SharedPrefs;
    // one full app close clears the stale native Yoga direction.
    if (I18nManager.isRTL) {
      Alert.alert(
        t('إعادة ضبط الاتجاه'),
        t('اضغط موافق واقفل التطبيق من الـ Recent Apps وافتحه مرة واحدة عشان الاتجاه يتظبط.'),
        [{ text: t('موافق'), onPress: () => BackHandler.exitApp() }]
      );
    }
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AppErrorBoundary>
          <ShareIntentProvider options={SHARE_INTENT_OPTIONS}>
            <MaybeKeyboardProvider>
              <AuthProvider>
                <RootShell />
              </AuthProvider>
            </MaybeKeyboardProvider>
          </ShareIntentProvider>
        </AppErrorBoundary>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

// KeyboardProvider renders a native view that does not exist in Expo Go —
// skip it there while keeping full keyboard-sync in real builds.
// enabled={false}: with an active provider the lib suppresses the window's
// own adjustResize margins and leaves lifting to its animated hooks — on
// devices where those events misbehave the composer ends up buried under
// the keyboard. Disabled, the view applies resize margins itself (native
// WindowInsets path) so the input is always above the keyboard.
// Keeps the Reverb channel alive while signed in and funnels call events
// (incoming WhatsApp calls) into the call manager.
const RealtimeGate: React.FC = () => {
  const { user } = useAuth();
  // Depend on the resolved owner id, not the user object — profile refreshes
  // hand back a NEW object for the same account and used to tear down the
  // socket on every refresh (the recurring "مفيش اتصال" flap).
  const ownerId = ownerIdFor(user);

  useEffect(() => {
    if (!ownerId) {
      realtime.stop();
      return;
    }
    const off = realtime.on((ev) => {
      if (ev.type === 'message.new') {
        chatCache.ingestMessages(
          Number(ev.data?.conversation_id),
          ev.data?.message,
          ev.data?.conversation,
          { immediate: false }
        );
      }
      if (ev.type === 'call.event') callService.handleRealtimeEvent(ev.data);
    });
    realtime.start(ownerId);
    initCallChannel();
    handleInitialCallNotification();
    // Cold-launched by the full-screen intent? Hydrate the live bridge state
    // so the incoming CallScreen shows even without a notification event.
    callService.syncFromBridge();
    const offCall = callService.subscribe((s) => cancelCallNotificationOnIdle(s.phase));
    return () => {
      off();
      offCall();
      realtime.stop();
    };
  }, [ownerId]);

  return null;
};

const MaybeKeyboardProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) =>
  HAS_KEYBOARD_SYNC ? (
    <KeyboardProvider statusBarTranslucent navigationBarTranslucent>
      {children}
    </KeyboardProvider>
  ) : (
    <>{children}</>
  );
