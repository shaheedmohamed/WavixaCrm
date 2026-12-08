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
 *  UI thread during keyboard transitions and settles once at the end, without
 *  triggering React re-renders of ChatRoomScreen/ChatInputBar while typing. */
export const ChatKeyboardSyncContainer: React.FC<{
  emojiOpen: boolean;
  bottomInset: number;
  onKeyboardTookOverEmoji: () => void;
  onPickEmoji: (emoji: string) => void;
  children: React.ReactNode;
}> = ({
  emojiOpen,
  bottomInset,
  onKeyboardTookOverEmoji,
  onPickEmoji,
  children,
}) => {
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
        // Only release settled spacer on a genuine keyboard close when emoji isn't open.
        // Never trigger React setState during onStart — synchronous Fabric layout
        // changes inside onStart can cancel Android's pending IME animation.
        if (e.height === 0 && emojiOpenSV.value === 0) {
          settledKbHeightSV.value = 0;
        } else if (e.height === 0 && emojiOpenSV.value === 1) {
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
            if (Math.abs(e.height - lastSyncedDockHeightSV.value) > 4) {
              lastSyncedDockHeightSV.value = e.height;
              runOnJS(setEmojiDockHeight)(e.height);
            }
          }
          settledKbHeightSV.value = e.height;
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
    const curDock = Math.max(restDockSV.value, settledKbHeightSV.value);
    const activeSlide =
      kbAnimatingSV.value && emojiOpenSV.value === 0
        ? Math.max(0, kbHeightSV.value - curDock)
        : 0;
    return {
      transform: [{ translateY: -activeSlide }],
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
