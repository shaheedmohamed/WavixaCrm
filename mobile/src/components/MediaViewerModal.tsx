import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  ScrollView,
  Dimensions,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
} from 'react-native';
import { Image } from 'expo-image';
import { File, Paths } from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library/legacy';
import { Ionicons } from '@expo/vector-icons';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { useSharedValue } from 'react-native-reanimated';
import { ZoomableImage } from './ZoomableImage';
import { useSwipeDownDismiss } from '../hooks/useSwipeDownDismiss';
import { ChatDark } from '../constants/theme';
import { dirIcon, dirStyles, isRTL, locale, t, tf, useDirStyles } from '../services/i18n';

export interface GalleryMediaItem {
  id: string | number;
  uri: string;
  downloadUri?: string | null;
  kind: 'image' | 'video';
  caption?: string | null;
  senderName?: string | null;
  timestamp?: string | null;
}

interface MediaViewerModalProps {
  visible: boolean;
  items: GalleryMediaItem[];
  initialIndex: number;
  onClose: () => void;
  // Optional "open this item in its chat" affordance — the media library
  // passes it so a viewed photo/file can jump straight to its message.
  onOpenItemContext?: (item: GalleryMediaItem) => void;
}

const { width: SCREEN_W } = Dimensions.get('window');

export const MediaViewerModal: React.FC<MediaViewerModalProps> = ({
  visible,
  items,
  initialIndex,
  onClose,
  onOpenItemContext,
}) => {
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const filmstripRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const pagerRef = useRef<FlatList<GalleryMediaItem>>(null);
  // 1 while the visible page's image is zoomed — veto on pull-to-dismiss so
  // a vertical drag pans the photo instead of closing the viewer.
  const zoomedSV = useSharedValue(0);
  // JS mirror of zoomedSV — disables horizontal paging while a photo is
  // zoomed so drags pan the image instead of flipping pages.
  const [isZoomed, setIsZoomed] = useState(false);
  const { pan, containerStyle, reset } = useSwipeDownDismiss(onClose, {
    blockedSV: zoomedSV,
  });

  useEffect(() => {
    if (visible) {
      Promise.resolve().then(() => {
        setCurrentIndex(Math.max(0, Math.min(initialIndex, items.length - 1)));
        setIsZoomed(false);
      });
      zoomedSV.value = 0;
      reset();
    }
  }, [visible, initialIndex, items.length, reset, zoomedSV]);

  useEffect(() => {
    if (visible && filmstripRef.current && items.length > 0) {
      const itemWidth = 56;
      const screenWidth = Dimensions.get('window').width;
      const offset = Math.max(0, currentIndex * itemWidth - screenWidth / 2 + itemWidth / 2);
      filmstripRef.current.scrollTo({ x: offset, animated: true });
    }
  }, [currentIndex, visible, items.length]);

  /* eslint-disable react-hooks/immutability -- shared-value writes from JS
     callbacks are the standard reanimated bridge, not render mutation. */
  const handleScaleChange = useCallback(
    (scale: number) => {
      const z = scale > 1.03;
      zoomedSV.value = z ? 1 : 0;
      setIsZoomed(z);
    },
    [zoomedSV]
  );

  const handlePageSettled = useCallback(
    (e: { nativeEvent: { contentOffset: { x: number } } }) => {
      const idx = Math.round(e.nativeEvent.contentOffset.x / SCREEN_W);
      if (idx !== currentIndex) {
        zoomedSV.value = 0;
        setIsZoomed(false);
        setCurrentIndex(Math.max(0, Math.min(idx, items.length - 1)));
      }
    },
    [currentIndex, items.length, zoomedSV]
  );

  const jumpToPage = useCallback(
    (idx: number) => {
      pagerRef.current?.scrollToIndex({ index: idx, animated: true });
      zoomedSV.value = 0;
      setIsZoomed(false);
      setCurrentIndex(idx);
    },
    [zoomedSV]
  );
  /* eslint-enable react-hooks/immutability */

  const renderPage = useCallback(
    ({ item, index }: { item: GalleryMediaItem; index: number }) => (
      <View style={dirStyles(baseStyles).page}>
        {item.kind === 'image' ? (
          <ZoomableImage uri={item.uri} showControls onScaleChange={handleScaleChange} />
        ) : (
          <FullscreenVideo uri={item.uri} active={index === currentIndex} />
        )}
      </View>
    ),
    [handleScaleChange, currentIndex]
  );

  const getPageLayout = useCallback(
    (_: ArrayLike<GalleryMediaItem> | null | undefined, index: number) => ({
      length: SCREEN_W,
      offset: SCREEN_W * index,
      index,
    }),
    []
  );

  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<'ok' | 'err' | null>(null);
  const saveNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (!items || items.length === 0) return null;

  const clampedIndex = Math.max(0, Math.min(currentIndex, items.length - 1));
  const currentItem = items[clampedIndex] || items[0];
  if (!currentItem) return null;

  const flashSaveNote = (v: 'ok' | 'err') => {
    if (saveNoteTimer.current) clearTimeout(saveNoteTimer.current);
    setSaveNote(v);
    saveNoteTimer.current = setTimeout(() => setSaveNote(null), 2200);
  };

  // WhatsApp-style "Save to gallery": remote media is pulled to cache
  // first, then handed to MediaLibrary so it lands in the device gallery.
  const handleDownload = async () => {
    const dl = currentItem.downloadUri || currentItem.uri;
    if (!dl || saving) return;
    setSaving(true);
    try {
      const perm = await MediaLibrary.requestPermissionsAsync();
      if (!perm.granted) {
        flashSaveNote('err');
        return;
      }
      let localUri = dl;
      if (/^https?:/i.test(dl)) {
        const ext = currentItem.kind === 'video' ? 'mp4' : 'jpg';
        const dest = new File(Paths.cache, `wavixa_${Date.now()}.${ext}`);
        const f = await File.createDownloadTask(dl, dest).downloadAsync();
        if (!f) throw new Error('empty download');
        localUri = f.uri;
      }
      await MediaLibrary.saveToLibraryAsync(localUri);
      flashSaveNote('ok');
    } catch {
      flashSaveNote('err');
    } finally {
      setSaving(false);
    }
  };

  const formatTime = (ts?: string | null) => {
    if (!ts) return '';
    try {
      const d = new Date(ts);
      return d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Android modals sit in a separate view hierarchy — gestures inside
          need their own root view. */}
      <GestureHandlerRootView style={styles.gestureRoot}>
      <GestureDetector gesture={pan}>
        <Animated.View style={[styles.backdrop, containerStyle]}>
          <View style={[styles.headerBar, { paddingTop: Math.max(insets.top + 8, 18) }]}>
            <TouchableOpacity onPress={onClose} style={styles.headerBtn} hitSlop={12}>
              <Ionicons name={dirIcon('arrow-forward', 'arrow-back')} size={23} color="#FFFFFF" />
            </TouchableOpacity>

            <View style={styles.headerInfo}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {currentItem.senderName || t('الوسائط')}
              </Text>
              <Text style={styles.headerSub}>
                {formatTime(currentItem.timestamp)}{' '}
                {items.length > 1 ? tf('• ({} من {})', clampedIndex + 1, items.length) : ''}
              </Text>
            </View>

            {onOpenItemContext ? (
              <TouchableOpacity
                onPress={() => onOpenItemContext(currentItem)}
                style={[styles.headerBtn, isRTL() ? { marginLeft: 8 } : { marginRight: 8 }]}
                hitSlop={12}
              >
                <Ionicons name="chatbox-ellipses-outline" size={21} color="#FFFFFF" />
              </TouchableOpacity>
            ) : null}

            <TouchableOpacity onPress={handleDownload} style={styles.headerBtn} hitSlop={12}>
              {saving ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Ionicons name="download-outline" size={22} color="#FFFFFF" />
              )}
            </TouchableOpacity>
          </View>

          {saveNote ? (
            <View style={[styles.saveToast, { top: Math.max(insets.top + 8, 18) + 48 }]}>
              <Ionicons
                name={saveNote === 'ok' ? 'checkmark-circle' : 'alert-circle'}
                size={15}
                color={saveNote === 'ok' ? '#4ADE80' : '#F87171'}
              />
              <Text style={styles.saveToastText}>
                {saveNote === 'ok' ? t('اتحفظ في المعرض') : t('تعذر الحفظ')}
              </Text>
            </View>
          ) : null}

          <View style={styles.stage}>
            {/* Page order is the gallery order: items run old → new. The
                pager is physical (L→R) in both languages — direction comes
                from useDirStyles on the chrome around it, not the pages. */}
            <FlatList
              ref={pagerRef}
              style={styles.pager}
              key={`pager-${initialIndex}-${items.length}`}
              data={items}
              horizontal
              pagingEnabled
              initialScrollIndex={clampedIndex}
              getItemLayout={getPageLayout}
              keyExtractor={(it, idx) => `${it.id}-${idx}`}
              showsHorizontalScrollIndicator={false}
              scrollEnabled={!isZoomed}
              windowSize={3}
              maxToRenderPerBatch={1}
              initialNumToRender={1}
              onMomentumScrollEnd={handlePageSettled}
              onScrollToIndexFailed={(info) => {
                pagerRef.current?.scrollToOffset({
                  offset: info.averageItemLength * info.index,
                  animated: false,
                });
              }}
              renderItem={renderPage}
            />
          </View>

          {currentItem.caption ? (
            <View style={styles.captionBar}>
              <Text style={styles.captionText}>{currentItem.caption}</Text>
            </View>
          ) : null}

          {items.length > 1 && (
            <View style={[styles.filmstripContainer, { paddingBottom: Math.max(insets.bottom, 10) }]}>
              <ScrollView
                ref={filmstripRef}
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.filmstripScroll}
              >
                {items.map((it, idx) => {
                  const isActive = idx === clampedIndex;
                  return (
                    <TouchableOpacity
                      key={`${it.id}-${idx}`}
                      onPress={() => jumpToPage(idx)}
                      activeOpacity={0.8}
                      style={[
                        styles.thumbnailWrap,
                        isActive && styles.thumbnailActive,
                      ]}
                    >
                      {it.kind === 'image' ? (
                        <Image
                          source={{ uri: it.uri }}
                          style={styles.thumbnail}
                          contentFit="cover"
                        />
                      ) : (
                        <View style={styles.videoThumbBox}>
                          <Ionicons name="videocam" size={18} color="#FFFFFF" />
                        </View>
                      )}
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          )}
        </Animated.View>
      </GestureDetector>
      </GestureHandlerRootView>
    </Modal>
  );
};

const FullscreenVideo: React.FC<{ uri: string; active: boolean }> = ({ uri, active }) => {
  const styles = useDirStyles(baseStyles);
  const player = useVideoPlayer(uri, (p) => {
    p.play();
  });
  // Off-screen pages stay mounted inside the pager window — pause them so a
  // neighbouring clip doesn't keep playing audio while hidden.
  useEffect(() => {
    if (active) player.play();
    else player.pause();
  }, [player, active]);
  return <VideoView player={player} style={styles.mediaVideo} contentFit="contain" nativeControls />;
};

const baseStyles = StyleSheet.create({
  gestureRoot: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
    backgroundColor: ChatDark.bg,
    justifyContent: 'space-between',
  },
  headerBar: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 10,
    backgroundColor: 'rgba(12, 19, 23, 0.85)',
    zIndex: 20,
  },
  saveToast: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(0,0,0,0.75)',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 8,
    zIndex: 30,
  },
  saveToastText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
  headerBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerInfo: {
    flex: 1,
    alignItems: 'flex-end',
    marginHorizontal: 12,
  },
  headerTitle: {
    color: '#E9EDEF',
    fontSize: 14.5,
    fontWeight: '700',
    textAlign: 'right',
  },
  headerSub: {
    color: '#8696A0',
    fontSize: 11,
    marginTop: 1,
    textAlign: 'right',
  },
  stage: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
  },
  pager: {
    flex: 1,
    width: '100%',
  },
  page: {
    width: SCREEN_W,
    flex: 1,
  },
  mediaVideo: {
    width: '100%',
    height: '100%',
  },
  captionBar: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    backgroundColor: 'rgba(12, 19, 23, 0.88)',
  },
  captionText: {
    color: '#E9EDEF',
    fontSize: 13.5,
    textAlign: 'center',
  },
  filmstripContainer: {
    backgroundColor: 'rgba(12, 19, 23, 0.95)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#202C33',
    paddingTop: 8,
  },
  filmstripScroll: {
    paddingHorizontal: 12,
    gap: 8,
  },
  thumbnailWrap: {
    width: 48,
    height: 48,
    borderRadius: 6,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'transparent',
    opacity: 0.6,
    position: 'relative',
  },
  thumbnailActive: {
    borderColor: '#00A884',
    opacity: 1,
  },
  thumbnail: {
    width: '100%',
    height: '100%',
  },
  videoThumbBox: {
    flex: 1,
    backgroundColor: ChatDark.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
