import React, { useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  Platform,
  StyleProp,
  StyleSheet,
  TurboModuleRegistry,
  View,
  ViewStyle,
} from 'react-native';
import {
  KeyboardAvoidingView as ControllerKeyboardAvoidingView,
  useKeyboardState,
} from 'react-native-keyboard-controller';
import { useDirStyles } from '../services/i18n';

// react-native-keyboard-controller is only present in dev-client/production
// APKs — Expo Go does not bundle it. Probe the turbo module directly so
// _layout can skip the provider there.
export const HAS_KEYBOARD_SYNC =
  Platform.OS !== 'web' &&
  TurboModuleRegistry.get('KeyboardController') != null;

interface KeyboardSafeViewProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  extraOffset?: number;
  behavior?: 'padding' | 'height' | 'position' | 'translate-with-padding';
  onKeyboardVisibleChange?: (visible: boolean) => void;
}

const KeyboardVisibilityObserver: React.FC<{
  onChange?: (visible: boolean) => void;
}> = ({ onChange }) => {
  const isVisible = useKeyboardState((s) => s.isVisible);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onChangeRef.current?.(isVisible);
  }, [isVisible]);

  return null;
};

/**
 * Unified keyboard-safe container across screens and modals.
 * Uses react-native-keyboard-controller (WindowInsetsAnimationCompat on
 * Android edge-to-edge/legacy + Modal support) in real builds, and falls
 * back to Keyboard event padding in Expo Go / Web.
 */
export const KeyboardSafeView: React.FC<KeyboardSafeViewProps> = ({
  children,
  style,
  extraOffset = 0,
  behavior = 'padding',
  onKeyboardVisibleChange,
}) => {
  const styles = useDirStyles(baseStyles);
  if (HAS_KEYBOARD_SYNC) {
    return (
      <ControllerKeyboardAvoidingView
        style={[styles.flex, style]}
        behavior={behavior}
        automaticOffset
        keyboardVerticalOffset={extraOffset}
      >
        {onKeyboardVisibleChange ? (
          <KeyboardVisibilityObserver onChange={onKeyboardVisibleChange} />
        ) : null}
        {children}
      </ControllerKeyboardAvoidingView>
    );
  }

  return (
    <FallbackKeyboardSafeView
      style={style}
      extraOffset={extraOffset}
      onKeyboardVisibleChange={onKeyboardVisibleChange}
    >
      {children}
    </FallbackKeyboardSafeView>
  );
};

const FallbackKeyboardSafeView: React.FC<KeyboardSafeViewProps> = ({
  children,
  style,
  extraOffset = 0,
  onKeyboardVisibleChange,
}) => {
  const styles = useDirStyles(baseStyles);
  const rootRef = useRef<React.ComponentRef<typeof View>>(null);
  const [pad, setPad] = useState(0);
  const onChangeRef = useRef(onKeyboardVisibleChange);

  useEffect(() => {
    onChangeRef.current = onKeyboardVisibleChange;
  }, [onKeyboardVisibleChange]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const showEv = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEv = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const subShow = Keyboard.addListener(showEv, (e) => {
      onChangeRef.current?.(true);
      const top = e.endCoordinates.screenY;
      requestAnimationFrame(() => {
        rootRef.current?.measure((_x, _y, _w, h, _px, py) => {
          const overlap = Math.max(0, py + h - top);
          setPad(overlap > 0 ? overlap + extraOffset : 0);
        });
      });
    });
    const subHide = Keyboard.addListener(hideEv, () => {
      onChangeRef.current?.(false);
      setPad(0);
    });
    return () => {
      subShow.remove();
      subHide.remove();
    };
  }, [extraOffset]);

  return (
    <View ref={rootRef} style={[styles.flex, style, pad > 0 && { paddingBottom: pad }]} collapsable={false}>
      {children}
    </View>
  );
};

const baseStyles = StyleSheet.create({
  flex: { flex: 1 },
});
