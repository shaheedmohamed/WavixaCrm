import React, { useCallback, useEffect, useState } from 'react';
import { useAppChrome } from '../context/ChromeContext';
import { useDarkMode } from '../hooks/useDarkMode';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  FlatList,
  RefreshControl,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { chatService } from '../services/chatService';
import { Conversation, StarredMessageItem } from '../types/crm';
import { ChatAvatar } from '../components/ChatAvatar';
import { Colors, ChatDark} from '../constants/theme';
import { useAuth } from '../context/AuthContext';
import {
  docInfo,
  formatAudioSeconds,
  isAudioMessage,
  isDocMessage,
  mediaSrc,
  videoThumbSrc,
} from '../services/media';
import { dirIcon, dirStyles, t, tf, useDirStyles } from '../services/i18n';

interface StarredMessagesScreenProps {
  onBack: () => void;
  onOpenMessage: (conversation: Conversation, messageId: number | string) => void;
}

const chatTitleOf = (conv?: Conversation | null): string => {
  if (!conv) return t('محادثة');
  return (
    conv.contact_name ||
    (conv.contact_username ? `@${conv.contact_username}` : null) ||
    (conv.contact_phone ? `+${conv.contact_phone}` : t('عميل'))
  );
};

const formatDayTime = (iso?: string | null): string => {
  if (!iso) return '';
  try {
    const date = new Date(iso);
    const now = new Date();
    const isToday =
      date.getDate() === now.getDate() &&
      date.getMonth() === now.getMonth() &&
      date.getFullYear() === now.getFullYear();
    let hours = date.getHours();
    const minutes = date.getMinutes().toString().padStart(2, '0');
    const ampm = hours >= 12 ? t('م') : t('ص');
    hours = hours % 12 || 12;
    const hm = `${hours}:${minutes} ${ampm}`;
    if (isToday) return hm;
    const diffDays = Math.floor((now.getTime() - date.getTime()) / 86400000);
    if (diffDays === 1) return tf('أمس {}', hm);
    const y = date.getFullYear();
    const mo = (date.getMonth() + 1).toString().padStart(2, '0');
    const d = date.getDate().toString().padStart(2, '0');
    return `${d}/${mo}/${y} ${hm}`;
  } catch {
    return '';
  }
};

type IconName = keyof typeof Ionicons.glyphMap;

const typeIcon = (type?: string): { icon: IconName | ''; label: string } => {
  switch (type) {
    case 'image':
      return { icon: 'image-outline', label: t('صورة') };
    case 'video':
      return { icon: 'videocam-outline', label: t('فيديو') };
    case 'audio':
    case 'voice':
    case 'ptt':
      return { icon: 'mic-outline', label: t('رسالة صوتية') };
    case 'document':
      return { icon: 'document-outline', label: t('مستند') };
    case 'sticker':
      return { icon: 'happy-outline', label: t('ملصق') };
    case 'location':
      return { icon: 'location-outline', label: t('موقع') };
    case 'contact':
      return { icon: 'person-outline', label: t('جهة اتصال') };
    default:
      return { icon: '', label: '' };
  }
};

const previewText = (item: StarredMessageItem): { icon: IconName | ''; text: string } => {
  const ti = typeIcon(item.message_type);
  const body = (item.message || '').trim();
  const caption = (item.media_caption || '').trim();
  if (ti.icon) {
    return { icon: ti.icon, text: caption || ti.label };
  }
  return { icon: '', text: body || t('رسالة') };
};

/** WhatsApp-style media thumbnail at the row's trailing edge — real image
 *  previews for photos, poster+duration pill for videos, a colored ext
 *  card for documents and a mic tile for voice notes. */
const StarredThumb: React.FC<{ item: StarredMessageItem; token: string | null }> = ({ item, token }) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const dark = useDarkMode();
  const mt = item.message_type;

  if (mt === 'image' || mt === 'sticker' || mt === 'video') {
    const poster = mt === 'video' ? videoThumbSrc(item, token) : null;
    const uri = poster || mediaSrc(item, token);
    return (
      <View style={styles.thumbWrap}>
        {uri ? (
          <Image source={{ uri }} style={[styles.thumb, dark && dl.thumb]} contentFit="cover" />
        ) : (
          <View style={[styles.thumb, dark && dl.thumb, styles.thumbEmpty]}>
            <Ionicons
              name={mt === 'video' ? 'videocam-outline' : 'image-outline'}
              size={20}
              color={dark ? ChatDark.meta : '#8696A0'}
            />
          </View>
        )}
        {mt === 'video' ? (
          <View style={styles.thumbVideoPill}>
            <Ionicons name="videocam" size={10} color="#FFFFFF" />
            <Text style={styles.thumbVideoText}>
              {item.media_meta?.seconds ? formatAudioSeconds(item.media_meta.seconds) : t('فيديو')}
            </Text>
          </View>
        ) : null}
      </View>
    );
  }

  if (isDocMessage(item)) {
    const info = docInfo(item);
    return (
      <View style={[styles.thumb, dark && dl.thumb, styles.docThumb, { backgroundColor: info.color }]}>
        <Ionicons name="document-text-outline" size={16} color="rgba(255,255,255,0.85)" />
        <Text style={styles.docExt} numberOfLines={1}>{info.ext}</Text>
      </View>
    );
  }

  if (isAudioMessage(item)) {
    return (
      <View style={[styles.thumb, dark && dl.thumb, styles.audioThumb]}>
        <Ionicons name="mic" size={22} color="#7C4DFF" />
        {item.media_meta?.seconds ? (
          <Text style={styles.audioDur}>{formatAudioSeconds(item.media_meta.seconds)}</Text>
        ) : null}
      </View>
    );
  }

  if (mt === 'location') {
    return (
      <View style={[styles.thumb, dark && dl.thumb, styles.mapThumb]}>
        <Ionicons name="location" size={22} color="#00A884" />
      </View>
    );
  }

  return null;
};

export const StarredMessagesScreen: React.FC<StarredMessagesScreenProps> = ({
  onBack,
  onOpenMessage,
}) => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const dark = useDarkMode();
  const { token } = useAuth();
  const [items, setItems] = useState<StarredMessageItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [unstarring, setUnstarring] = useState(false);
  const { setHeader } = useAppChrome();

  const exitSelection = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, []);

  const toggleSelect = useCallback((item: StarredMessageItem) => {
    const id = String(item.id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      if (next.size === 0) setSelectionMode(false);
      return next;
    });
  }, []);

  const handleRowPress = useCallback(
    (item: StarredMessageItem) => {
      if (selectionMode) {
        toggleSelect(item);
        return;
      }
      const conv = item.conversation;
      if (conv) onOpenMessage(conv, item.id);
    },
    [selectionMode, toggleSelect, onOpenMessage]
  );

  const handleRowLongPress = useCallback(
    (item: StarredMessageItem) => {
      try {
        Vibration.vibrate(14);
      } catch {}
      if (!selectionMode) {
        setSelectionMode(true);
        setSelectedIds(new Set([String(item.id)]));
      } else {
        toggleSelect(item);
      }
    },
    [selectionMode, toggleSelect]
  );

  const handleToggleSelectAll = useCallback(() => {
    setSelectedIds((prev) => {
      if (prev.size === items.length && items.length > 0) {
        setSelectionMode(false);
        return new Set();
      }
      setSelectionMode(true);
      return new Set(items.map((it) => String(it.id)));
    });
  }, [items]);

  // Publish the shared shell header — selection mode swaps the config in
  // place; the bar itself never moves.
  useEffect(() => {
    setHeader(
      selectionMode
        ? {
            title: tf('{} محددة', selectedIds.size),
            sub: t('دوس على الرسايل لتحديدها أو إلغائها'),
            onBack: exitSelection,
            right: (
              <TouchableOpacity onPress={handleToggleSelectAll} style={dirStyles(baseStyles).selectAllBtn} hitSlop={8}>
                <MaterialCommunityIcons
                  name={
                    items.length > 0 && selectedIds.size === items.length
                      ? 'checkbox-multiple-blank-outline'
                      : 'checkbox-multiple-marked-outline'
                  }
                  size={22}
                  color="#FFFFFF"
                />
              </TouchableOpacity>
            ),
          }
        : {
            title: t('الرسائل المميزة'),
            sub: items.length > 0 ? tf('{} رسالة', items.length) : t('كل الرسائل المميزة بنجمة في النظام'),
            onBack,
            right: <Ionicons name="star" size={22} color="#FBBF24" style={dirStyles(baseStyles).headerStar} />,
          }
    );
    return () => setHeader(null);
  }, [selectionMode, selectedIds.size, items.length, onBack, exitSelection, handleToggleSelectAll, setHeader]);

  // The star endpoint is a toggle — every listed row is starred, so one call
  // per id strips it. Rows drop out of the list as each request lands.
  const handleUnstarSelected = useCallback(async () => {
    if (unstarring || selectedIds.size === 0) return;
    setUnstarring(true);
    const targets = items.filter((it) => selectedIds.has(String(it.id)));
    let failed = 0;
    for (const it of targets) {
      try {
        const res = await chatService.toggleStar(Number(it.id));
        if (res?.success) {
          setItems((prev) => prev.filter((x) => String(x.id) !== String(it.id)));
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
    }
    setUnstarring(false);
    exitSelection();
    if (failed > 0) {
      Alert.alert(t('تنبيه'), tf('تعذر إزالة التمييز من {} رسالة — حاول مرة أخرى', failed));
    }
  }, [unstarring, selectedIds, items, exitSelection]);

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    if (mode === 'refresh') setRefreshing(true);
    else setLoading(true);
    try {
      const res = await chatService.getStarredMessages();
      if (res?.success && Array.isArray(res.messages)) {
        setItems(res.messages);
      }
    } catch {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    Promise.resolve().then(() => load('initial'));
  }, [load]);

  // Hardware Back cancels selection first — closing the whole screen on the
  // first press feels like the app ate the user's multi-pick.
  useEffect(() => {
    if (!selectionMode) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      exitSelection();
      return true;
    });
    return () => sub.remove();
  }, [selectionMode, exitSelection]);

  const renderItem = useCallback(
    ({ item }: { item: StarredMessageItem }) => {
      const conv = item.conversation;
      const title = chatTitleOf(conv);
      const preview = previewText(item);
      const isSelected = selectedIds.has(String(item.id));
      const senderLabel =
        item.direction === 'outgoing'
          ? t('أنت')
          : item.sender_name ||
            (conv?.is_group ? title : null) ||
            title;

      return (
        <TouchableOpacity
          style={[dirStyles(baseStyles).row, dark && dirStyles(baseDl).row, isSelected && (dark ? dirStyles(baseDl).rowSelected : dirStyles(baseStyles).rowSelected)]}
          activeOpacity={0.65}
          onPress={() => handleRowPress(item)}
          onLongPress={() => handleRowLongPress(item)}
          delayLongPress={280}
        >
          <View style={dirStyles(baseStyles).rowInner}>
            {selectionMode && (
              <View style={[dirStyles(baseStyles).selectCircle, dark && dirStyles(baseDl).selectCircle, isSelected && dirStyles(baseStyles).selectCircleActive]}>
                {isSelected && <Ionicons name="checkmark" size={14} color="#FFFFFF" />}
              </View>
            )}

            <ChatAvatar
              conversation={{
                id: conv?.id ?? 0,
                contact_jid: conv?.contact_jid ?? '',
                contact_avatar: conv?.contact_avatar ?? null,
              }}
              title={title}
              size={46}
            />

            <View style={dirStyles(baseStyles).rowBody}>
              <View style={dirStyles(baseStyles).rowTop}>
                <Text style={[dirStyles(baseStyles).chatTitle, dark && dirStyles(baseDl).chatTitle]} numberOfLines={1}>
                  {title}
                  {conv?.is_group ? t('  (مجموعة)') : ''}
                </Text>
                <Text style={[dirStyles(baseStyles).timeText, dark && dirStyles(baseDl).timeText]}>{formatDayTime(item.timestamp)}</Text>
              </View>

              <View style={dirStyles(baseStyles).previewRow}>
                {preview.icon ? (
                  <Ionicons
                    name={preview.icon}
                    size={15}
                    color={dark ? ChatDark.textSub : '#667781'}
                    style={dirStyles(baseStyles).previewIcon}
                  />
                ) : null}
                <Text style={[dirStyles(baseStyles).previewText, dark && dirStyles(baseDl).previewText]} numberOfLines={2}>
                  {senderLabel}: {preview.text}
                </Text>
              </View>

              <View style={dirStyles(baseStyles).starMetaRow}>
                <Ionicons name="star" size={11} color="#F59E0B" />
                <Text style={[dirStyles(baseStyles).starMetaText, dark && dirStyles(baseDl).starMetaText]} numberOfLines={1}>
                  {item.starred_by?.name ? tf('ميّزها {}', item.starred_by.name) : t('رسالة مميزة')}
                  {item.starred_at ? ` • ${formatDayTime(item.starred_at)}` : ''}
                </Text>
              </View>
            </View>

            <StarredThumb item={item} token={token} />

            {!selectionMode && (
              <Ionicons name={dirIcon('chevron-back', 'chevron-forward')} size={17} color={dark ? ChatDark.meta : '#C2C9CE'} />
            )}
          </View>
        </TouchableOpacity>
      );
    },
    [handleRowPress, handleRowLongPress, selectionMode, selectedIds, token, dark,]
  );

  return (
    <View style={[styles.safeArea, dark && dl.safeArea]}>
      <StatusBar barStyle="light-content" />

      {/* Header lives in the fixed shell — config published via useAppChrome. */}

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={Colors.primary} />
          <Text style={[styles.centerText, dark && dl.centerText]}>{t('جاري تحميل الرسائل المميزة...')}</Text>
        </View>
      ) : items.length === 0 ? (
        <View style={styles.centerBox}>
          <View style={[styles.emptyStarWrap, dark && dl.emptyStarWrap]}>
            <Ionicons name="star-outline" size={44} color={dark ? ChatDark.meta : '#C2C9CE'} />
          </View>
          <Text style={[styles.emptyTitle, dark && dl.emptyTitle]}>{t('لا توجد رسائل مميزة')}</Text>
          <Text style={[styles.emptySub, dark && dl.emptySub]}>
            {t('اضغط مطولًا على أي رسالة داخل المحادثة ثم اختر «تمييز بنجمة» لتظهر هنا')}
          </Text>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => String(item.id)}
          renderItem={renderItem}
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={() => <View style={[styles.separator, dark && dl.separator]} />}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => load('refresh')}
              colors={[Colors.primary]}
              tintColor={Colors.primary}
            />
          }
          initialNumToRender={18}
          windowSize={9}
        />
      )}

      {selectionMode && (
        <View style={[styles.unstarBar, dark && dl.unstarBar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
          <TouchableOpacity
            style={[
              styles.unstarBtn,
              (unstarring || selectedIds.size === 0) && styles.unstarBtnDisabled,
            ]}
            onPress={handleUnstarSelected}
            disabled={unstarring || selectedIds.size === 0}
            activeOpacity={0.85}
          >
            {unstarring ? (
              <ActivityIndicator color="#FFFFFF" size="small" />
            ) : (
              <>
                <MaterialCommunityIcons name="star-off" size={19} color="#FFFFFF" />
                <Text style={styles.unstarBtnText}>
                  {t('إزالة التمييز (')}{selectedIds.size})
                </Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
};

const baseStyles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#F0F2F5',
  },
  header: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: Colors.headerBg,
    paddingBottom: 12,
    paddingHorizontal: 10,
    gap: 10,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleWrap: {
    flex: 1,
    alignItems: 'flex-end',
  },
  headerTitle: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'right',
  },
  headerSub: {
    color: 'rgba(255,255,255,0.72)',
    fontSize: 11.5,
    marginTop: 2,
  },
  headerStar: {
    marginLeft: 2,
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 12,
  },
  centerText: {
    fontSize: 13,
    color: '#667781',
  },
  emptyStarWrap: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#111B21',
  },
  emptySub: {
    fontSize: 13,
    color: '#667781',
    textAlign: 'center',
    lineHeight: 20,
  },
  listContent: {
    paddingVertical: 8,
  },
  row: {
    backgroundColor: '#FFFFFF',
  },
  rowSelected: {
    backgroundColor: '#E8F8F5',
  },
  selectCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: '#94A3B8',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },
  selectCircleActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  selectAllBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  unstarBar: {
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    paddingHorizontal: 14,
    paddingTop: 10,
    elevation: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.1,
    shadowRadius: 6,
  },
  unstarBtn: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Colors.primary,
    borderRadius: 14,
    height: 48,
  },
  unstarBtnDisabled: {
    opacity: 0.55,
  },
  unstarBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
  rowInner: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 11,
    gap: 12,
  },
  rowBody: {
    flex: 1,
    gap: 3,
  },
  rowTop: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  chatTitle: {
    flex: 1,
    fontSize: 15,
    fontWeight: '800',
    color: '#111B21',
    textAlign: 'right',
  },
  timeText: {
    fontSize: 11,
    color: '#8696A0',
  },
  previewRow: {
    flexDirection: 'row-reverse',
    alignItems: 'flex-start',
    gap: 5,
  },
  previewIcon: {
    marginTop: 1.5,
  },
  previewText: {
    flex: 1,
    fontSize: 13,
    color: '#54656F',
    textAlign: 'right',
    lineHeight: 18,
  },
  starMetaRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
  },
  starMetaText: {
    flex: 1,
    fontSize: 11,
    color: '#8696A0',
    textAlign: 'right',
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: '#E9EDEF',
    marginRight: 72,
  },
  thumbWrap: {
    position: 'relative',
  },
  thumb: {
    width: 56,
    height: 56,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: '#E9EDEF',
  },
  thumbEmpty: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbVideoPill: {
    position: 'absolute',
    bottom: 3,
    right: 3,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 6,
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  thumbVideoText: {
    color: '#FFFFFF',
    fontSize: 8.5,
    fontWeight: '700',
  },
  docThumb: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  docExt: {
    color: '#FFFFFF',
    fontSize: 9.5,
    fontWeight: '800',
  },
  audioThumb: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#EDE7F6',
    gap: 2,
  },
  audioDur: {
    fontSize: 9.5,
    fontWeight: '700',
    color: '#7C4DFF',
  },
  mapThumb: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#DFF3EC',
  },
});

// «الوضع الداكن» — نفس ChatDark palette المستخدمة في الشات والرئيسية.
const baseDl = StyleSheet.create({
  safeArea: { backgroundColor: ChatDark.bg },
  centerText: { color: ChatDark.textSub },
  emptyStarWrap: { backgroundColor: ChatDark.surface },
  emptyTitle: { color: ChatDark.text },
  emptySub: { color: ChatDark.textSub },
  row: { backgroundColor: ChatDark.surface },
  rowSelected: { backgroundColor: 'rgba(0,168,132,0.16)' },
  selectCircle: { backgroundColor: ChatDark.surface },
  unstarBar: { backgroundColor: ChatDark.surface, borderTopColor: ChatDark.hairline },
  chatTitle: { color: ChatDark.text },
  timeText: { color: ChatDark.meta },
  previewText: { color: ChatDark.textSub },
  starMetaText: { color: ChatDark.meta },
  separator: { backgroundColor: ChatDark.surfaceAlt },
  thumb: { backgroundColor: ChatDark.surfaceAlt },
});
