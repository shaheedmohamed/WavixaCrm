import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  FlatList,
  StyleProp,
  StyleSheet,
  Text,
  TouchableOpacity,
  Vibration,
  View,
  ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { getEmojiCategories } from '../data/emojiData';
import { emojiPrefs } from '../services/emojiPrefs';
import { Colors, ChatDark } from '../constants/theme';
import { dirStyles, t, useDirStyles } from '../services/i18n';

const COLS = 8;
const EMOJI_ROW_H = 46;
const HEADER_H = 34;
const VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 10 };

type Row =
  | { kind: 'header'; key: string; title: string; hint?: string }
  | { kind: 'emojis'; key: string; items: string[] };

interface Section {
  id: string;
  title: string;
  icon: string;
  hint?: string;
  items: string[];
}

interface EmojiPanelProps {
  /** WhatsApp-dark palette on the waDark wallpaper. */
  dark?: boolean;
  onPick: (emoji: string) => void;
  height: number;
}

const chunk = (arr: string[], size: number): string[][] => {
  const out: string[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

const EmojiRow = memo(function EmojiRow({
  items,
  onPick,
  onTogglePin,
}: {
  items: string[];
  onPick: (e: string) => void;
  onTogglePin: (e: string) => void;
}) {
  const styles = useDirStyles(baseStyles);
  return (
    <View style={styles.emojiRow}>
      {items.map((e) => (
        <TouchableOpacity
          key={e}
          style={styles.cell}
          activeOpacity={0.6}
          onPress={() => onPick(e)}
          onLongPress={() => onTogglePin(e)}
          delayLongPress={280}
        >
          <Text style={styles.emoji}>{e}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
});

export function EmojiPanel({ onPick, height, dark = false }: EmojiPanelProps) {
  const styles = useDirStyles(baseStyles);
  const [pinned, setPinned] = useState<string[]>(emojiPrefs.getPinned());
  const [recent, setRecent] = useState<string[]>(emojiPrefs.getRecent());
  const [activeTab, setActiveTab] = useState(0);
  const listRef = useRef<FlatList<Row>>(null);

  useEffect(() => {
    void emojiPrefs.init();
    return emojiPrefs.subscribe(() => {
      setPinned(emojiPrefs.getPinned());
      setRecent(emojiPrefs.getRecent());
    });
  }, []);

  const handlePick = useCallback(
    (e: string) => {
      emojiPrefs.recordUse(e);
      onPick(e);
    },
    [onPick],
  );

  const handleTogglePin = useCallback((e: string) => {
    try {
      Vibration.vibrate(12);
    } catch {}
    emojiPrefs.togglePinned(e);
  }, []);

  const { rows, tabs } = useMemo(() => {
    const sections: Section[] = [
      {
        id: '__pinned',
        title: t('مثبّتة'),
        icon: 'pin',
        hint: t('اضغط مطولاً على أي إيموجي لتثبيته هنا'),
        items: pinned,
      },
      ...(recent.length
        ? [{ id: '__recent', title: t('الأخيرة'), icon: 'time-outline', items: recent }]
        : []),
      ...getEmojiCategories().map((c) => ({
        id: c.id,
        title: c.title,
        icon: c.icon,
        items: c.emojis,
      })),
    ];

    const rows: Row[] = [];
    const tabs: { id: string; icon: string; rowIndex: number }[] = [];
    for (const s of sections) {
      if (!s.items.length) continue;
      tabs.push({ id: s.id, icon: s.icon, rowIndex: rows.length });
      rows.push({ kind: 'header', key: `h_${s.id}`, title: s.title, hint: s.hint });
      for (const rowItems of chunk(s.items, COLS)) {
        rows.push({ kind: 'emojis', key: `${s.id}_${rows.length}`, items: rowItems });
      }
    }
    return { rows, tabs };
  }, [pinned, recent]);

  // Cumulative offsets — getItemLayout must be O(1), FlatList queries it
  // for every row on mount.
  const { rowHeights, rowOffsets } = useMemo(() => {
    const heights: number[] = [];
    const offsets: number[] = [];
    let y = 0;
    for (const r of rows) {
      offsets.push(y);
      const h = r.kind === 'header' ? HEADER_H : EMOJI_ROW_H;
      heights.push(h);
      y += h;
    }
    return { rowHeights: heights, rowOffsets: offsets };
  }, [rows]);

  const getItemLayout = useCallback(
    (_: ArrayLike<Row> | null | undefined, index: number) => ({
      length: rowHeights[index] ?? EMOJI_ROW_H,
      offset: rowOffsets[index] ?? 0,
      index,
    }),
    [rowHeights, rowOffsets],
  );

  // Highlight the tab of whichever section is on screen while scrolling.
  const tabsRef = useRef(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { index?: number }[] }) => {
      const first = viewableItems?.[0]?.index ?? -1;
      if (first < 0) return;
      let t = 0;
      const list = tabsRef.current;
      for (let i = 0; i < list.length; i++) {
        if (list[i].rowIndex <= first) t = i;
      }
      setActiveTab(t);
    },
    [],
  );

  const scrollToTab = (tabIndex: number) => {
    setActiveTab(tabIndex);
    const t = tabs[tabIndex];
    if (!t) return;
    listRef.current?.scrollToIndex({ index: t.rowIndex, animated: true, viewPosition: 0 });
  };

  const renderRow = useCallback(
    ({ item }: { item: Row }) => {
      if (item.kind === 'header') {
        return (
          <View style={dirStyles(baseStyles).headerRow}>
            <Text style={[dirStyles(baseStyles).headerTitle, dark && dirStyles(baseStyles).headerTitleDark]}>{item.title}</Text>
            {item.hint ? (
              <Text style={dirStyles(baseStyles).headerHint} numberOfLines={1}>
                {item.hint}
              </Text>
            ) : null}
          </View>
        );
      }
      return <EmojiRow items={item.items} onPick={handlePick} onTogglePin={handleTogglePin} />;
    },
    [handlePick, handleTogglePin, dark],
  );

  return (
    <View style={[styles.panel, { height }, dark && styles.panelDark]}>
      <View style={[styles.tabBar, dark && styles.tabBarDark]}>
        {tabs.map((t, i) => (
          <TouchableOpacity
            key={t.id}
            style={styles.tabBtn}
            onPress={() => scrollToTab(i)}
            hitSlop={4}
          >
            <Ionicons
              name={t.icon as keyof typeof Ionicons.glyphMap}
              size={21}
              color={i === activeTab ? Colors.primary : '#8696A0'}
            />
          </TouchableOpacity>
        ))}
      </View>
      <FlatList
        ref={listRef}
        data={rows}
        renderItem={renderRow}
        keyExtractor={(r) => r.key}
        getItemLayout={getItemLayout}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={VIEWABILITY_CONFIG}
        initialNumToRender={14}
        maxToRenderPerBatch={12}
        windowSize={7}
        keyboardShouldPersistTaps="always"
        showsVerticalScrollIndicator={false}
      />
    </View>
  );
}

const baseStyles = StyleSheet.create({
  panel: {
    backgroundColor: '#F0F2F5',
    marginHorizontal: 6,
    marginTop: 2,
    marginBottom: 4,
    borderRadius: 18,
    overflow: 'hidden',
  },
  panelDark: {
    backgroundColor: ChatDark.surface,
  },
  tabBar: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 44,
    paddingHorizontal: 6,
    backgroundColor: '#E9EDEF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#D1D7DB',
  },
  tabBarDark: {
    backgroundColor: ChatDark.surfaceAlt,
    borderBottomColor: ChatDark.hairline,
  },
  tabBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    height: 44,
  },
  headerRow: {
    height: HEADER_H,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 8,
  },
  headerTitle: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#667781',
  },
  headerTitleDark: {
    color: ChatDark.meta,
  },
  headerHint: {
    fontSize: 10.5,
    color: '#9AA8B0',
    flex: 1,
    textAlign: 'left',
  },
  emojiRow: {
    height: EMOJI_ROW_H,
    flexDirection: 'row',
    alignItems: 'center',
  },
  cell: {
    flex: 1,
    height: EMOJI_ROW_H,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emoji: {
    fontSize: 24,
  },
});

/**
 * Mount-once wrapper: builds the panel on first `open`, then keeps it mounted
 * (hidden via display:none) so the emoji↔keyboard swap never pays the full
 * EmojiPanel mount cost again — that remount was a major jank source on
 * low-RAM devices (dataset rebuild + FlatList init on every toggle).
 */
export const LazyEmojiPanel: React.FC<{
  open: boolean;
  height: number;
  onPick: (emoji: string) => void;
  style?: StyleProp<ViewStyle>;
  dark?: boolean;
}> = ({ open, height, onPick, style, dark = false }) => {
  const lazyStyles = useDirStyles(baseLazyStyles);
  const [everOpened, setEverOpened] = useState(open);
  // Derived-state latch (react.dev/you-might-not-need-an-effect): the first
  // `open` flips this during render so the panel mounts in the same pass —
  // once mounted it stays mounted (hidden), killing the remount jank.
  if (open && !everOpened) {
    setEverOpened(true);
  }
  if (!everOpened) return null;
  return (
    <View style={[style, !open && lazyStyles.hidden]}>
      <EmojiPanel height={height} onPick={onPick} dark={dark} />
    </View>
  );
};

const baseLazyStyles = StyleSheet.create({
  hidden: { display: 'none' },
});
