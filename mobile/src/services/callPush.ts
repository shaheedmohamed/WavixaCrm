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
const hashKey = (value: string): string => {
  let hash = 5381;
  for (let i = 0; i < value.length; i++) {
    hash = ((hash << 5) + hash + value.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
};

const normalizeTimestamp = (value: any, fallback: number): number => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
};

type PushMessageEntry = {
  text: string;
  sender: string;
  senderJid: string;
  sessionId: string;
  timestamp: number;
  rowId: string;
};

const truthy = (value: any): boolean => value === true || value === '1' || value === 'true';

const authedImageFileFor = async (cacheKey: string, path: string): Promise<string | null> => {
  try {
    const token = await getStoredToken();
    const cacheDir = FileSystemLegacy.cacheDirectory;
    if (!token || !cacheDir || !path) return null;
    const dest = `${cacheDir}notif_${cacheKey}.jpg`;
    const info = await FileSystemLegacy.getInfoAsync(dest);
    // Avatars rarely change — a cached copy younger than 24h is fine and
    // keeps the headless render fast on metered connections.
    if (info.exists && (info as any).modificationTime && Date.now() / 1000 - (info as any).modificationTime < 86400) {
      return dest;
    }
    // Stored paths arrive as «/api/crm/...» while the client baseURL already
    // ends in «/api» — strip the prefix or the path doubles.
    const base = String(apiClient.defaults.baseURL || '').replace(/\/$/, '');
    const rel = path.startsWith('/api/') ? path.slice(4) : path;
    // The image endpoints authenticate via the «?token=» query param (the
    // same way in-app <Image> avatars load), not the Authorization header.
    const sep = rel.includes('?') ? '&' : '?';
    const url = `${base}${rel}${sep}token=${encodeURIComponent(token)}`;
    const tmpDest = `${dest}.download`;
    try { await FileSystemLegacy.deleteAsync(tmpDest, { idempotent: true }); } catch {}
    const downloadTask: Promise<any> = FileSystemLegacy.downloadAsync(url, tmpDest, {
      headers: { Accept: 'image/*' },
    });
    const outcome: any = await Promise.race([
      downloadTask.then((res: any) => ({ state: 'done', res })).catch(() => ({ state: 'error' })),
      new Promise((resolve) => setTimeout(() => resolve({ state: 'timeout' }), 3500)),
    ]);
    if (outcome?.state !== 'done') return null;
    if (outcome.res?.status !== 200) {
      try { await FileSystemLegacy.deleteAsync(tmpDest, { idempotent: true }); } catch {}
      return null;
    }
    try { await FileSystemLegacy.deleteAsync(dest, { idempotent: true }); } catch {}
    await FileSystemLegacy.moveAsync({ from: tmpDest, to: dest });
    return dest;
  } catch {
    return null;
  }
};

const avatarFileFor = async (convId: string, avatarPath?: string): Promise<string | null> => {
  if (!avatarPath) return null;
  return authedImageFileFor(`avatar_${convId}`, avatarPath);
};

const senderAvatarFileFor = async (entry: PushMessageEntry): Promise<string | null> => {
  if (!entry.sessionId || !entry.senderJid) return null;
  const key = hashKey(`${entry.sessionId}|${entry.senderJid}`);
  const path = `/crm/sender-avatar?session_id=${encodeURIComponent(entry.sessionId)}&jid=${encodeURIComponent(entry.senderJid)}`;
  return authedImageFileFor(`sender_${key}`, path);
};

const splitGroupLine = (line: string, fallbackSender: string): { sender: string; text: string } => {
  const match = /^([^:\n]{1,80}):\s+([\s\S]+)$/.exec(line);
  if (match) return { sender: match[1].trim(), text: match[2] };
  return { sender: fallbackSender, text: line };
};

const parsePushMessages = (d: any, body: string, baseTitle: string, isGroup: boolean): PushMessageEntry[] => {
  const now = Date.now();
  const entries: PushMessageEntry[] = [];
  try {
    const raw = JSON.parse(String(d?.messages_json || '[]'));
    if (Array.isArray(raw)) {
      for (const item of raw) {
        const text = String(item?.t ?? '').trim();
        if (!text) continue;
        entries.push({
          text,
          sender: String(item?.s ?? '').trim(),
          senderJid: String(item?.j ?? '').trim(),
          sessionId: String(item?.sid ?? '').trim(),
          timestamp: normalizeTimestamp(item?.ts, now),
          rowId: String(item?.id ?? ''),
        });
      }
    }
  } catch {}
  if (entries.length) return entries.slice(-6);

  const lines = body.split('\n').map((line) => line.trim()).filter(Boolean).slice(-6);
  const fallbackSender = String(d?.sender_name || d?.reactor_name || baseTitle).trim();
  lines.forEach((line, index) => {
    const parsed = isGroup
      ? splitGroupLine(line, fallbackSender)
      : { sender: baseTitle, text: line };
    entries.push({
      text: parsed.text,
      sender: parsed.sender,
      senderJid: String(d?.sender_jid ?? ''),
      sessionId: String(d?.session_id ?? ''),
      timestamp: now - (lines.length - 1 - index) * 1000,
      rowId: '',
    });
  });
  return entries;
};

const ensureMessageChannel = async () => {
  if (!notifee || Platform.OS !== 'android') return;
  try {
    await notifee.createChannel({
      id: MSG_CHANNEL_ID,
      name: t('رسائل العملاء'),
      importance: AndroidImportance.HIGH,
      vibration: true,
      vibrationPattern: [0, 250, 250, 250],
    });
  } catch {}
};

const showMessageNotification = async (d: any) => {
  if (!notifee) return;
  await ensureMessageChannel();
  const convId = String(d?.conversation_id ?? '');
  const tag = String(d?.tag || `conv_${convId}`);
  const title = String(d?.title || t('رسالة جديدة'));
  const baseTitle = String(d?.conversation_title || title).trim() || title;
  const body = String(d?.body || '');
  const isReaction = d?.type === 'msg.reaction';
  const isGroup = truthy(d?.is_group);
  const entries = parsePushMessages(d, body, baseTitle, isGroup);
  const latest = entries[entries.length - 1] || null;
  const latestSender = String(latest?.sender || d?.sender_name || d?.reactor_name || baseTitle).trim();
  const latestLine = latest
    ? (isGroup && latestSender ? `${latestSender}: ${latest.text}` : latest.text)
    : String(d?.latest_body || body);
  const collapsedBody = latestLine.length > 240 ? `${latestLine.slice(0, 240)}…` : latestLine;

  const senderFilePromises = new Map<string, Promise<string | null>>();
  const senderFileFor = (entry: PushMessageEntry): Promise<string | null> => {
    const key = `${entry.sessionId}|${entry.senderJid}`;
    if (!entry.sessionId || !entry.senderJid) return Promise.resolve(null);
    if (!senderFilePromises.has(key)) senderFilePromises.set(key, senderAvatarFileFor(entry));
    return senderFilePromises.get(key) as Promise<string | null>;
  };
  const [largeIcon, senderIcons] = await Promise.all([
    convId ? avatarFileFor(convId, d?.avatar ? String(d.avatar) : undefined) : Promise.resolve(null),
    Promise.all(entries.map((entry) => (isGroup ? senderFileFor(entry) : Promise.resolve(null)))),
  ]);

  const fullText = body.length > 500 ? `${body.slice(0, 500)}…` : body;
  const latestTimestamp = latest?.timestamp || normalizeTimestamp(d?.message_ts, Date.now());
  const canUseMessaging = Boolean(convId && entries.length && AndroidStyle?.MESSAGING != null);
  const messagingStyle = canUseMessaging
    ? {
        type: AndroidStyle.MESSAGING,
        person: { name: t('أنا'), id: String(d?.user_id || 'me') },
        messages: entries.map((entry, index) => {
          const senderName = entry.sender || (isGroup ? String(d?.sender_name || d?.reactor_name || baseTitle).trim() : baseTitle);
          const icon = isGroup ? senderIcons[index] : largeIcon;
          return {
            text: entry.text,
            timestamp: entry.timestamp,
            person: {
              name: senderName || baseTitle,
              id: entry.senderJid || `${convId}:${senderName || baseTitle}`,
              ...(icon ? { icon } : {}),
            },
          };
        }),
        title: baseTitle,
        group: isGroup,
      }
    : null;

  const notification = {
    id: `${MSG_NOTIF_PREFIX}${convId || 'misc'}`,
    title: baseTitle,
    body: collapsedBody,
    data: {
      type: isReaction ? 'msg.reaction' : 'msg.incoming',
      conversation_id: convId,
      chat_jid: String(d?.chat_jid ?? ''),
    },
    android: {
      channelId: MSG_CHANNEL_ID,
      tag: convId ? tag : undefined,
      category: AndroidCategory?.MESSAGE,
      smallIcon: 'notification_icon',
      color: '#00A884',
      autoCancel: true,
      number: Number(d?.count) || undefined,
      timestamp: latestTimestamp,
      showTimestamp: true,
      // WhatsApp-look: round contact photo on the right, lines expand below.
      ...(largeIcon ? { largeIcon, circularLargeIcon: true } : {}),
      style: messagingStyle || (AndroidStyle != null ? { type: AndroidStyle.BIGTEXT, text: fullText } : undefined),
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
  };
  try {
    await notifee.displayNotification(notification);
  } catch {
    try {
      await notifee.displayNotification({
        ...notification,
        android: {
          ...notification.android,
          style: AndroidStyle != null ? { type: AndroidStyle.BIGTEXT, text: fullText } : undefined,
        },
      });
    } catch {}
  }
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
const extractTaskPayload = (raw: any): any => {
  let payload = raw?.notification?.data ?? raw;
  // Android serializes the whole RemoteMessage first and nests the FCM data
  // map one level deeper: raw.data.{type,conversation_id,...}. Missing this
  // unwrap leaves the task staring at {collapseKey,sentTime,...} only.
  if (payload?.data && typeof payload.data === 'object') {
    const inner = payload.data;
    if (inner.type || inner.dataString) payload = inner;
  }
  // expo-notifications also copies the FCM `body` key into dataString. Ours is
  // human text, so only trust it when it is valid JSON carrying the push type.
  if (!payload?.type && typeof payload?.dataString === 'string') {
    try {
      const parsed = JSON.parse(payload.dataString);
      if (parsed && typeof parsed === 'object') payload = parsed;
    } catch {}
  }
  return payload;
};

if (Platform.OS === 'android') {
  try {
    TaskManager.defineTask(BG_TASK, async ({ data, error }: any) => {
      if (error) return;
      await handleCallPushData(extractTaskPayload(data));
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
