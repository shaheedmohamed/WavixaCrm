import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { AndroidImportance, AndroidNotificationVisibility } from 'expo-notifications';
import * as Device from 'expo-device';
import * as Application from 'expo-application';
import { apiClient } from './api';
import { requestOpenConversation } from './pushNav';

// v3: channel sound is immutable once created — v2 was created on devices
// with `notify_tone` MISSING from res/raw, so those installs hold a
// permanently silent channel. A new id is the only way the sound lands.
export const CHANNEL_ID = 'wavixa_messages_v3';
export const SOUND_NAME = 'notify_tone.wav';

// The logged-in account — pushes carrying a different data.user_id belong
// to a stale token of another login sharing this device and get dropped.
let currentUserId: number | string | null = null;
export const setPushUserId = (id: number | string | null) => {
  currentUserId = id;
};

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

// FCM is the single source of push UI — foreground and background — so a
// message can never alert twice. The chat-list poller still plays the ding.
//
// This handler ONLY runs for notifications delivered while the app is in
// the foreground — while it's open the agent is already looking at the
// chat list, so we swallow the tray banner entirely (no banner, no sound,
// no shade entry). Background/killed deliveries never reach this handler:
// Android posts the FCM `notification` payload to the tray itself.
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const targetUser = notification?.request?.content?.data?.user_id;
    if (
      currentUserId != null &&
      targetUser != null &&
      String(targetUser) !== String(currentUserId)
    ) {
      return SILENT;
    }
    return {
      shouldPlaySound: false,
      shouldSetBadge: true,
      shouldShowBanner: false,
      shouldShowList: false,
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
        name: 'رسائل العملاء',
        importance: AndroidImportance.HIGH,
        sound: SOUND_NAME,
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
          name: 'رسائل العملاء',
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
        sound: SOUND_NAME,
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
      // The backend picks notification style by build — vc >= 7 renders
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
  const ok = await initNotifications();
  if (ok) await registerPushToken();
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
