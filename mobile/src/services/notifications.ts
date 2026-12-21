import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { AndroidImportance, AndroidNotificationVisibility } from 'expo-notifications';
import * as Device from 'expo-device';
import * as Application from 'expo-application';
import { apiClient } from './api';
import { requestOpenConversation } from './pushNav';
import { t } from './i18n';

// v4: channel sound is immutable once created — v1→v3 each baked a custom
// tone (or a missing-resource silence) into installed channels. v4 sets NO
// sound, which maps to the phone's default notification tone — pushes now
// look/sound like every other app. Must stay in sync with the two
// `channel_id` literals in backend/app/Services/ExpoPushService.php.
export const CHANNEL_ID = 'wavixa_messages_v4';

// The logged-in account — pushes carrying a different data.user_id belong
// to a stale token of another login sharing this device and get dropped.
let currentUserId: number | string | null = null;
export const setPushUserId = (id: number | string | null) => {
  currentUserId = id;
};

// The conversation currently open on screen — a foreground push for it
// stays silent because the in-chat tone already played and a tray banner
// on top of the chat you're reading is noise. index.tsx reports it.
let activeConversationId: number | string | null = null;
export const setActiveConversationId = (id: number | string | null) => {
  activeConversationId = id;
};
export const getActiveConversationId = () => activeConversationId;

const SILENT = {
  shouldPlaySound: false,
  shouldSetBadge: false,
  shouldShowBanner: false,
  shouldShowList: false,
};

// ── Tap → open chat ──────────────────────────────────────────────────
// Warm-start taps on OS-posted notifications (legacy FCM `notification`
// payload) arrive here carrying the server's `data` extras. Module scope
// so it works no matter which screen is mounted.
try {
  Notifications.addNotificationResponseReceivedListener((response) => {
    try {
      const d = response?.notification?.request?.content?.data as
        | { conversation_id?: string | number }
        | undefined;
      if (d?.conversation_id) requestOpenConversation(d.conversation_id);
    } catch {}
  });
} catch {}

/** Cold-start tap — app was killed, the FCM post launched us. Call once
 *  after auth is hydrated (pushNav queues it if called early anyway).
 *  getLastNotificationResponseAsync keeps returning the LAST tapped
 *  notification forever — without the once-guard + explicit clear, any
 *  re-run of the calling effect replays it and ejects the agent mid-chat
 *  into a stale group ("بيفتح شات الجروب لوحده"). */
let initialResponseConsumed = false;
export const consumeInitialNotificationResponse = async () => {
  if (initialResponseConsumed) return;
  initialResponseConsumed = true;
  try {
    const response = await Notifications.getLastNotificationResponseAsync();
    const d = response?.notification?.request?.content?.data as
      | { conversation_id?: string | number }
      | undefined;
    // Freshness gate — a stale last-response surviving a kill/crash must not
    // reopen a chat the agent closed long ago. `date` is ms on current
    // builds but seconds on some older platforms — normalize.
    const raw = (response?.notification as any)?.date ?? 0;
    const when = raw > 1e12 ? raw : raw * 1000;
    const fresh = when > 0 && Date.now() - when < 5 * 60 * 1000;
    if (d?.conversation_id && fresh) requestOpenConversation(d.conversation_id);
  } catch {}
  try {
    await Notifications.clearLastNotificationResponseAsync();
  } catch {}
};

// This handler ONLY runs for notifications delivered while the app is in
// the foreground — it lets the real push post to the tray exactly like it
// does with the app closed (banner + shade entry + channel sound), so the
// agent sees the normal system notification even while working inside the
// app. Two stay silent: pushes addressed to a different signed-in account
// sharing this device, and messages for the conversation currently on
// screen (the in-chat tone covers it). Data-only pushes (call.incoming,
// manager.alert) never reach this handler — the headless task owns those.
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const data = notification?.request?.content?.data;
    // Message/reaction/sync pushes are DATA-ONLY since vc53 — the headless
    // task in callPush.ts owns their rendering in every app state (rich
    // Notifee card with avatar + actions). Letting expo post its own banner
    // on top — it fires here for foreground deliveries — double-notifies.
    const type = data?.type;
    if (type === 'msg.incoming' || type === 'msg.reaction' || type === 'msg.sync') {
      return SILENT;
    }
    const targetUser = data?.user_id;
    if (
      currentUserId != null &&
      targetUser != null &&
      String(targetUser) !== String(currentUserId)
    ) {
      return SILENT;
    }
    const convId = data?.conversation_id;
    if (
      convId != null &&
      activeConversationId != null &&
      String(convId) === String(activeConversationId)
    ) {
      return SILENT;
    }
    return {
      shouldPlaySound: true,
      shouldSetBadge: true,
      shouldShowBanner: true,
      shouldShowList: true,
    };
  },
});

let initPromise: Promise<boolean> | null = null;

/** Create the custom-sound Android channel + request permissions. */
export const initNotifications = (): Promise<boolean> => {
  // Multiple screens call this concurrently — share one in-flight attempt.
  initPromise ??= initNotificationsInternal().then(
    (granted) => {
      if (!granted) initPromise = null;
      return granted;
    },
    () => {
      initPromise = null;
      return false;
    }
  );
  return initPromise;
};

const initNotificationsInternal = async (): Promise<boolean> => {
  if (Platform.OS === 'android') {
    try {
      await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: t('رسائل العملاء'),
        importance: AndroidImportance.HIGH,
        // No `sound` — maps to Settings.System.DEFAULT_NOTIFICATION_URI,
        // the phone's normal notification tone.
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#00A884',
        lockscreenVisibility: AndroidNotificationVisibility.PUBLIC,
        enableVibrate: true,
      });
    } catch (e) {
      // Some ROMs NPE inside the native channel builder on the full option
      // set — a degraded channel still delivers notifications, and a failure
      // here must never crash app startup.
      console.warn('[notifications] channel creation with full options failed, retrying minimal:', e);
      try {
        await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
          name: t('رسائل العملاء'),
          importance: AndroidImportance.HIGH,
        });
      } catch (e2) {
        console.warn('[notifications] notification channel creation failed:', e2);
      }
    }
  }

  const { status: existing } = await Notifications.getPermissionsAsync();
  let status = existing;
  if (existing !== 'granted') {
    const req = await Notifications.requestPermissionsAsync();
    status = req.status;
  }

  return status === 'granted';
};

/** Immediate local notification on the custom channel (app is open/foreground). */
export const notifyNewMessage = async (title: string, body: string) => {
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body: body?.slice(0, 120) || '',
        sound: 'default',
        ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
      },
      trigger: null,
    });
  } catch {}
};

let lastRegisteredToken: string | null = null;

const registerTokenOnBackend = async (token: string): Promise<void> => {
  if (token === lastRegisteredToken) return;
  // Tell the backend so message-received webhooks can ping this device.
  await apiClient
    .post('/crm/push-token', {
      token,
      platform: Platform.OS,
      device_name: Device.deviceName ?? 'mobile',
      // The backend picks notification style by build — vc >= 53 renders
      // its own actionable Notifee card; older builds get the OS-posted
      // FCM notification.
      version_code: parseInt(String(Application.nativeBuildVersion ?? '0'), 10) || null,
    })
    .then(() => {
      lastRegisteredToken = token;
    })
    .catch(() => {});
};

/** Register the native FCM device token on the CRM backend (direct FCM —
 *  no Expo push middleman needed). */
export const registerPushToken = async (): Promise<string | null> => {
  try {
    if (!Device.isDevice) return null; // simulators can't receive push

    const tokenData = await Notifications.getDevicePushTokenAsync();
    const token = tokenData?.data as string | undefined;
    if (!token) return null;

    await registerTokenOnBackend(token);
    return token;
  } catch {
    return null;
  }
};

// FCM rotates the device token silently (Play services updates, security
// refreshes, OS upgrades). Without this the backend keeps pushing at the
// dead token — FCM 404s prune it and the phone hears nothing until the
// next cold start re-registers.
try {
  Notifications.addPushTokenListener((deviceToken) => {
    const token = (deviceToken?.data as string | undefined) ?? null;
    if (token) void registerTokenOnBackend(token);
  });
} catch {}

/** Called once per app start after login. */
export const setupPush = async () => {
  await initNotifications();
  // Register even when the notification permission was denied: the user can
  // grant it later in system settings (no re-login would re-register), and
  // data pushes still drive background sync either way. A denied permission
  // must never leave the backend blind to this device.
  await registerPushToken();
};

/** Drop this device's push token server-side — call on logout so a
 *  signed-out install stops receiving the account's notifications. Must
 *  run while the API token is still valid. */
export const unregisterPushToken = async (): Promise<void> => {
  try {
    const tokenData = await Notifications.getDevicePushTokenAsync();
    const token = tokenData?.data as string | undefined;
    await apiClient.delete('/crm/push-token', { data: token ? { token } : {} });
  } catch {}
};
