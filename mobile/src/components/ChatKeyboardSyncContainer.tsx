/* eslint-disable react-hooks/immutability --
   Reanimated shared values are mutated inside keyboard worklets by design;
   the React Compiler immutability rule cannot model worklet threads. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import ReAnimated, { runOnJS, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useGenericKeyboardHandler } from 'react-native-keyboard-controller';
import { EmojiPanel } from './EmojiPanel';

/** GPU-composited keyboard + emoji dock for ChatRoomScreen when native
 *  react-native-keyboard-controller is present. Slides via translateY on the
 *  UI thread during keyboard transitions and settles once at the end, while
 *  locking the dock height on keyboard ↔ emoji swaps so nothing bounces. */
export const ChatKeyboardSyncContainer: React.FC<{
  emojiOpen: boolean;
  bottomInset: number;
  onKeyboardVisibleChange: (v: boolean) => void;
  onKeyboardTookOverEmoji: () => void;
  onPickEmoji: (emoji: string) => void;
  children: React.ReactNode;
}> = ({
  emojiOpen,
  bottomInset,
  onKeyboardVisibleChange,
  onKeyboardTookOverEmoji,
  onPickEmoji,
  children,
}) => {
  const [emojiDockHeight, setEmojiDockHeight] = useState(292);
  const kbHeightSV = useSharedValue(0);
  const lastKbHeightSV = useSharedValue(292);
  const kbAnimatingSV = useSharedValue(false);
  const settledKbHeightSV = useSharedValue(0);
  const emojiOpenSV = useSharedValue(emojiOpen ? 1 : 0);

  const onVisRef = useRef(onKeyboardVisibleChange);
  const onTakeOverRef = useRef(onKeyboardTookOverEmoji);

  useEffect(() => {
    onVisRef.current = onKeyboardVisibleChange;
    onTakeOverRef.current = onKeyboardTookOverEmoji;
  }, [onKeyboardVisibleChange, onKeyboardTookOverEmoji]);

  const notifyVis = useCallback((v: boolean) => onVisRef.current(v), []);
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
          runOnJS(setEmojiDockHeight)(e.height);
        }
        if (e.height > 0) {
          runOnJS(notifyVis)(true);
        } else if (emojiOpenSV.value === 0) {
          settledKbHeightSV.value = 0;
        } else {
          settledKbHeightSV.value = lastKbHeightSV.value;
        }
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
            runOnJS(setEmojiDockHeight)(e.height);
          }
          settledKbHeightSV.value = e.height;
          runOnJS(notifyVis)(true);
          if (emojiOpenSV.value === 1) {
            emojiOpenSV.value = 0;
            runOnJS(notifyTakeOver)();
          }
        } else {
          runOnJS(notifyVis)(false);
          settledKbHeightSV.value = emojiOpenSV.value === 1 ? lastKbHeightSV.value : 0;
        }
      },
    },
    [notifyVis, notifyTakeOver]
  );

  const chatBodyAnimStyle = useAnimatedStyle(() => {
    const activeSlide =
      kbAnimatingSV.value && emojiOpenSV.value === 0
        ? Math.max(0, kbHeightSV.value - settledKbHeightSV.value)
        : 0;
    return {
      transform: [{ translateY: -activeSlide }],
    };
  });

  const bottomDockAnimStyle = useAnimatedStyle(() => {
    const h =
      emojiOpenSV.value === 1
        ? Math.max(settledKbHeightSV.value, lastKbHeightSV.value, kbHeightSV.value)
        : settledKbHeightSV.value;
    return { height: h };
  });

  const panelHeight = Math.max(210, emojiDockHeight - Math.max(bottomInset, 4));

  return (
    <View style={styles.flex}>
      <ReAnimated.View style={[styles.flex, chatBodyAnimStyle]}>
        {children}
      </ReAnimated.View>
      <ReAnimated.View style={[styles.emojiDockOuter, bottomDockAnimStyle]}>
        {emojiOpen ? (
          <View style={[styles.emojiDockInner, { paddingBottom: Math.max(bottomInset, 4) }]}>
            <EmojiPanel height={panelHeight} onPick={onPickEmoji} />
          </View>
        ) : null}
      </ReAnimated.View>
    </View>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  emojiDockOuter: {
    overflow: 'hidden',
    backgroundColor: '#F0F2F5',
  },
  emojiDockInner: {
    flex: 1,
    backgroundColor: '#F0F2F5',
  },
});
