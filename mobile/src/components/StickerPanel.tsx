import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { chatService } from '../services/chatService';
import { resolveUrl } from '../services/media';
import { localDb } from '../services/localDb';
import { StickerItem } from '../types/crm';
import { Colors, ChatDark } from '../constants/theme';
import { t, useDirStyles } from '../services/i18n';

const COLS = 5;
const CACHE_KEY = 'sticker_library_v1';

interface StickerPanelProps {
  dark?: boolean;
  height: number;
  /** Set when the user already sent something — rows re-rank on next open. */
  onPick: (sticker: StickerItem) => void;
}

/**
 * WhatsApp's sticker tab: favorites pinned on top, everything else ranked by
 * recency. The backend auto-collects every sticker passing through the
 * tenant's chats (deduped by content hash), so «كل استيكراتي» appear without
 * any import step. First paint rides the SQLite kv cache — reopening the
 * panel is instant even offline.
 */
export const StickerPanel: React.FC<StickerPanelProps> = memo(({ dark, height, onPick }) => {
  const styles = useDirStyles(baseStyles);
  const dl = useDirStyles(baseDl);
  const [stickers, setStickers] = useState<StickerItem[]>(() => {
    try {
      const raw = localDb.kvGet(CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });
  const [loading, setLoading] = useState(false);
  const loadedOnce = useRef(false);
  const syncRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncRetriesLeft = useRef(0);

  const refresh = useCallback(async () => {
    if (loading) return;
    setLoading(true);
    try {
      const res = await chatService.getStickers();
      if (res?.success && Array.isArray(res.stickers)) {
        setStickers(res.stickers);
        try {
          localDb.kvSet(CACHE_KEY, JSON.stringify(res.stickers));
        } catch {}
        // A phone-side sticker pull is in flight — the answer lands within
        // seconds when the phone is awake. Re-poll a few times so the fresh
        // collection materializes without the user reopening the panel.
        if (res.syncing && syncRetriesLeft.current > 0) {
          syncRetriesLeft.current -= 1;
          if (syncRetryTimer.current) clearTimeout(syncRetryTimer.current);
          syncRetryTimer.current = setTimeout(() => {
            loadedOnce.current = true;
            refresh();
          }, 8000);
        }
      }
    } catch {
    } finally {
      setLoading(false);
    }
  }, [loading]);

  useEffect(() => {
    if (!loadedOnce.current) {
      loadedOnce.current = true;
      syncRetriesLeft.current = 3;
      refresh();
    }
  }, [refresh]);

  useEffect(
    () => () => {
      if (syncRetryTimer.current) clearTimeout(syncRetryTimer.current);
    },
    [],
  );

  const removeSticker = useCallback((sticker: StickerItem) => {
    Alert.alert(t('إزالة هذا الملصق من المجموعة؟'), '', [
      { text: t('إلغاء'), style: 'cancel' },
      {
        text: t('إزالة'),
        style: 'destructive',
        onPress: () => {
          setStickers((prev) => {
            const next = prev.filter((s) => s.id !== sticker.id);
            try {
              localDb.kvSet(CACHE_KEY, JSON.stringify(next));
            } catch {}
            return next;
          });
          chatService.deleteSticker(sticker.id).catch(() => undefined);
        },
      },
    ]);
  }, []);

  const renderCell = useCallback(
    ({ item }: { item: StickerItem }) => {
      const uri = resolveUrl(item.media_url);
      if (!uri) return <View style={styles.cell} />;
      return (
        <TouchableOpacity
          style={styles.cell}
          activeOpacity={0.6}
          onPress={() => onPick(item)}
          onLongPress={() => removeSticker(item)}
          delayLongPress={350}
        >
          <Image source={{ uri }} style={styles.stickerImg} contentFit="contain" />
          {item.favorite ? (
            <View style={styles.favDot}>
              <Ionicons name="star" size={9} color="#FFB300" />
            </View>
          ) : null}
        </TouchableOpacity>
      );
    },
    [onPick, removeSticker, styles]
  );

  return (
    <View style={{ height }}>
      {stickers.length === 0 && loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={dark ? ChatDark.meta : Colors.primary} />
        </View>
      ) : stickers.length === 0 ? (
        <View style={styles.center}>
          <Ionicons name="happy-outline" size={40} color={dark ? ChatDark.meta : '#C4CCD1'} />
          <Text style={[styles.empty, dark && dl.empty]}>
            {t('لا ملصقات بعد — الملصقات اللي بتتبعت في المحادثات بتتجمع هنا تلقائيًا')}
          </Text>
        </View>
      ) : (
        <FlatList
          data={stickers}
          keyExtractor={(s) => String(s.id)}
          renderItem={renderCell}
          numColumns={COLS}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 4, paddingBottom: 8 }}
        />
      )}
    </View>
  );
});

StickerPanel.displayName = 'StickerPanel';

const baseStyles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 },
  empty: { marginTop: 10, fontSize: 13, color: '#8696A0', textAlign: 'center', lineHeight: 19 },
  cell: {
    flex: 1,
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 5,
    maxWidth: `${100 / COLS}%`,
  },
  stickerImg: { width: '100%', height: '100%' },
  favDot: {
    position: 'absolute',
    top: 4,
    right: 6,
    width: 15,
    height: 15,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});

const baseDl = StyleSheet.create({
  empty: { color: ChatDark.meta },
});
