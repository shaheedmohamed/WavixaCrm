/* eslint-disable react-hooks/immutability --
   Reanimated shared values are mutated inside keyboard worklets by design;
   the React Compiler immutability rule cannot model worklet threads. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import ReAnimated, { runOnJS, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useGenericKeyboardHandler } from 'react-native-keyboard-controller';
import { LazyEmojiStickerDock } from './EmojiStickerDock';
import { StickerItem } from '../types/crm';
import { ChatDark } from '../constants/theme';
import { useDirStyles } from '../services/i18n';

/** GPU-composited keyboard + emoji dock for ChatRoomScreen when native
 *  react-native-keyboard-controller is present. Slides via translateY on the
 *  UI thread during keyboard transitions and settles once at the end, without
 *  triggering React re-renders of ChatRoomScreen/ChatInputBar while typing. */
export const ChatKeyboardSyncContainer: React.FC<{
  emojiOpen: boolean;
  bottomInset: number;
  onKeyboardTookOverEmoji: () => void;
  onPickEmoji: (emoji: string) => void;
  onPickSticker: (sticker: StickerItem) => void;
  /** WhatsApp-dark palette on the waDark wallpaper. */
  dark?: boolean;
  children: React.ReactNode;
}> = ({
  emojiOpen,
  bottomInset,
  onKeyboardTookOverEmoji,
  onPickEmoji,
  onPickSticker,
  dark = false,
  children,
}) => {
  const styles = useDirStyles(baseStyles);
  const restDock = Math.max(0, bottomInset - 2);
  const [emojiDockHeight, setEmojiDockHeight] = useState(292);
  const kbHeightSV = useSharedValue(0);
  const lastKbHeightSV = useSharedValue(292);
  const lastSyncedDockHeightSV = useSharedValue(292);
  const kbAnimatingSV = useSharedValue(false);
  const settledKbHeightSV = useSharedValue(0);
  const emojiOpenSV = useSharedValue(emojiOpen ? 1 : 0);
  const restDockSV = useSharedValue(restDock);

  const onTakeOverRef = useRef(onKeyboardTookOverEmoji);
  useEffect(() => {
    onTakeOverRef.current = onKeyboardTookOverEmoji;
  }, [onKeyboardTookOverEmoji]);

  useEffect(() => {
    restDockSV.value = restDock;
  }, [restDock, restDockSV]);

  const notifyTakeOver = useCallback(() => onTakeOverRef.current(), []);

  useEffect(() => {
    emojiOpenSV.value = emojiOpen ? 1 : 0;
    if (!emojiOpen && kbHeightSV.value === 0) {
      settledKbHeightSV.value = 0;
    } else if (emojiOpen) {
      settledKbHeightSV.value = Math.max(settledKbHeightSV.value, lastKbHeightSV.value);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emojiOpen]);

  useGenericKeyboardHandler(
    {
      onStart: (e) => {
        'worklet';
        kbAnimatingSV.value = true;
        if (e.height > 120) {
          lastKbHeightSV.value = e.height;
        }
        // NEVER mutate settledKbHeightSV in onStart — changing dock height
        // during onStart triggers a synchronous Fabric/Yoga relayout of the
        // entire FlatList right as Android starts the IME transition, which
        // stutters/cancels the keyboard animation. Dock settles once at onEnd.
      },
      onMove: (e) => {
        'worklet';
        kbHeightSV.value = e.height;
      },
      onInteractive: (e) => {
        'worklet';
        kbHeightSV.value = e.height;
      },
      onEnd: (e) => {
        'worklet';
        kbAnimatingSV.value = false;
        kbHeightSV.value = e.height;
        if (e.height > 0) {
          if (e.height > 120) {
            lastKbHeightSV.value = e.height;
            // Only resize the dock when the emoji panel is actually open or
            // on a real keyboard-mode switch (>56dp). Suggestion-strip
            // toggles (~40-56dp) fire this while typing — a React setState
            // + panel relayout mid-IME-transition cancels the animation
            // and Android restarts it: the "keyboard closes/opens by
            // itself" flicker.
            if (
              emojiOpenSV.value === 1 ||
              Math.abs(e.height - lastSyncedDockHeightSV.value) > 56
            ) {
              lastSyncedDockHeightSV.value = e.height;
              runOnJS(setEmojiDockHeight)(e.height);
            }
          }
          // Ignore minor IME toolbar fluctuations (<= 32dp) while open so
          // predictive/suggestion bar toggles don't re-layout the whole list
          // mid-typing; GPU translateY covers the small offset smoothly.
          if (settledKbHeightSV.value === 0 || Math.abs(e.height - settledKbHeightSV.value) > 32) {
            settledKbHeightSV.value = e.height;
          }
          if (emojiOpenSV.value === 1) {
            emojiOpenSV.value = 0;
            runOnJS(notifyTakeOver)();
          }
        } else {
          settledKbHeightSV.value = emojiOpenSV.value === 1 ? lastKbHeightSV.value : 0;
        }
      },
    },
    [notifyTakeOver]
  );

  const chatBodyAnimStyle = useAnimatedStyle(() => {
    if (emojiOpenSV.value === 1) {
      return { transform: [{ translateY: 0 }] };
    }
    const curDock = Math.max(restDockSV.value, settledKbHeightSV.value);
    const targetHeight =
      kbAnimatingSV.value || kbHeightSV.value > 0
        ? Math.max(restDockSV.value, kbHeightSV.value)
        : curDock;
    return {
      transform: [{ translateY: -(targetHeight - curDock) }],
    };
  });

  const bottomDockAnimStyle = useAnimatedStyle(() => {
    const h =
      emojiOpenSV.value === 1
        ? Math.max(restDockSV.value, settledKbHeightSV.value, lastKbHeightSV.value, kbHeightSV.value)
        : Math.max(restDockSV.value, settledKbHeightSV.value);
    return { height: h };
  });

  const panelHeight = Math.max(210, emojiDockHeight - Math.max(bottomInset, 4));

  return (
    <View style={styles.flex}>
      <ReAnimated.View style={[styles.flex, styles.chatBodyLayer, chatBodyAnimStyle]}>
        {children}
      </ReAnimated.View>
      <ReAnimated.View
        style={[
          styles.emojiDockOuter,
          !emojiOpen && styles.emojiDockTransparent,
          dark && styles.emojiDockOuterDark,
          bottomDockAnimStyle,
        ]}
      >
        <LazyEmojiStickerDock
          open={emojiOpen}
          height={panelHeight}
          onPick={onPickEmoji}
          onPickSticker={onPickSticker}
          dark={dark}
          style={[styles.emojiDockInner, dark && styles.emojiDockInnerDark, { paddingBottom: Math.max(bottomInset, 4) }]}
        />
      </ReAnimated.View>
    </View>
  );
};

const baseStyles = StyleSheet.create({
  flex: { flex: 1 },
  chatBodyLayer: { zIndex: 2 },
  emojiDockOuter: {
    zIndex: 1,
    overflow: 'hidden',
    backgroundColor: '#F0F2F5',
  },
  emojiDockTransparent: {
    backgroundColor: 'transparent',
  },
  emojiDockOuterDark: {
    backgroundColor: ChatDark.bg,
  },
  emojiDockInner: {
    flex: 1,
    backgroundColor: '#F0F2F5',
  },
  emojiDockInnerDark: {
    backgroundColor: ChatDark.bg,
  },
});
