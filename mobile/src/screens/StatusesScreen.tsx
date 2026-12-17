import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { chatService } from '../services/chatService';
import { statusCache } from '../services/statusCache';
import { realtime } from '../services/realtime';
import { resolveUrl } from '../services/media';
import { StatusGroup, StatusItem, StatusPrivacy } from '../types/crm';
import { StatusViewer } from '../components/StatusViewer';
import { StatusRing, EmptyStatusRing } from '../components/StatusRing';
import { StatusComposer, ComposerMode } from '../components/StatusComposer';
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
  const [error, setError] = useState('');
  const { setHeader } = useAppChrome();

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

  const openMine = useCallback(async () => {
    if (mine.length === 0) {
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
    setViewerMine(true);
    setViewerQueue([]);
    setViewerGroup({
      poster_phone: '',
      poster_name: t('حالتي'),
      poster_avatar: items[0]?.poster_avatar || null,
      count: items.length,
      latest_at: items[0]?.posted_at || null,
      items,
    });
  }, [mine, mineHasMore]);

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
        return (
          <View style={[styles.row, dark && dl.row]}>
            <TouchableOpacity
              style={styles.rowMain}
              onPress={openMine}
              onLongPress={() => setComposer('text')}
              activeOpacity={0.7}
            >
              {empty ? (
                <EmptyStatusRing uri={resolveUrl(null)} name={t('حالتي')} />
              ) : (
                <StatusRing
                  uri={resolveUrl(latest?.poster_avatar)}
                  name={t('حالتي')}
                  count={item.items.length}
                  seen={item.items.every((i) => i.viewed_at || i.deleted_at)}
                  showAdd
                />
              )}
              <View style={styles.rowText}>
                <Text style={[styles.rowName, dark && dl.rowName]}>{t('حالتي')}</Text>
                <Text style={[styles.rowSub, dark && dl.rowSub]}>
                  {empty ? t('اضغط لإضافة تحديث للحالة') : fmtTime(latest?.posted_at)}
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
                onPress={() => setComposer('media')}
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
    [openGroup, openMine, openingPhone, dark, recent, viewed, muted, toggleMute, styles, dl]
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
      />

      <StatusComposer
        visible={composer !== null}
        mode={composer ?? 'text'}
        privacy={privacy}
        onClose={() => setComposer(null)}
        onPosted={() => fetchStatuses(true)}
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
});
