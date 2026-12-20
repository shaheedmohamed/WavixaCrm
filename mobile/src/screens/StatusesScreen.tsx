import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useAppChrome } from '../context/ChromeContext';
import { useDarkMode } from '../hooks/useDarkMode';
import {
  View,
  Text,
  StyleSheet,
  SectionList,
  TouchableOpacity,
  RefreshControl,
  ActivityIndicator,
  Alert,
  Pressable,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { chatService } from '../services/chatService';
import { statusCache } from '../services/statusCache';
import { statusOutbox } from '../services/statusOutbox';
import { realtime } from '../services/realtime';
import { resolveUrl } from '../services/media';
import { StatusGroup, StatusItem, StatusPrivacy, MediaEditSpec } from '../types/crm';
import { StatusViewer } from '../components/StatusViewer';
import { StatusRing, EmptyStatusRing } from '../components/StatusRing';
import { StatusComposer, ComposerMode, StatusMediaInput } from '../components/StatusComposer';
import { MediaComposerModal, PendingMedia } from '../components/MediaComposerModal';
import { StatusMentionPicker, MentionPick } from '../components/StatusMentionPicker';
import { CameraCaptureModal } from '../components/CameraCaptureModal';
import { Colors, ChatDark } from '../constants/theme';
import { dirIcon, t, tf, useDirStyles } from '../services/i18n';

interface StatusesScreenProps {
  onBack: () => void;
}

const fmtTime = (iso?: string | null): string => {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay =
      d.getDate() === now.getDate() &&
      d.getMonth() === now.getMonth() &&
      d.getFullYear() === now.getFullYear();
    let h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, '0');
    const ap = h >= 12 ? t('م') : t('ص');
    h = h % 12 || 12;
    const stamp = `${h}:${m} ${ap}`;
    if (sameDay) return tf('اليوم {}', stamp);
    const yesterday = new Date(now.getTime() - 86400000);
    if (
      d.getDate() === yesterday.getDate() &&
      d.getMonth() === yesterday.getMonth() &&
      d.getFullYear() === yesterday.getFullYear()
    ) {
      return tf('أمس {}', stamp);
    }
    return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
  } catch {
    return '';
  }
};

type Row =
  | { kind: 'mine'; items: StatusItem[] }
  | { kind: 'group'; group: StatusGroup; seen: boolean; muted: boolean };

// WhatsApp splits long videos into 30s status segments.
const STATUS_VIDEO_LIMIT = 30;

export const StatusesScreen: React.FC<StatusesScreenProps> = ({ onBack }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const { token } = useAuth();
  const dark = useDarkMode();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [mine, setMine] = useState<StatusItem[]>([]);
  const [mineHasMore, setMineHasMore] = useState(false);
  const [recent, setRecent] = useState<StatusGroup[]>([]);
  const [viewed, setViewed] = useState<StatusGroup[]>([]);
  const [muted, setMuted] = useState<StatusGroup[]>([]);
  const [privacy, setPrivacy] = useState<StatusPrivacy | null>(null);
  const [mutedOpen, setMutedOpen] = useState(false);
  const [viewerGroup, setViewerGroup] = useState<StatusGroup | null>(null);
  const [viewerQueue, setViewerQueue] = useState<StatusGroup[]>([]);
  const [viewerMine, setViewerMine] = useState(false);
  const [openingPhone, setOpeningPhone] = useState<string | null>(null);
  const [composer, setComposer] = useState<ComposerMode | null>(null);
  // Reshare seeds — the viewer hands a downloaded file (media editor) or a
  // text/voice seed (composer) and posting fans it out as OUR status.
  const [composerSeed, setComposerSeed] = useState<{
    media?: StatusMediaInput | null;
    text?: string;
    bgColor?: string;
    font?: number;
  } | null>(null);
  // Media posting pipeline — fresh camera/gallery picks AND reshared media
  // all land in the same editor slot; multi-pick batches ride editQueue.
  const [editMedia, setEditMedia] = useState<PendingMedia | null>(null);
  const [editQueue, setEditQueue] = useState<PendingMedia[]>([]);
  const [editQueueTotal, setEditQueueTotal] = useState(0);
  const [cameraVisible, setCameraVisible] = useState(false);
  const [cameraPaused, setCameraPaused] = useState(false);
  // @-mentions for the editor path — cleared per queue item; phones only
  // reach postStatus, names are just chip labels.
  const [statusMentions, setStatusMentions] = useState<MentionPick[]>([]);
  const [mentionPickOpen, setMentionPickOpen] = useState(false);
  // Status music sticker — an audio track muxed into the story server-side.
  const [statusMusic, setStatusMusic] = useState<{
    uri: string;
    name?: string;
    mimeType?: string;
  } | null>(null);
  const [error, setError] = useState('');
  const { setHeader } = useAppChrome();
  // Status upload queue — pending posts render on the «حالتي» ring with
  // live pct; failed ones list under it for retry. The pump auto-retries
  // on reconnect/foreground, so most jobs never need a tap.
  const queueJobs = useSyncExternalStore(statusOutbox.subscribe, statusOutbox.get);
  const [retrying, setRetrying] = useState(false);

  const fetchStatuses = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await chatService.getStatuses();
      if (res?.success) {
        setMine(res.mine || []);
        setMineHasMore(!!res.mine_has_more);
        setRecent(res.recent || []);
        setViewed(res.viewed || []);
        setMuted(res.muted || []);
        setPrivacy(res.my_privacy || null);
        setError('');
        statusCache.save(res);
      }
    } catch {
      setError(t('تعذر تحميل الحالات'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    setHeader({
      title: t('الحالة'),
      onBack,
      right: (
        <TouchableOpacity onPress={() => fetchStatuses(true)} hitSlop={12}>
          <Ionicons name="refresh" size={22} color="#FFFFFF" />
        </TouchableOpacity>
      ),
    });
    return () => setHeader(null);
  }, [onBack, fetchStatuses, setHeader]);

  // SQLite snapshot paints instantly (offline-ready); the network refresh
  // lands silently behind it. No cache → the normal spinner path.
  useEffect(() => {
    let live = true;
    void (async () => {
      const cached = await statusCache.load();
      if (!live) return;
      if (cached) {
        setMine(cached.mine || []);
        setMineHasMore(!!cached.mine_has_more);
        setRecent(cached.recent || []);
        setViewed(cached.viewed || []);
        setMuted(cached.muted || []);
        setPrivacy(cached.my_privacy || null);
        setLoading(false);
        fetchStatuses(true);
      } else {
        fetchStatuses();
      }
    })();
    return () => {
      live = false;
    };
  }, [fetchStatuses]);

  // New/deleted/media statuses land on the CRM channel — refresh silently so
  // a fresh story pops in without pulling the list.
  useEffect(() => {
    const off = realtime.on((ev) => {
      if (ev.type === 'status.new' || ev.type === 'status.deleted' || ev.type === 'status.media') {
        fetchStatuses(true);
      }
    });
    return off;
  }, [fetchStatuses]);

  // Upload queue — wires the auto-flush triggers (reconnect/foreground/
  // 60s tick) and refreshes the list each time a queued story posts.
  useEffect(() => {
    statusOutbox.init();
    return statusOutbox.onPosted(() => fetchStatuses(true));
  }, [fetchStatuses]);

  // A finished ring moves Recent → Viewed without a refetch.
  const handleItemViewed = useCallback((_id: number) => {
    const moveIfDone = (g: StatusGroup) =>
      g.items.every((i) => i.viewed_at || i.deleted_at);
    setRecent((prev) => {
      const done = prev.filter(moveIfDone);
      if (done.length > 0) {
        setViewed((v) => [...done, ...v]);
        return prev.filter((g) => !moveIfDone(g));
      }
      return prev;
    });
  }, []);

  // Archived rings ship items: [] — pull the full story list on open;
  // truncated live rings (has_more) complete the same way.
  const openGroup = useCallback(
    async (g: StatusGroup, queue: StatusGroup[]) => {
      if (g.items.length < g.count && !openingPhone) {
        setOpeningPhone(g.poster_phone);
        try {
          const res = await chatService.getStatusItems({ poster_phone: g.poster_phone });
          g = { ...g, items: res?.items ?? [] };
        } catch {
          /* keep partial items */
        } finally {
          setOpeningPhone(null);
        }
      }
      setViewerMine(false);
      setViewerQueue(queue.filter((q) => q !== g));
      setViewerGroup(g);
    },
    [openingPhone]
  );

  // Outbox jobs become real playable viewer items — tapping «حالتي» while a
  // story uploads opens it like a posted one with a live progress overlay,
  // exactly how WhatsApp shows a sending story. Pending items are prepended
  // (items arrive newest-first, so pending = the newest = plays last).
  const pendingViewerItems = useCallback((): StatusItem[] => {
    return statusOutbox.get().map((j, i) => ({
      id: -(i + 1),
      is_mine: true,
      type: j.kind,
      body: j.kind === 'text' ? j.text : j.caption || null,
      media_url: j.file?.uri ?? null,
      media_mime_type: j.file?.mimeType ?? null,
      background_color: j.backgroundColor ?? null,
      font: j.font ?? null,
      poster_name: 'أنا',
      poster_phone: '',
      poster_avatar: null,
      posted_at: new Date(j.created_at).toISOString(),
      pending: true,
      job_id: j.id,
    }));
  }, []);

  const openMine = useCallback(async () => {
    const pending = pendingViewerItems();
    if (mine.length === 0 && pending.length === 0) {
      setComposer('text');
      return;
    }
    let items = mine;
    if (mineHasMore) {
      try {
        const res = await chatService.getStatusItems({ mine: true });
        if (res?.items?.length) items = res.items;
      } catch {}
    }
    const withPending = [...pending, ...items];
    setViewerMine(true);
    setViewerQueue([]);
    setViewerGroup({
      poster_phone: '',
      poster_name: t('حالتي'),
      poster_avatar: items[0]?.poster_avatar || null,
      count: withPending.length,
      latest_at: withPending[0]?.posted_at || null,
      items: withPending,
    });
  }, [mine, mineHasMore, pendingViewerItems]);

  // Long-press a poster's row → mute / unmute (WhatsApp's silent mute —
  // the poster never knows, the ring just drops to the collapsed section).
  const toggleMute = useCallback(
    (g: StatusGroup, isMuted: boolean) => {
      const name = g.poster_name || `+${g.poster_phone}`;
      Alert.alert(
        isMuted ? tf('إلغاء كتم حالات {}؟', name) : tf('كتم حالات {}؟', name),
        isMuted ? t('ستظهر تحديثات حالته مرة أخرى في الأعلى') : t('لن تظهر تحديثات حالته في الأعلى'),
        [
          { text: t('إلغاء'), style: 'cancel' },
          {
            text: isMuted ? t('إلغاء الكتم') : t('كتم'),
            onPress: () => {
              const call = isMuted ? chatService.unmuteStatus : chatService.muteStatus;
              call(g.poster_phone)
                .then(() => fetchStatuses(true))
                .catch(() => {});
            },
          },
        ]
      );
    },
    [fetchStatuses]
  );

  // When a ring finishes, the viewer asks for the next unviewed group —
  // WhatsApp slides straight into the next contact's story.
  const requestNextGroup = useCallback(
    (finished: StatusGroup): StatusGroup | null => {
      const queue = viewerQueue.filter((g) => g.poster_phone !== finished.poster_phone);
      setViewerQueue(queue);
      return queue[0] ?? null;
    },
    [viewerQueue]
  );

  // Forward an own-status to a chat — the API needs a conversation id; the
  // simplest picker: show recent chats in an Alert (≤6 buttons).
  const forwardStatus = useCallback(async (status: StatusItem) => {
    try {
      const res = await chatService.getConversations({ per_page: 50 });
      const convs = (res?.conversations || []).filter(
        (c) => !c.contact_jid?.endsWith('@newsletter')
      );
      if (!convs.length) return;
      Alert.alert(t('إعادة توجيه الحالة'), t('اختر المحادثة'), [
        ...convs.slice(0, 6).map((c) => ({
          text: c.contact_name || c.contact_phone || t('محادثة'),
          onPress: () => {
            chatService
              .forwardStatus(status.id, c.id)
              .then((r) => {
                if (r?.success) Alert.alert(t('تم'), t('تمت إعادة توجيه الحالة'));
                else Alert.alert(t('خطأ'), r?.message || t('فشلت إعادة التوجيه'));
              })
              .catch(() => Alert.alert(t('خطأ'), t('فشلت إعادة التوجيه')));
          },
        })),
        { text: t('إلغاء'), style: 'cancel' as const },
      ]);
    } catch {}
  }, []);

  // Reshare — the viewer downloaded the media already; route by kind:
  // image/video → MediaComposerModal (caption + trim + crop + stickers),
  // voice → composer seeded with the clip, text → composer seeded.
  const handleReshare = useCallback(
    (seed: {
      mode: 'text' | 'media' | 'voice';
      text?: string;
      bgColor?: string;
      font?: number;
      media?: PendingMedia;
    }) => {
      if (seed.mode === 'text') {
        setComposerSeed({ text: seed.text || '', bgColor: seed.bgColor, font: seed.font });
        setComposer('text');
        return;
      }
      if (!seed.media) return;
      if (seed.mode === 'voice') {
        setComposerSeed({
          media: {
            uri: seed.media.uri,
            kind: 'voice',
            mimeType: seed.media.mimeType,
            name: seed.media.name,
          },
        });
        setComposer('media'); // shared-file UI renders the voice preview
        return;
      }
      setEditMedia(seed.media);
      setEditQueue([]);
      setEditQueueTotal(1);
      setStatusMentions([]);
      setStatusMusic(null);
    },
    []
  );

  // Every post enters the upload queue — «حالتي» shows it instantly with
  // progress and the pump retries on its own (WhatsApp never posts inline).
  const postOneStatus = useCallback(
    (
      m: PendingMedia,
      caption: string,
      spec: MediaEditSpec | null,
      mentions?: string[],
      music?: { uri: string; name?: string; mimeType?: string } | null,
      segment?: { group: string; index: number; count: number }
    ) => {
      statusOutbox.submit({
        kind: m.type === 'video' ? 'video' : 'image',
        caption,
        file: { uri: m.uri, name: m.name, mimeType: m.mimeType },
        editSpec: spec,
        privacy,
        mentions,
        music: music ?? undefined,
        segmentGroup: segment?.group,
        segmentIndex: segment?.index,
        segmentCount: segment?.count,
      });
    },
    [privacy]
  );

  // Edited media (caption/trim/crop) posts as OUR status — editSpec is
  // applied server-side exactly like chat media edits. Videos over 30s
  // auto-split into ≤30s segments like WhatsApp.
  const sendEdited = useCallback(
    (caption: string, editSpec: MediaEditSpec | null) => {
      const m = editMedia;
      if (!m) return;
      const [next, ...rest] = editQueue;
      // Mentions + music belong to this item — the next queued editor
      // starts clean.
      const itemMentions = statusMentions.map((x) => x.phone);
      const itemMusic = statusMusic;
      setStatusMentions([]);
      setStatusMusic(null);
      setEditMedia(next ?? null);
      setEditQueue(rest);
      if (!next) {
        setEditQueueTotal(0);
        setCameraVisible(false);
        setCameraPaused(false);
      }
      const dur = editSpec?.duration ?? m.durationSec ?? 0;
      const start = editSpec?.trimStart ?? 0;
      const end = editSpec?.trimEnd ?? dur;
      const len = Math.max(0, end - start);
      if (m.type === 'video' && len > STATUS_VIDEO_LIMIT) {
        const segs = Math.ceil(len / STATUS_VIDEO_LIMIT);
        const group = `sg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        for (let i = 0; i < segs; i++) {
          // Mentions + music ride only the first segment — mentioning
          // in every 30s chunk would spam each contact's DM alert.
          postOneStatus(m, i === 0 ? caption.trim() : '', {
            ...(editSpec ?? {}),
            // The server only treats trimEnd as a cut when it knows the
            // source duration. An UNEDITED long video arrives with spec=null,
            // so without injecting duration segment 0 was posted full-length.
            duration: Number(dur.toFixed(2)),
            trimStart: start + i * STATUS_VIDEO_LIMIT,
            trimEnd: Math.min(start + (i + 1) * STATUS_VIDEO_LIMIT, end),
          }, i === 0 ? itemMentions : undefined, i === 0 ? itemMusic : undefined,
          { group, index: i, count: segs });
        }
      } else {
        postOneStatus(m, caption.trim(), editSpec, itemMentions, itemMusic);
      }
    },
    [editMedia, editQueue, postOneStatus, statusMentions, statusMusic]
  );

  // Music sticker — pick an audio track; the server muxes it into the
  // story (image becomes a still-frame video, video's audio is replaced).
  const pickStatusMusic = useCallback(async () => {
    try {
      const DocPicker = await import('expo-document-picker');
      const res = await DocPicker.getDocumentAsync({
        type: 'audio/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets?.length) return;
      const a = res.assets[0];
      setStatusMusic({
        uri: a.uri,
        name: a.name || a.uri.split('/').pop() || 'music.mp3',
        mimeType: a.mimeType || 'audio/mpeg',
      });
    } catch {
      Alert.alert(t('خطأ'), t('تعذر اختيار الملف الصوتي'));
    }
  }, []);

  // WhatsApp's "couldn't send" affordance — retry parked posts; jobs whose
  // cached media vanished are dropped unretriable.
  const retryFailedPosts = useCallback(async () => {
    if (retrying) return;
    setRetrying(true);
    const r = await statusOutbox.retryAll();
    setRetrying(false);
    if (r.sent > 0) fetchStatuses(true);
    if (r.dropped > 0) Alert.alert(t('تنبيه'), t('بعض الحالات فقدت ملفاتها من الجهاز وتم تجاهلها'));
    if (r.failed > 0) Alert.alert(t('خطأ'), t('تعذر نشر بعض الحالات — حاول مرة أخرى'));
  }, [retrying, fetchStatuses]);

  const sections = useMemo(() => {
    const out: { title: string; data: Row[]; muted?: boolean }[] = [];
    // «حالتي» is ALWAYS visible — empty it invites posting (WhatsApp shows
    // the + avatar even with no stories).
    out.push({ title: t('حالتي'), data: [{ kind: 'mine', items: mine }] });
    if (recent.length > 0) {
      out.push({
        title: t('الحالات الحديثة'),
        data: recent.map((g) => ({ kind: 'group' as const, group: g, seen: false, muted: false })),
      });
    }
    if (viewed.length > 0) {
      out.push({
        title: t('تمت مشاهدتها'),
        data: viewed.map((g) => ({ kind: 'group' as const, group: g, seen: true, muted: false })),
      });
    }
    if (muted.length > 0) {
      out.push({
        title: t('الحالات التي تم كتمها'),
        muted: true,
        data: mutedOpen
          ? muted.map((g) => ({ kind: 'group' as const, group: g, seen: true, muted: true }))
          : [],
      });
    }
    return out;
  }, [mine, recent, viewed, muted, mutedOpen]);

  const renderRow = useCallback(
    ({ item }: { item: Row }) => {
      if (item.kind === 'mine') {
        const latest = item.items[0];
        const empty = item.items.length === 0;
        // Pending posts ride the ring exactly like WhatsApp — newest job's
        // thumbnail is the face; its arc fills green with upload pct.
        const newestJob = queueJobs.length ? queueJobs[queueJobs.length - 1] : null;
        const pendingThumb = newestJob
          ? {
              id: 0,
              type: newestJob.kind,
              body: newestJob.kind === 'text' ? newestJob.text : newestJob.caption,
              media_url: newestJob.file?.uri ?? null,
              background_color: newestJob.backgroundColor,
            }
          : null;
        const uploadingJob = queueJobs.find((j) => j.state === 'uploading');
        const hasFailed = queueJobs.some((j) => j.state === 'failed');
        return (
          <View>
          <View style={[styles.row, dark && dl.row]}>
            <TouchableOpacity
              style={styles.rowMain}
              onPress={openMine}
              onLongPress={() => setComposer('text')}
              activeOpacity={0.7}
            >
              {empty && !newestJob ? (
                <EmptyStatusRing uri={resolveUrl(null)} name={t('حالتي')} />
              ) : (
                <StatusRing
                  uri={resolveUrl(latest?.poster_avatar)}
                  name={t('حالتي')}
                  count={item.items.length}
                  items={item.items}
                  item={latest}
                  token={token}
                  seen={item.items.every((i) => i.viewed_at || i.deleted_at)}
                  showAdd
                  pending={queueJobs.map((j) => ({ state: j.state, pct: j.pct }))}
                  pendingItem={pendingThumb}
                  pendingState={newestJob ? { pct: newestJob.pct, state: newestJob.state } : null}
                />
              )}
              <View style={styles.rowText}>
                <Text style={[styles.rowName, dark && dl.rowName]}>{t('حالتي')}</Text>
                <Text style={[styles.rowSub, dark && dl.rowSub]}>
                  {uploadingJob
                    ? uploadingJob.pct >= 100
                      ? t('جاري النشر…')
                      : tf('جاري الرفع… {}%', Math.round(uploadingJob.pct))
                    : hasFailed
                      ? t('فشل النشر — اضغط لإعادة المحاولة')
                      : empty && !newestJob
                        ? t('اضغط لإضافة تحديث للحالة')
                        : newestJob
                          ? newestJob.staging
                            ? newestJob.pct > 0
                              ? tf('جاري التجهيز… {}%', Math.round(newestJob.pct))
                              : t('جاري تجهيز الملف…')
                            : t('في قائمة الإرسال…')
                          : fmtTime(latest?.posted_at)}
                </Text>
              </View>
            </TouchableOpacity>
            {/* WhatsApp's twin composer entries on the status tab — text
                (قلم) and camera (صورة/فيديو). Voice rides inside the text
                composer's hold-mic… here it's a third chip. */}
            <View style={styles.composerBtns}>
              <TouchableOpacity
                style={styles.composerChip}
                onPress={() => setComposer('text')}
                hitSlop={6}
              >
                <Ionicons name="create" size={16} color="#FFFFFF" />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.composerChip}
                onPress={() => setCameraVisible(true)}
                hitSlop={6}
              >
                <Ionicons name="camera" size={16} color="#FFFFFF" />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.composerChip}
                onPress={() => setComposer('voice')}
                hitSlop={6}
              >
                <Ionicons name="mic" size={16} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
          </View>
          {/* Upload queue strip — every pending post lists under حالتي
              with its own thumbnail + state, like WhatsApp's sending
              stories. Failed jobs tap-to-retry; long-press discards. */}
          {queueJobs.length > 0 && (
            <View style={[styles.failedBar, dark && dl.failedBar, { flexDirection: 'column', alignItems: 'stretch' }]}>
              {queueJobs.map((j) => (
                <TouchableOpacity
                  key={j.id}
                  style={styles.jobRow}
                  activeOpacity={0.75}
                  onPress={() => (j.state === 'failed' ? statusOutbox.retry(j.id) : undefined)}
                  onLongPress={() =>
                    Alert.alert(t('تجاهل هذه الحالة؟'), '', [
                      { text: t('إلغاء'), style: 'cancel' },
                      { text: t('تجاهل'), style: 'destructive', onPress: () => statusOutbox.remove(j.id) },
                    ])
                  }
                >
                  <View style={styles.jobThumb}>
                    {j.file?.uri && j.kind === 'image' ? (
                      <Image source={{ uri: j.file.uri }} style={styles.jobThumbImg} />
                    ) : j.kind === 'text' ? (
                      <View style={[styles.jobThumbImg, { backgroundColor: j.backgroundColor || '#075E54', alignItems: 'center', justifyContent: 'center', padding: 3 }]}>
                        <Text numberOfLines={3} style={{ color: '#FFF', fontSize: 5.5, textAlign: 'center' }}>
                          {j.text}
                        </Text>
                      </View>
                    ) : (
                      <Ionicons
                        name={j.kind === 'video' ? 'videocam' : 'mic'}
                        size={15}
                        color="#FFFFFF"
                      />
                    )}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.jobLabel, dark && dl.rowName]} numberOfLines={1}>
                      {j.kind === 'text'
                        ? (j.text || '').slice(0, 40)
                        : j.caption
                          ? j.caption.slice(0, 40)
                          : `${t(j.kind === 'video' ? 'حالة فيديو' : j.kind === 'voice' ? 'حالة صوتية' : 'حالة صورة')}${
                              (j.segmentCount ?? 0) > 1
                                ? ` · ${tf('جزء {} من {}', (j.segmentIndex ?? 0) + 1, j.segmentCount || 0)}`
                                : ''
                            }`}
                    </Text>
                    <Text style={[styles.jobState, j.state === 'failed' && { color: '#E53935' }]} numberOfLines={1}>
                      {j.state === 'uploading'
                        ? j.pct >= 100
                          ? t('جاري النشر…')
                          : tf('جاري الرفع… {}%', Math.round(j.pct))
                        : j.state === 'queued'
                          ? j.staging
                            ? j.pct > 0
                              ? tf('جاري التجهيز… {}%', Math.round(j.pct))
                              : t('جاري تجهيز الملف…')
                            : t('في قائمة الإرسال…')
                          : j.last_error || t('فشل — اضغط لإعادة المحاولة')}
                    </Text>
                  </View>
                  {j.state === 'uploading' ? (
                    <ActivityIndicator size="small" color="#25D366" />
                  ) : j.state === 'failed' ? (
                    <Ionicons name="refresh" size={16} color="#E53935" />
                  ) : (
                    <Ionicons name="time-outline" size={16} color={dark ? ChatDark.meta : '#8696A0'} />
                  )}
                </TouchableOpacity>
              ))}
              {queueJobs.some((j) => j.state === 'failed') && !retrying ? (
                <View style={styles.jobActions}>
                  <TouchableOpacity onPress={() => void retryFailedPosts()} hitSlop={8}>
                    <Text style={styles.failedBtn}>{t('إعادة محاولة الكل')}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() =>
                      Alert.alert(t('تجاهل الحالات الفاشلة؟'), '', [
                        { text: t('إلغاء'), style: 'cancel' },
                        {
                          text: t('تجاهل'),
                          style: 'destructive',
                          onPress: () =>
                            queueJobs.forEach((j) => j.state === 'failed' && statusOutbox.remove(j.id)),
                        },
                      ])
                    }
                    hitSlop={8}
                  >
                    <Text style={styles.failedBtnDim}>{t('تجاهل الفاشلة')}</Text>
                  </TouchableOpacity>
                </View>
              ) : retrying ? (
                <ActivityIndicator size="small" color="#E53935" style={{ marginTop: 6 }} />
              ) : null}
            </View>
          )}
          </View>
        );
      }
      const g = item.group;
      const name = g.poster_name || `+${g.poster_phone}`;
      const opening = openingPhone === g.poster_phone;
      // Queue order = what WhatsApp plays next: remaining recent first
      // (this poster excluded), then viewed.
      const queue = item.muted
        ? muted.filter((x) => x.poster_phone !== g.poster_phone)
        : item.seen
          ? viewed.filter((x) => x.poster_phone !== g.poster_phone)
          : [...recent.filter((x) => x.poster_phone !== g.poster_phone), ...viewed];
      return (
        <TouchableOpacity
          style={[styles.row, dark && dl.row]}
          onPress={() => openGroup(g, queue)}
          onLongPress={() => toggleMute(g, item.muted)}
          activeOpacity={0.7}
          disabled={opening}
        >
          <StatusRing
            uri={resolveUrl(g.poster_avatar)}
            name={name}
            count={g.count}
            items={g.items?.length ? g.items : null}
            item={g.items?.[0] ?? g.thumb ?? null}
            token={token}
            seen={item.seen}
          />
          <View style={styles.rowText}>
            <View style={styles.nameRow}>
              <Text style={[styles.rowName, dark && dl.rowName, { flex: 1 }]} numberOfLines={1}>
                {name}
              </Text>
              {g.has_deleted ? (
                <View style={[styles.deletedBadge, dark && dl.deletedBadge]}>
                  <Text style={styles.deletedBadgeText}>{t('فيها محذوفة')}</Text>
                </View>
              ) : null}
              {item.muted ? (
                <MaterialCommunityIcons
                  name="volume-off"
                  size={14}
                  color={dark ? ChatDark.meta : '#8696A0'}
                />
              ) : null}
            </View>
            <Text style={[styles.rowSub, dark && dl.rowSub]}>
              {opening ? t('جاري التحميل…') : fmtTime(g.latest_at)}
            </Text>
          </View>
        </TouchableOpacity>
      );
    },
    [
      openGroup,
      openMine,
      openingPhone,
      dark,
      recent,
      viewed,
      muted,
      toggleMute,
      styles,
      dl,
      token,
      queueJobs,
      retrying,
      retryFailedPosts,
    ]
  );

  const empty = !loading && sections.length <= 1 && mine.length === 0;

  return (
    <View style={[styles.root, dark && dl.root]}>
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={Colors.primary} />
        </View>
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(item, i) =>
            item.kind === 'mine' ? 'mine' : `g-${item.group.poster_phone}-${i}`
          }
          renderItem={renderRow}
          renderSectionHeader={({ section }) => {
            if (section.muted) {
              return (
                <Pressable
                  style={styles.mutedHeader}
                  onPress={() => setMutedOpen((o) => !o)}
                >
                  <Text style={[styles.sectionHeader, dark && dl.sectionHeader, { flex: 1 }]}>
                    {section.title} ({muted.length})
                  </Text>
                  <Ionicons
                    name={mutedOpen ? 'chevron-down' : dirIcon('chevron-back', 'chevron-forward')}
                    size={16}
                    color={dark ? ChatDark.meta : '#8696A0'}
                  />
                </Pressable>
              );
            }
            return (
              <Text style={[styles.sectionHeader, dark && dl.sectionHeader]}>{section.title}</Text>
            );
          }}
          stickySectionHeadersEnabled={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                fetchStatuses(true);
              }}
              colors={[Colors.primary]}
              tintColor={dark ? ChatDark.meta : Colors.primary}
            />
          }
          ListEmptyComponent={
            empty ? (
              <View style={styles.center}>
                <MaterialCommunityIcons
                  name="circle-outline"
                  size={64}
                  color={dark ? ChatDark.meta : '#C4CCD1'}
                />
                <Text style={[styles.emptyTitle, dark && dl.emptyTitle]}>{t('لا توجد حالات حالياً')}</Text>
                <Text style={[styles.emptySub, dark && dl.emptySub]}>
                  {error || t('حالات جهات الاتصال خلال آخر ٢٤ ساعة ستظهر هنا')}
                </Text>
              </View>
            ) : undefined
          }
          contentContainerStyle={styles.listContent}
        />
      )}

      <StatusViewer
        visible={!!viewerGroup}
        group={viewerGroup}
        token={token}
        onClose={() => {
          setViewerGroup(null);
          setViewerQueue([]);
          if (viewerMine) setViewerMine(false);
        }}
        onItemViewed={handleItemViewed}
        onRequestNext={requestNextGroup}
        onForward={forwardStatus}
        onReshare={handleReshare}
        // Composer/editor overlays sit ON TOP of the still-visible viewer —
        // freeze playback + auto-advance underneath them until they close.
        suspended={composer !== null || editMedia !== null}
      />

      <StatusComposer
        visible={composer !== null}
        mode={composer ?? 'text'}
        privacy={privacy}
        initialMedia={composerSeed?.media ?? null}
        initialText={composerSeed?.text ?? null}
        initialBgColor={composerSeed?.bgColor ?? null}
        initialFont={composerSeed?.font ?? null}
        onClose={() => {
          setComposer(null);
          setComposerSeed(null);
        }}
        onPosted={() => fetchStatuses(true)}
      />

      {cameraVisible ? (
        <CameraCaptureModal
          visible={cameraVisible}
          paused={cameraPaused}
          onClose={() => {
            setCameraVisible(false);
            setCameraPaused(false);
          }}
          onCaptured={(media) => {
            // Camera stays mounted underneath — the editor fades over it and
            // cancelling returns to a live camera.
            setCameraPaused(true);
            setEditMedia(media);
            setEditQueue([]);
            setEditQueueTotal(1);
            setStatusMentions([]);
            setStatusMusic(null);
          }}
          onCapturedQueue={(items) => {
            setEditQueue(items);
            setEditQueueTotal(items.length + 1);
          }}
        />
      ) : null}

      {editMedia ? (
        <MediaComposerModal
          media={editMedia}
          recipientName={t('حالتي')}
          queueIndex={editQueueTotal - editQueue.length - 1}
          queueLength={editQueueTotal}
          onClose={() => {
            // Cancel drops the whole batch — WhatsApp does the same.
            setEditMedia(null);
            setEditQueue([]);
            setEditQueueTotal(0);
            setCameraPaused(false);
          }}
          onSend={sendEdited}
          mentionChips={statusMentions}
          onMentionPress={() => setMentionPickOpen(true)}
          onMentionRemove={(phone) =>
            setStatusMentions((cur) => cur.filter((x) => x.phone !== phone))
          }
          musicChip={statusMusic ? { name: statusMusic.name || 'music' } : null}
          onMusicPress={() => void pickStatusMusic()}
          onMusicRemove={() => setStatusMusic(null)}
        />
      ) : null}

      <StatusMentionPicker
        visible={mentionPickOpen}
        selected={statusMentions}
        onChange={setStatusMentions}
        onClose={() => setMentionPickOpen(false)}
      />
    </View>
  );
};

const baseStyles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    paddingTop: 60,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#111B21',
    marginTop: 16,
  },
  emptySub: {
    fontSize: 13.5,
    color: '#8696A0',
    textAlign: 'center',
    marginTop: 6,
    lineHeight: 20,
  },
  listContent: {
    paddingBottom: 24,
  },
  sectionHeader: {
    paddingHorizontal: 16,
    paddingTop: 18,
    paddingBottom: 6,
    fontSize: 13.5,
    fontWeight: '700',
    color: '#8696A0',
    textAlign: 'right',
  },
  mutedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 16,
  },
  row: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 9,
    gap: 12,
    // Same hairline the chat list uses under each conversation row.
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E9EDEF',
  },
  rowMain: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    flex: 1,
    gap: 12,
  },
  rowText: {
    flex: 1,
    alignItems: 'flex-end',
  },
  rowName: {
    fontSize: 16,
    fontWeight: '600',
    color: '#111B21',
  },
  rowSub: {
    fontSize: 13,
    color: '#8696A0',
    marginTop: 2,
  },
  nameRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    alignSelf: 'stretch',
    gap: 6,
  },
  deletedBadge: {
    backgroundColor: 'rgba(229,57,53,0.12)',
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  deletedBadgeText: {
    color: '#e53935',
    fontSize: 10,
    fontWeight: '800',
  },
  composerBtns: {
    flexDirection: 'row',
    gap: 8,
  },
  composerChip: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  failedBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 12,
    marginBottom: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: 'rgba(229,57,53,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(229,57,53,0.25)',
  },
  failedText: { flex: 1, color: '#B3261E', fontSize: 12.5, fontWeight: '700' },
  failedBtn: { color: '#B3261E', fontSize: 12.5, fontWeight: '800' },
  failedBtnDim: { color: '#8696A0', fontSize: 12.5, fontWeight: '700' },
  jobRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 6,
  },
  jobThumb: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: '#667781',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  jobThumbImg: { width: 34, height: 34 },
  jobLabel: { color: '#111B21', fontSize: 12.5, fontWeight: '700' },
  jobState: { color: '#8696A0', fontSize: 11, marginTop: 1 },
  jobActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 16, paddingTop: 4 },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  root: { backgroundColor: ChatDark.bg },
  emptyTitle: { color: ChatDark.text },
  emptySub: { color: ChatDark.meta },
  sectionHeader: { color: ChatDark.meta },
  row: { borderBottomColor: ChatDark.hairline },
  rowName: { color: ChatDark.text },
  rowSub: { color: ChatDark.meta },
  deletedBadge: { backgroundColor: 'rgba(229,57,53,0.22)' },
  failedBar: { backgroundColor: 'rgba(229,57,53,0.14)', borderColor: 'rgba(229,57,53,0.35)' },
});
