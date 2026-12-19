/**
 * WhatsApp-style incoming-call push pipeline.
 *
 * The backend sends DATA-ONLY high-priority FCM messages:
 *   type=call.incoming {peer, caller, conversation_id, video, user_id}
 *   type=call.end      {peer, conversation_id}
 *   type=msg.sync      {conversation_id, message_row_id, user_id}
 *
 * A data-only message wakes the app process even when it is killed; the
 * expo-notifications background task below receives it and renders a real
 * full-screen ringing notification via Notifee (channel wavixa_calls +
 * USE_FULL_SCREEN_INTENT), exactly like a WhatsApp call.
 *
 * Answer / Decline action presses are handled by notifee.onBackgroundEvent —
 * registered at module top level so the headless JS runtime picks them up.
 */
import { Platform, AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { apiClient, getStoredToken } from './api';
import { callService } from './callService';
import * as FileSystemLegacy from 'expo-file-system/legacy';
import { setPushUserId as _sp, CHANNEL_ID as MSG_CHANNEL_ID, getActiveConversationId } from './notifications';
import { requestOpenConversation } from './pushNav';
import { chatPrefs } from './chatPrefs';
import { chatCache } from './chatCache';
import { t } from './i18n';

// @notifee/react-native and expo-task-manager are native — a binary built
// without them (or Expo Go) has no native side, so lazy-require both and
// degrade to "no call UI / no headless task, app still works". The static
// import would throw at module-eval and take the whole app down.
let notifee: any = null;
let AndroidImportance: any = null;
let AndroidCategory: any = null;
let EventType: any = null;
let AndroidStyle: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const m = require('@notifee/react-native');
  notifee = m.default;
  AndroidImportance = m.AndroidImportance;
  AndroidCategory = m.AndroidCategory;
  EventType = m.EventType;
  AndroidStyle = m.AndroidStyle;
} catch {}

let TaskManager: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  TaskManager = require('expo-task-manager');
} catch {}

export const CALL_CHANNEL_ID = 'wavixa_calls';
const CALL_NOTIF_ID = 'incoming-call';
const BG_TASK = 'WAVIXA_CALL_PUSH_TASK';
// One ringing call can be signalled several times (WALOG emit + the 10s
// collection probe + the peer-resolve re-notify) — each FCM re-display of
// the call card re-fires the full-screen intent and pops the app back over
// whatever the user was doing, even after they backed out of it. Dedupe so
// a single ring can only launch the UI once. The marker is persisted so a
// headless-restarted runtime can't double-ring either; 90s covers the
// bridge's whole "fresh offer" window.
const RING_KEY = 'wavixa_call_ring';
const RING_DEDUPE_MS = 90_000;

const ringDedupeRead = async (): Promise<{ peer: string; ts: number } | null> => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    const raw = await AsyncStorage.getItem(RING_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const ringDedupeWrite = async (peer: string) => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    await AsyncStorage.setItem(RING_KEY, JSON.stringify({ peer, ts: Date.now() }));
  } catch {}
};

const ringDedupeClear = async () => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    await AsyncStorage.removeItem(RING_KEY);
  } catch {}
};

/** One-time channel creation (ringtone loop lives on the channel). */
export const initCallChannel = async () => {
  if (!notifee || Platform.OS !== 'android') return;
  try {
    await notifee.createChannel({
      id: CALL_CHANNEL_ID,
      name: t('مكالمات واردة'),
      importance: AndroidImportance.HIGH,
      sound: 'ringtone',
      vibration: true,
      vibrationPattern: [300, 700],
      bypassDnd: true,
    });
  } catch {}
};

/** Render the full-screen ringing notification. */
const showIncomingCall = async (d: any) => {
  if (!notifee) return;
  const peer = String(d?.peer || '');
  const caller = String(d?.caller || (peer ? `+${peer}` : t('مكالمة واردة')));
  // Already ringing for this call → a re-signal, not a new ring.
  try {
    const shown = await notifee.getDisplayedNotifications();
    if (
      Array.isArray(shown) &&
      shown.some((n: any) => n.notification?.id === CALL_NOTIF_ID)
    ) {
      return;
    }
  } catch {}
  const last = await ringDedupeRead();
  if (last && (last.peer === peer || (!peer && last.peer)) && Date.now() - last.ts < RING_DEDUPE_MS) return;
  await ringDedupeWrite(peer);
  await notifee.displayNotification({
    id: CALL_NOTIF_ID,
    title: caller,
    body: t('مكالمة صوتية واردة • CareBot'),
    data: { type: 'call.incoming', peer, conversation_id: d?.conversation_id ?? '' },
    android: {
      channelId: CALL_CHANNEL_ID,
      category: AndroidCategory.CALL,
      importance: AndroidImportance.HIGH,
      smallIcon: 'notification_icon',
      color: '#00A884',
      ongoing: true,
      autoCancel: false,
      loopSound: true,
      sound: 'ringtone',
      vibrationPattern: [300, 700],
      fullScreenAction: { id: 'default' },
      pressAction: { id: 'default', launchActivity: 'default' },
      actions: [
        { title: t('❌ رفض'), pressAction: { id: 'decline' } },
        { title: t('✅ رد'), pressAction: { id: 'answer', launchActivity: 'default' } },
      ],
      // Callers give up quickly — drop the UI instead of ringing forever.
      timeoutAfter: 60000,
      timestamp: Date.now(),
      showTimestamp: false,
    },
  });
};

export const dismissCallNotification = async () => {
  try { await notifee?.cancelNotification(CALL_NOTIF_ID); } catch {}
  // Ring ended (hang-up, answer, bridge sweep) — a later push for the same
  // peer is a genuinely new call and must be allowed to ring.
  await ringDedupeClear();
};

/** The logged-in account owning this device — pushes for other accounts on
 *  a shared phone are ignored. Mirrors notifications.ts setPushUserId. The id
 *  is persisted so the headless task (no React/AuthContext) can filter too. */
let callPushUserId: string | number | null = null;
const PUSH_UID_KEY = 'wavixa_push_user_id';
export const setCallPushUserId = (id: string | number | null) => {
  callPushUserId = id;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    if (id == null) AsyncStorage.removeItem(PUSH_UID_KEY);
    else AsyncStorage.setItem(PUSH_UID_KEY, String(id));
  } catch {}
  _sp(id);
};

const isForCurrentUser = async (d: any): Promise<boolean> => {
  if (d?.user_id == null) return true;
  let uid = callPushUserId;
  if (uid == null) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const AsyncStorage = require('@react-native-async-storage/async-storage').default;
      uid = await AsyncStorage.getItem(PUSH_UID_KEY);
      if (uid) callPushUserId = uid;
    } catch {}
  }
  return uid == null || String(d.user_id) === String(uid);
};

// ── Actionable message pushes (vc >= 7) ──────────────────────────────
// The backend's version gate sends msg.incoming as DATA-ONLY to builds new
// enough to render it themselves — same headless pipeline that delivers
// incoming calls. The Notifee card gets رد/مقروء actions; the tray entry
// reuses the messages channel + per-conversation tag so lines bundle
// exactly like the server-posted notifications did.
const MSG_NOTIF_PREFIX = 'msg_';

// Contact avatar for the tray card — the /api/crm/avatar endpoint needs the
// user's bearer token, which notifee's native URL loader can't attach, so
// the headless task downloads it once per conversation into the cache dir
// and hands notifee a file:// largeIcon instead. Failures degrade to the
// plain icon card — the notification itself never depends on the image.
const avatarFileFor = async (convId: string, avatarPath?: string): Promise<string | null> => {
  try {
    if (!avatarPath) return null;
    const token = await getStoredToken();
    if (!token) return null;
    const dest = `${FileSystemLegacy.cacheDirectory}notif_avatar_${convId}.jpg`;
    const info = await FileSystemLegacy.getInfoAsync(dest);
    // Avatars rarely change — a cached copy younger than 24h is fine and
    // keeps the headless render fast on metered connections.
    if (info.exists && (info as any).modificationTime && Date.now() / 1000 - (info as any).modificationTime < 86400) {
      return dest;
    }
    // avatarPath arrives as «/api/crm/avatar/<id>» while the client baseURL
    // already ends in «/api» — strip the prefix or the path doubles.
    const base = String(apiClient.defaults.baseURL || '').replace(/\/$/, '');
    const rel = avatarPath.startsWith('/api/') ? avatarPath.slice(4) : avatarPath;
    // streamAvatar authenticates via the «?token=» query param (the same way
    // in-app <Image> avatars load), not the Authorization header.
    const sep = rel.includes('?') ? '&' : '?';
    const url = `${base}${rel}${sep}token=${encodeURIComponent(token)}`;
    const res = await FileSystemLegacy.downloadAsync(url, dest, {
      headers: { Accept: 'image/*' },
    });
    if (res?.status !== 200) {
      try { await FileSystemLegacy.deleteAsync(dest, { idempotent: true }); } catch {}
      return null;
    }
    return dest;
  } catch {
    return null;
  }
};

const showMessageNotification = async (d: any) => {
  if (!notifee) return;
  const convId = String(d?.conversation_id ?? '');
  const tag = String(d?.tag || `conv_${convId}`);
  const title = String(d?.title || t('رسالة جديدة'));
  const body = String(d?.body || '');
  const isReaction = d?.type === 'msg.reaction';
  const largeIcon = convId ? await avatarFileFor(convId, d?.avatar ? String(d.avatar) : undefined) : null;
  await notifee.displayNotification({
    id: `${MSG_NOTIF_PREFIX}${convId || 'misc'}`,
    title,
    body: body.length > 500 ? `${body.slice(0, 500)}…` : body,
    data: {
      type: isReaction ? 'msg.reaction' : 'msg.incoming',
      conversation_id: convId,
      chat_jid: String(d?.chat_jid ?? ''),
    },
    android: {
      channelId: MSG_CHANNEL_ID,
      tag: convId ? tag : undefined,
      smallIcon: 'notification_icon',
      color: '#00A884',
      autoCancel: true,
      number: Number(d?.count) || undefined,
      timestamp: Date.now(),
      showTimestamp: true,
      // WhatsApp-look: round contact photo on the right, lines expand below.
      ...(largeIcon ? { largeIcon, circularLargeIcon: true } : {}),
      style:
        AndroidStyle != null
          ? { type: AndroidStyle.BIGTEXT, text: body.length > 500 ? `${body.slice(0, 500)}…` : body }
          : undefined,
      pressAction: { id: 'default', launchActivity: 'default' },
      actions: convId
        ? [
            {
              title: t('↩ رد'),
              pressAction: { id: 'reply' },
              input: { placeholder: t('اكتب رداً…'), allowFreeFormInput: true },
            },
            { title: t('✓ مقروء'), pressAction: { id: 'mark_read' } },
            { title: t('🔕 كتم'), pressAction: { id: 'mute' } },
          ]
        : undefined,
    },
  });
};

const MSG_NOTIF_ID = (convId: string | number) => `${MSG_NOTIF_PREFIX}${convId}`;

// ── Manager watchdog alerts ────────────────────────────────────────
// crm:check-alerts fires type=manager.alert {alert_id, alert_type, title,
// body, conversation_id}. Separate channel so managers can tune it; shown
// even in-foreground — there is no in-app banner for these.
const MANAGER_CHANNEL_ID = 'wavixa_manager';
const MANAGER_NOTIF_PREFIX = 'mgr_';

const showManagerAlert = async (d: any) => {
  if (!notifee) return;
  try {
    await notifee.createChannel({
      id: MANAGER_CHANNEL_ID,
      name: t('تنبيهات المدير'),
      importance: AndroidImportance.HIGH,
      vibration: true,
    });
    await notifee.displayNotification({
      id: `${MANAGER_NOTIF_PREFIX}${d?.alert_id || Date.now()}`,
      title: String(d?.title || t('تنبيه مدير')),
      body: String(d?.body || ''),
      data: { type: 'manager.alert', conversation_id: String(d?.conversation_id ?? '') },
      android: {
        channelId: MANAGER_CHANNEL_ID,
        smallIcon: 'notification_icon',
        color: '#B45309',
        autoCancel: true,
        timestamp: Date.now(),
        showTimestamp: true,
        pressAction: { id: 'default', launchActivity: 'default' },
      },
    });
  } catch {}
};

/** Remove the OS-posted copy of a hybrid push from the tray — hybrid pushes
 *  carry `notification`+`data`, so Android may already have posted a plain
 *  card under this tag. The Notifee render (or "nothing", for another
 *  account's push) replaces it. */
const dropOsCopy = async (d: any) => {
  if (!notifee) return;
  let tag: string | null = null;
  if (d?.type === 'msg.incoming') tag = String(d?.tag || `conv_${d?.conversation_id ?? ''}`);
  else if (d?.type === 'manager.alert') tag = `mgr_${d?.alert_id ?? ''}`;
  if (tag) {
    try { await notifee.cancelAllNotifications(undefined, tag); } catch {}
  }
};

const handleMessagePushData = async (d: any) => {
  const convId = Number(d?.conversation_id);
  // Opportunistic fallback for the dedicated msg.sync push: when the process
  // is merely backgrounded, FCM also delivers hybrid message data here. Keep
  // it parallel with the notification render and, crucially, independent of
  // the mute check — a silenced chat still has to be fresh when opened.
  const syncPromise = convId
    ? chatCache.syncThreadNow(convId, { expectedMessageRowId: d?.message_row_id }).catch(() => false)
    : Promise.resolve(false);
  await dropOsCopy(d);
  // Muted conversation = absolute silence — the local check is the last
  // line even if a push slips past the server-side filter.
  try { await chatPrefs.init(); } catch {}
  if (chatPrefs.isMuted(convId, d?.chat_jid)) {
    await syncPromise;
    return;
  }
  // On-screen conversation: the in-chat tone already covers it — a tray
  // card for the very chat being read is WhatsApp's own silence rule.
  const activeConv = getActiveConversationId();
  if (
    AppState.currentState === 'active' &&
    activeConv != null &&
    convId &&
    String(activeConv) === String(convId)
  ) {
    await syncPromise;
    return;
  }
  await showMessageNotification(d);
  await syncPromise;
};

const handleMessageSyncPushData = async (d: any) => {
  const convId = Number(d?.conversation_id);
  if (!convId) return;
  // Await is deliberate: the headless runtime stays alive only until the
  // task promise settles, and the SQLite commit happens inside this fetch.
  await chatCache.syncThreadNow(convId, { expectedMessageRowId: d?.message_row_id });
};

const handleCallPushData = async (d: any) => {
  if (!(await isForCurrentUser(d))) {
    // Shared device — the push belongs to a different signed-in account.
    // The OS may have posted its notification copy anyway; strip it.
    await dropOsCopy(d);
    return;
  }
  if (d?.type === 'call.incoming') await showIncomingCall(d);
  else if (d?.type === 'call.end') await dismissCallNotification();
  else if (d?.type === 'msg.sync') await handleMessageSyncPushData(d);
  else if (d?.type === 'msg.incoming') await handleMessagePushData(d);
  else if (d?.type === 'msg.reaction') await handleMessagePushData(d);
  else if (d?.type === 'manager.alert') {
    await dropOsCopy(d);
    // Watchdog alerts on a muted chat stay silent too — the alert row is
    // still recorded server-side; only the push is suppressed.
    try { await chatPrefs.init(); } catch {}
    if (!chatPrefs.isMuted(Number(d?.conversation_id), d?.chat_jid)) {
      await showManagerAlert(d);
    }
  }
};

// Data-only FCM in background/killed state lands in this expo-notifications
// task. Foreground calls ride the realtime WS instead (CallScreen pops directly).
if (Platform.OS === 'android') {
  try {
    TaskManager.defineTask(BG_TASK, async ({ data, error }: any) => {
      if (error) return;
      // Headless payloads arrive as {dataString: '<json>'}; foreground
      // deliveries carry notification.data instead — handle both.
      let payload = data?.notification?.data ?? data;
      if (typeof payload?.dataString === 'string') {
        try { payload = JSON.parse(payload.dataString); } catch {}
      }
      await handleCallPushData(payload);
    });
    Notifications.registerTaskAsync(BG_TASK).catch(() => {});
  } catch {}
}

// Action presses when the app was killed. Call 'answer' also launches the
// activity — the in-app path below confirms it once auth is hydrated.
if (notifee) {
  try {
    notifee.onBackgroundEvent(async ({ type, detail }: any) => {
      const data = detail?.notification?.data;

      // ── Message notification actions ──
      if (data?.type === 'msg.incoming' || data?.type === 'msg.reaction') {
        const convId = String(data?.conversation_id ?? '');
        if (!convId) {
          if (type === EventType?.PRESS) {
            try { await notifee.cancelNotification(detail?.notification?.id); } catch {}
          }
          return;
        }
        const action = detail?.pressAction?.id;
        if (type === EventType?.PRESS) {
          try { await notifee.cancelNotification(MSG_NOTIF_ID(convId)); } catch {}
          requestOpenConversation(convId);
          return;
        }
        if (type !== EventType?.ACTION_PRESS) return;
        if (action === 'reply') {
          const text = String(detail?.input ?? '').trim();
          if (text) {
            try {
              await apiClient.post('/crm/messages/send', {
                conversation_id: Number(convId),
                message: text,
              });
            } catch {}
          }
          // Clear the tray entry — the reply went out, the conversation's
          // unread burst is answered.
          try { await notifee.cancelNotification(MSG_NOTIF_ID(convId)); } catch {}
        } else if (action === 'mark_read') {
          // getMessages without ?peek zeroes unread_count server-side.
          try {
            await apiClient.get(`/crm/conversations/${convId}/messages`, {
              params: { limit: 1 },
            });
          } catch {}
          try { await notifee.cancelNotification(MSG_NOTIF_ID(convId)); } catch {}
        } else if (action === 'mute') {
          // 8h — WhatsApp's own default mute window. Server-side mute gate
          // stops future visible pushes; msg.sync still keeps the thread
          // fresh for when the user opens it.
          try {
            await apiClient.post(`/crm/conversations/${convId}/mute`, {
              muted: true,
              until: new Date(Date.now() + 8 * 3600 * 1000).toISOString(),
            });
          } catch {}
          try { await chatPrefs.init(); } catch {}
          try { chatPrefs.mute(Number(convId), 8 * 3600 * 1000, data?.chat_jid); } catch {}
          try { await notifee.cancelNotification(MSG_NOTIF_ID(convId)); } catch {}
        }
        return;
      }

      // ── Manager alert tap → open the flagged conversation ──
      if (data?.type === 'manager.alert') {
        const convId = String(data?.conversation_id ?? '');
        if (type === EventType?.PRESS && convId) requestOpenConversation(convId);
        return;
      }

      // ── Call notification actions ──
      if (type !== EventType?.ACTION_PRESS) return;
      const action = detail?.pressAction?.id;
      if (data?.type !== 'call.incoming') return;
      await dismissCallNotification();
      if (action === 'decline') {
        try { await apiClient.post('/crm/call/reject'); } catch {}
      }
    });
  } catch {}
}

// Warm taps on Notifee cards while the app is alive (bg→fg launch) land
// here — route them through the same open-conversation bus.
if (notifee) {
  try {
    notifee.onForegroundEvent(({ type, detail }: any) => {
      const data = detail?.notification?.data;
      const isMsg = data?.type === 'msg.incoming' || data?.type === 'msg.reaction';
      // Action buttons pressed while the app is foregrounded land here —
      // onBackgroundEvent never fires for them.
      if (type === EventType?.ACTION_PRESS && isMsg) {
        const convId = String(data?.conversation_id ?? '');
        if (!convId) return;
        const action = detail?.pressAction?.id;
        const finish = () => {
          try { notifee.cancelNotification(MSG_NOTIF_ID(convId)); } catch {}
        };
        if (action === 'reply') {
          const text = String(detail?.input ?? '').trim();
          if (text) {
            apiClient
              .post('/crm/messages/send', { conversation_id: Number(convId), message: text })
              .catch(() => {})
              .finally(finish);
          } else finish();
        } else if (action === 'mark_read') {
          apiClient
            .get(`/crm/conversations/${convId}/messages`, { params: { limit: 1 } })
            .catch(() => {})
            .finally(finish);
        } else if (action === 'mute') {
          apiClient
            .post(`/crm/conversations/${convId}/mute`, {
              muted: true,
              until: new Date(Date.now() + 8 * 3600 * 1000).toISOString(),
            })
            .catch(() => {})
            .finally(() => {
              try { chatPrefs.mute(Number(convId), 8 * 3600 * 1000, data?.chat_jid); } catch {}
              finish();
            });
        }
        return;
      }
      if (type !== EventType?.PRESS) return;
      if (isMsg) {
        if (data?.conversation_id) requestOpenConversation(data.conversation_id);
      } else if (data?.type === 'manager.alert' && data?.conversation_id) {
        requestOpenConversation(data?.conversation_id);
      }
    });
  } catch {}
}

/**
 * After the app cold-launches from the call notification (tap or رد):
 * hydrate call state from the bridge and answer if the user pressed رد.
 */
let initialCallHandled = false;
export const handleInitialCallNotification = async () => {
  if (!notifee || initialCallHandled) return;
  initialCallHandled = true;
  try {
    const initial = await notifee.getInitialNotification();
    const data = initial?.notification?.data;
    // Cold-start tap on a message card → queue the open; cold-start tap on
    // a call card → hydrate the call UI.
    if (data?.type === 'msg.incoming' || data?.type === 'msg.reaction') {
      if (data?.conversation_id) requestOpenConversation(data.conversation_id);
      return;
    }
    if (data?.type === 'manager.alert') {
      if (data?.conversation_id) requestOpenConversation(data?.conversation_id);
      return;
    }
    if (data?.type !== 'call.incoming') return;
    await dismissCallNotification();
    await callService.syncFromBridge();
    if (initial.pressAction?.id === 'answer' && callService.state.phase === 'incoming') {
      callService.answer();
    }
  } catch {}
};

/** Foreground convenience — realtime already drives CallScreen; make sure a
 *  stale notifee entry never lingers once the call is over. */
export const cancelCallNotificationOnIdle = (phase: string) => {
  if (phase === 'idle' || phase === 'active') dismissCallNotification();
};
