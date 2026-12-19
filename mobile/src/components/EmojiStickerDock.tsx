import React, { useState } from 'react';
import { StyleProp, StyleSheet, TouchableOpacity, View, ViewStyle } from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { EmojiPanel } from './EmojiPanel';
import { StickerPanel } from './StickerPanel';
import { StickerItem } from '../types/crm';
import { Colors, ChatDark } from '../constants/theme';
import { useDirStyles } from '../services/i18n';

const TAB_H = 42;

/**
 * WhatsApp's emoji-keyboard dock: one panel area with an emoji/sticker tab
 * strip pinned at the bottom. Both panes stay mounted once first shown
 * (display:none) so tab switches never refetch or rebuild — same contract as
 * the media library's tab panes.
 */
export const EmojiStickerDock: React.FC<{
  height: number;
  onPick: (emoji: string) => void;
  onPickSticker: (sticker: StickerItem) => void;
  dark?: boolean;
}> = ({ height, onPick, onPickSticker, dark = false }) => {
  const styles = useDirStyles(baseStyles);
  const dl = useDirStyles(baseDl);
  const [tab, setTab] = useState<'emoji' | 'stickers'>('emoji');
  const [stickerEverShown, setStickerEverShown] = useState(false);
  if (tab === 'stickers' && !stickerEverShown) {
    setStickerEverShown(true);
  }

  const panelH = Math.max(120, height - TAB_H);
  const inactive = dark ? ChatDark.meta : '#8696A0';

  return (
    <View style={{ height }}>
      <View style={[styles.paneWrap, tab !== 'emoji' && styles.hidden]}>
        <EmojiPanel height={panelH} onPick={onPick} dark={dark} />
      </View>
      {stickerEverShown ? (
        <View style={[styles.paneWrap, tab !== 'stickers' && styles.hidden]}>
          <StickerPanel height={panelH} onPick={onPickSticker} dark={dark} />
        </View>
      ) : null}
      <View style={[styles.tabBar, dark && dl.tabBar]}>
        <TouchableOpacity
          style={[styles.tabBtn, tab === 'emoji' && (dark ? dl.tabActive : styles.tabActive)]}
          onPress={() => setTab('emoji')}
          activeOpacity={0.7}
        >
          <Ionicons
            name="happy-outline"
            size={22}
            color={tab === 'emoji' ? Colors.primary : inactive}
          />
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tabBtn, tab === 'stickers' && (dark ? dl.tabActive : styles.tabActive)]}
          onPress={() => setTab('stickers')}
          activeOpacity={0.7}
        >
          <MaterialCommunityIcons
            name="sticker-emoji"
            size={22}
            color={tab === 'stickers' ? Colors.primary : inactive}
          />
        </TouchableOpacity>
      </View>
    </View>
  );
};

/** Lazy-mount mirror of LazyEmojiPanel — mounts on first open, never unmounts. */
export const LazyEmojiStickerDock: React.FC<{
  open: boolean;
  height: number;
  onPick: (emoji: string) => void;
  onPickSticker: (sticker: StickerItem) => void;
  style?: StyleProp<ViewStyle>;
  dark?: boolean;
}> = ({ open, height, onPick, onPickSticker, style, dark = false }) => {
  const lazyStyles = useDirStyles(baseLazyStyles);
  const [everOpened, setEverOpened] = useState(open);
  if (open && !everOpened) {
    setEverOpened(true);
  }
  if (!everOpened) return null;
  return (
    <View style={[style, !open && lazyStyles.hidden]}>
      <EmojiStickerDock height={height} onPick={onPick} onPickSticker={onPickSticker} dark={dark} />
    </View>
  );
};

const baseStyles = StyleSheet.create({
  paneWrap: { flex: 1 },
  hidden: { display: 'none' },
  tabBar: {
    height: TAB_H,
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(0,0,0,0.08)',
  },
  tabBtn: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tabActive: { backgroundColor: 'rgba(0,168,132,0.08)' },
});

const baseDl = StyleSheet.create({
  tabBar: { borderTopColor: ChatDark.hairline },
  tabActive: { backgroundColor: 'rgba(0,168,132,0.16)' },
});

const baseLazyStyles = StyleSheet.create({
  hidden: { display: 'none' },
});
