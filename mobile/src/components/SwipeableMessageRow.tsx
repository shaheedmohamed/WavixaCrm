/* eslint-disable react-hooks/immutability --
   Reanimated shared values (translateX, triggered) are mutated inside gesture worklets. */
import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { StyleSheet, Vibration, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { Message } from '../types/crm';
import { ChatDark, Colors } from '../constants/theme';
import { useDirStyles } from '../services/i18n';

interface SwipeableMessageRowProps {
  message: Message;
  onSwipeReply: (message: Message) => void;
  highlighted?: boolean;
  /** Swipe-to-reply is suppressed while a multi-selection is active. */
  disabled?: boolean;
  /** WhatsApp-dark palette on the waDark wallpaper. */
  dark?: boolean;
  children: React.ReactNode;
}

const SWIPE_THRESHOLD = 52;
const MAX_TRANSLATE = 80;

const vibrateTick = () => {
  try {
    Vibration.vibrate(12);
  } catch {}
};

const SwipeableMessageRowComponent: React.FC<SwipeableMessageRowProps> = ({
  message,
  onSwipeReply,
  highlighted = false,
  disabled = false,
  dark = false,
  children,
}) => {
  const styles = useDirStyles(baseStyles);
  const translateX = useSharedValue(0);
  const triggered = useSharedValue(false);
  const messageRef = useRef(message);
  const onSwipeReplyRef = useRef(onSwipeReply);
  useEffect(() => {
    messageRef.current = message;
    onSwipeReplyRef.current = onSwipeReply;
  }, [message, onSwipeReply]);

  /* eslint-disable react-hooks/refs -- commitSwipeReply reads refs only at swipe-commit time, never during render. */
  const commitSwipeReply = useCallback(() => {
    onSwipeReplyRef.current(messageRef.current);
  }, []);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!disabled)
        // Activate only for clearly-horizontal drags so the vertical
        // FlatList keeps full priority — the WhatsApp conflict rule.
        .activeOffsetX([-16, 16])
        .failOffsetY([-18, 18])
        .onUpdate((e) => {
          'worklet';
          const raw = e.translationX;
          const sign = raw >= 0 ? 1 : -1;
          const abs = Math.abs(raw);
          const damped =
            abs <= SWIPE_THRESHOLD
              ? abs * 0.9
              : SWIPE_THRESHOLD * 0.9 + (abs - SWIPE_THRESHOLD) * 0.3;
          translateX.value = sign * Math.min(MAX_TRANSLATE, damped);

          if (abs >= SWIPE_THRESHOLD && !triggered.value) {
            triggered.value = true;
            runOnJS(vibrateTick)();
            // Commit the reply the moment the threshold is crossed — the
            // preview is already up before the finger lifts.
            runOnJS(commitSwipeReply)();
          } else if (abs < SWIPE_THRESHOLD * 0.68 && triggered.value) {
            triggered.value = false;
          }
        })
        .onEnd(() => {
          'worklet';
          triggered.value = false;
          translateX.value = withSpring(0, {
            damping: 20,
            stiffness: 320,
            mass: 0.7,
            overshootClamping: true,
          });
        })
        .onFinalize(() => {
          'worklet';
          if (translateX.value !== 0) {
            translateX.value = withSpring(0, {
              damping: 20,
              stiffness: 320,
              mass: 0.7,
              overshootClamping: true,
            });
          }
          triggered.value = false;
        }),
    [disabled, commitSwipeReply, translateX, triggered]
  );
  /* eslint-enable react-hooks/refs */

  const rowStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  const rightBadgeStyle = useAnimatedStyle(() => {
    const op = interpolate(
      translateX.value,
      [-MAX_TRANSLATE, -18, 0],
      [1, 0.2, 0],
      'clamp'
    );
    const sc = interpolate(
      translateX.value,
      [-MAX_TRANSLATE, -SWIPE_THRESHOLD, 0],
      [1.06, 0.95, 0.4],
      'clamp'
    );
    return { opacity: op, transform: [{ scale: sc }] };
  });

  const leftBadgeStyle = useAnimatedStyle(() => {
    const op = interpolate(
      translateX.value,
      [0, 18, MAX_TRANSLATE],
      [0, 0.2, 1],
      'clamp'
    );
    const sc = interpolate(
      translateX.value,
      [0, SWIPE_THRESHOLD, MAX_TRANSLATE],
      [0.4, 0.95, 1.06],
      'clamp'
    );
    return { opacity: op, transform: [{ scale: sc }] };
  });

  return (
    <View style={[styles.wrapper, highlighted && styles.wrapperHighlighted]}>
      <Animated.View
        pointerEvents="none"
        style={[styles.replyBadge, styles.replyBadgeLeft, leftBadgeStyle, dark && styles.replyBadgeDark]}
      >
        <Ionicons name="arrow-undo" size={16} color={dark ? ChatDark.link : Colors.primaryDark} />
      </Animated.View>

      <Animated.View
        pointerEvents="none"
        style={[styles.replyBadge, styles.replyBadgeRight, rightBadgeStyle, dark && styles.replyBadgeDark]}
      >
        <Ionicons name="arrow-undo" size={16} color={dark ? ChatDark.link : Colors.primaryDark} />
      </Animated.View>

      <GestureDetector gesture={pan}>
        <Animated.View style={rowStyle} collapsable={false}>
          {children}
        </Animated.View>
      </GestureDetector>
    </View>
  );
};

const baseStyles = StyleSheet.create({
  wrapper: {
    position: 'relative',
    justifyContent: 'center',
  },
  wrapperHighlighted: {
    backgroundColor: 'rgba(0, 168, 132, 0.18)',
    borderRadius: 8,
  },
  replyBadge: {
    position: 'absolute',
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.94)',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.14,
    shadowRadius: 2,
  },
  replyBadgeDark: {
    backgroundColor: ChatDark.surface,
  },
  replyBadgeLeft: {
    left: 14,
  },
  replyBadgeRight: {
    right: 14,
  },
});

export const SwipeableMessageRow = React.memo(SwipeableMessageRowComponent);
