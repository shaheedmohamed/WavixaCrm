import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Keyboard,
  Platform,
  StyleProp,
  StyleSheet,
  TurboModuleRegistry,
  useWindowDimensions,
  View,
  ViewStyle,
} from 'react-native';

// react-native-keyboard-controller is only present in dev-client/production
// APKs — Expo Go does not bundle it. Probe the turbo module directly so
// _layout can skip the provider there.
export const HAS_KEYBOARD_SYNC =
  Platform.OS !== 'web' &&
  TurboModuleRegistry.get('KeyboardController') != null;

const coreModule = Platform.OS === 'android' ? TurboModuleRegistry.get('PlatformConstants') : null;
const edgeToEdge = (() => {
  try {
    return Boolean((coreModule as any)?.getConstants?.()?.isEdgeToEdge);
  } catch {
    return false;
  }
})();

interface KeyboardSafeViewProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  extraOffset?: number;
  onKeyboardVisibleChange?: (visible: boolean) => void;
}

/**
 * Geometric keyboard lift for adjustResize Androids: keyboardDidShow reports
 * the keyboard top on screen, we measure how much this view's bottom
 * overlaps it, and pad by exactly that — nothing when the composer already
 * sits above it. Bottom-inset consumers keep their inset and get no padding.
 *
 * The lift lives on an Animated.Value — a state-driven lift re-rendered the
 * whole chat tree (~400 bubbles) inside the keyboard frame and the view
 * visibly froze for a beat on open. Animating the padding directly keeps the
 * JS thread out of the frame entirely.
 */
export const KeyboardSafeView: React.FC<KeyboardSafeViewProps> = ({
  children,
  style,
  extraOffset = 4,
  onKeyboardVisibleChange,
}) => {
  const rootRef = useRef<React.ComponentRef<typeof View>>(null);
  // Native animated padding — never a React re-render on keyboard events.
  const [lift] = useState(() => new Animated.Value(0));
  const liftRef = useRef(0); // last applied px, to dedupe repeat events
  const { height: windowH } = useWindowDimensions();
  // Last keyboard top reported — Android edge-to-edge can remeasure the
  // window while the keyboard stays up, so we re-measure on height changes.
  const lastKbTop = useRef<number | null>(null);

  const applyLift = (overlap: number) => {
    const target = overlap > 0 ? overlap + extraOffset : 0;
    if (target === liftRef.current) return;
    liftRef.current = target;
    Animated.timing(lift, {
      toValue: target,
      duration: 110,
      useNativeDriver: false,
    }).start();
  };

  // Android fires DidHide→DidShow pairs for keyboard height changes
  // (Gboard suggestion strip, resize settling) — dropping the lift on the
  // spurious hide collapses then re-opens the composer: the "keyboard
  // flicker". Hold the lift ~200ms so a real close still lands but a
  // height-change pair is swallowed.
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const measureLift = () => {
      const top = lastKbTop.current;
      if (top == null) return;
      // Defer to the next frame — at event time on Android the layout is
      // already final, but a frame of slack costs nothing.
      requestAnimationFrame(() => {
        rootRef.current?.measure((_x, _y, _w, h, _px, py) => {
          applyLift(Math.max(0, py + h - top));
        });
      });
    };
    const show = (e: { endCoordinates: { screenY: number } }) => {
      if (hideTimer.current) {
        clearTimeout(hideTimer.current);
        hideTimer.current = null;
      }
      lastKbTop.current = e.endCoordinates.screenY;
      onKeyboardVisibleChange?.(true);
      measureLift();
      // Some OEMs deliver the adjustResize a frame or two after DidShow —
      // re-measure once the resize has settled so no dead gap stays below.
      setTimeout(() => {
        if (lastKbTop.current != null) measureLift();
      }, 160);
    };
    const hide = () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => {
        hideTimer.current = null;
        lastKbTop.current = null;
        applyLift(0);
        onKeyboardVisibleChange?.(false);
      }, 200);
    };
    // Android: Will-events fire while the resize is still animating, so the
    // mid-animation keyboard top produces a wrong (usually too big) lift.
    // Did-events carry the final geometry — those are the only reliable ones.
    const subs =
      Platform.OS === 'android'
        ? [
            Keyboard.addListener('keyboardDidShow', show),
            Keyboard.addListener('keyboardDidHide', hide),
          ]
        : [
            Keyboard.addListener('keyboardWillShow', show),
            Keyboard.addListener('keyboardDidShow', show),
            Keyboard.addListener('keyboardWillHide', hide),
            Keyboard.addListener('keyboardDidHide', hide),
          ];
    return () => {
      subs.forEach((s) => s.remove());
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onKeyboardVisibleChange, extraOffset]);

  // The resize can land a beat after keyboardDidShow (or never fire an
  // event while the window still reflows, e.g. edge-to-edge) — re-measure
  // whenever the window height settles so the composer is never buried.
  useEffect(() => {
    const top = lastKbTop.current;
    if (top == null) return;
    requestAnimationFrame(() => {
      rootRef.current?.measure((_x, _y, _w, h, _px, py) => {
        applyLift(Math.max(0, py + h - top));
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowH]);

  const active = !edgeToEdge;
  return (
    <View ref={rootRef} style={[styles.flex, style]} collapsable={false}>
      {/* translateY — NOT paddingBottom: padding animations re-run Yoga
          layout over the whole chat tree (~400 bubbles) every frame, which
          is exactly the open-keyboard jank; transforms composite on the GPU
          with zero relayout. */}
      <Animated.View
        style={[styles.flex, active && { transform: [{ translateY: Animated.multiply(lift, -1) }] }]}
      >
        {children}
      </Animated.View>
    </View>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
});
