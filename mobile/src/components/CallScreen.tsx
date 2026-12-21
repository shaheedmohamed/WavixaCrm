import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  Animated,
  PanResponder,
  Dimensions,
  BackHandler,
} from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { callService, CallState } from '../services/callService';
import { Colors, ChatDark } from '../constants/theme';
import { t, useDirStyles } from '../services/i18n';

const fmt = (secs: number) =>
  `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

const BUBBLE_W = 208;
const BUBBLE_H = 58;
const EDGE_MARGIN = 12;

// ---------------------------------------------------------------------------
// Floating mini-call bubble — WhatsApp parity. Draggable anywhere; on release
// it snaps to the nearest horizontal edge but keeps whatever vertical spot
// the user chose (so every corner of the screen is reachable). Tap expands
// back to the full call UI; the red button ends the call in place.
// ---------------------------------------------------------------------------
const FloatingCallBubble: React.FC<{
  name: string;
  initial: string;
  statusText: string;
  active: boolean;
  muted: boolean;
  onExpand: () => void;
}> = ({ name, initial, statusText, active, muted, onExpand }) => {
  const insets = useSafeAreaInsets();
  const win = Dimensions.get('window');
  // Animated values/responder are created once via useState initializers —
  // the codebase's react-hooks/refs lint forbids ref access during render.
  const [pan] = useState(
    () =>
      new Animated.ValueXY({
        x: Math.max(EDGE_MARGIN, win.width - BUBBLE_W - EDGE_MARGIN),
        y: Math.max(insets.top + 40, 90),
      })
  );
  const [scaleIn] = useState(() => new Animated.Value(0.6));

  useEffect(() => {
    Animated.spring(scaleIn, {
      toValue: 1,
      useNativeDriver: false,
      friction: 7,
      tension: 90,
    }).start();
  }, [scaleIn]);

  const [responder] = useState(() =>
    PanResponder.create({
      // Never claim the touch on press-down — the inner touchables need
      // their taps; only steal the gesture once a real drag starts.
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_, g) =>
        Math.abs(g.dx) + Math.abs(g.dy) > 7,
      onPanResponderGrant: () => {
        pan.extractOffset();
      },
      onPanResponderMove: Animated.event(
        [null, { dx: pan.x, dy: pan.y }],
        { useNativeDriver: false }
      ),
      onPanResponderRelease: () => {
        pan.flattenOffset();
        const curX = (pan.x as any)._value ?? 0;
        const curY = (pan.y as any)._value ?? 0;
        // Snap horizontally to the nearest edge; vertical stays wherever
        // the user dropped it (clamped inside the safe screen area).
        const centerX = curX + BUBBLE_W / 2;
        const targetX =
          centerX < win.width / 2
            ? EDGE_MARGIN
            : win.width - BUBBLE_W - EDGE_MARGIN;
        const top = insets.top + 8;
        const bottom = win.height - BUBBLE_H - Math.max(insets.bottom, 8) - 8;
        const targetY = Math.min(Math.max(curY, top), Math.max(top, bottom));
        Animated.spring(pan, {
          toValue: { x: targetX, y: targetY },
          useNativeDriver: false,
          friction: 8,
          tension: 120,
        }).start();
      },
      // If the component unmounts mid-drag never leave a stuck offset.
      onPanResponderTerminate: () => {
        pan.flattenOffset();
      },
    })
  );

  return (
    <Animated.View
      {...responder.panHandlers}
      style={[
        bubbleStyles.wrap,
        {
          transform: [
            { translateX: pan.x },
            { translateY: pan.y },
            { scale: scaleIn },
          ],
        },
      ]}
    >
      <View style={bubbleStyles.card}>
        <TouchableOpacity
          style={bubbleStyles.touchArea}
          onPress={onExpand}
          activeOpacity={0.85}
        >
          <View style={[bubbleStyles.avatar, active && bubbleStyles.avatarActive]}>
            <Text style={bubbleStyles.avatarText}>{initial}</Text>
          </View>
          <View style={bubbleStyles.texts}>
            <Text style={bubbleStyles.name} numberOfLines={1}>{name}</Text>
            <View style={bubbleStyles.statusRow}>
              {muted ? (
                <Ionicons name="mic-off" size={11} color="#EF4444" style={{ marginEnd: 3 }} />
              ) : null}
              <Text style={bubbleStyles.status} numberOfLines={1}>{statusText}</Text>
            </View>
          </View>
        </TouchableOpacity>
        <TouchableOpacity
          style={bubbleStyles.endBtn}
          onPress={() => callService.hangup()}
          activeOpacity={0.85}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <MaterialCommunityIcons name="phone-hangup" size={17} color="#FFF" />
        </TouchableOpacity>
      </View>
    </Animated.View>
  );
};

const bubbleStyles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: BUBBLE_W,
    height: BUBBLE_H,
    zIndex: 999,
    elevation: 24,
  },
  card: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(23, 33, 38, 0.97)',
    borderRadius: 29,
    paddingStart: 7,
    paddingEnd: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 5 },
    elevation: 18,
  },
  touchArea: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarActive: {
    backgroundColor: '#00A884',
  },
  avatarText: {
    fontSize: 17,
    fontWeight: '800',
    color: '#FFF',
  },
  texts: {
    flex: 1,
    marginStart: 9,
    justifyContent: 'center',
  },
  name: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#FFF',
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 1,
  },
  status: {
    fontSize: 11.5,
    color: '#7CE3B1',
    fontWeight: '600',
    writingDirection: 'ltr',
    flexShrink: 1,
  },
  endBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#EF4444',
    alignItems: 'center',
    justifyContent: 'center',
    marginStart: 6,
  },
});

// ---------------------------------------------------------------------------
// Global call overlay — mounted once in the root layout. Expanded it is a
// full-screen modal; minimized it collapses into the draggable bubble and the
// whole app underneath stays usable — exactly like WhatsApp.
// ---------------------------------------------------------------------------
export const CallScreen: React.FC = () => {
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const [state, setState] = useState<CallState>(callService.state);
  const [elapsed, setElapsed] = useState(0);
  const [minimized, setMinimized] = useState(false);
  const [pulse] = useState(() => new Animated.Value(0));

  // WhatsApp-style breathing ring around the avatar while the call is not
  // yet connected (dialing/ringing/incoming/connecting) — freezes solid
  // green once active.
  const ringingish = ['dialing', 'ringing', 'incoming', 'connecting'].includes(state.phase);
  useEffect(() => {
    if (!ringingish) {
      pulse.stopAnimation();
      pulse.setValue(0);
      return;
    }
    pulse.setValue(0);
    const loop = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 1600,
        useNativeDriver: true,
      })
    );
    loop.start();
    return () => loop.stop();
  }, [ringingish, pulse]);

  // The subscription callback is an event handler (not an effect body), so
  // resetting the minimized preference here when a call ends is lint-clean —
  // the next call always starts expanded.
  useEffect(
    () =>
      callService.subscribe((s) => {
        setState(s);
        if (s.phase === 'idle') setMinimized(false);
      }),
    []
  );

  useEffect(() => {
    if (state.phase !== 'active' || !state.startedAt) return;
    const tick = setInterval(
      () => setElapsed(Math.floor((Date.now() - state.startedAt!) / 1000)),
      1000
    );
    return () => clearInterval(tick);
  }, [state.phase, state.startedAt]);

  const visible = state.phase !== 'idle';
  const incoming = state.phase === 'incoming';

  // Android back while expanded = minimize, never kill the call UI.
  useEffect(() => {
    if (!visible || minimized) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setMinimized(true);
      return true;
    });
    return () => sub.remove();
  }, [visible, minimized]);

  const statusText =
    state.error
      ? state.error
      : state.phase === 'dialing'
        ? t('جاري الاتصال...')
        : state.phase === 'ringing'
          ? t('يرن...')
          : state.phase === 'connecting'
            ? t('جاري التوصيل...')
            : state.phase === 'active'
              ? fmt(elapsed)
              : t('مكالمة واردة');

  const name = state.peerLabel || (state.peer ? `+${state.peer}` : t('مكالمة'));
  const initial = (name.replace('+', '').trim() || t('م')).slice(0, 1).toUpperCase();

  if (!visible) return null;

  // An incoming ring always demands the full screen — never the bubble.
  const showMin = minimized && !incoming;

  if (showMin) {
    return (
      <FloatingCallBubble
        name={name}
        initial={initial}
        statusText={statusText}
        active={state.phase === 'active'}
        muted={state.muted}
        onExpand={() => setMinimized(false)}
      />
    );
  }

  return (
    <Modal
      visible
      animationType="fade"
      onRequestClose={() => setMinimized(true)}
      statusBarTranslucent
    >
      <View
        style={[styles.container, { paddingTop: Math.max(insets.top, 24) + 6 }]}
      >
        {/* top bar — minimize chevron (hidden while ringing: answer first) */}
        <View style={styles.topBar}>
          {!incoming ? (
            <TouchableOpacity
              style={styles.minBtn}
              onPress={() => setMinimized(true)}
              activeOpacity={0.7}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Ionicons name="chevron-down" size={30} color="#FFF" />
            </TouchableOpacity>
          ) : (
            <View style={styles.minBtn} />
          )}
          <Text style={styles.net}>{t('مكالمة CareBot')}</Text>
          <View style={styles.minBtn} />
        </View>

        <View style={styles.avatarWrap}>
          {ringingish ? (
            <>
              <Animated.View
                style={[
                  styles.halo,
                  {
                    opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0] }),
                    transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.45] }) }],
                  },
                ]}
              />
              <Animated.View
                style={[
                  styles.halo,
                  {
                    opacity: pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, 0.4, 0] }),
                    transform: [{ scale: pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 1.2, 1.6] }) }],
                  },
                ]}
              />
            </>
          ) : null}
          <View style={[styles.avatarRing, state.phase === 'active' && styles.avatarRingActive]}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{initial}</Text>
            </View>
          </View>
        </View>
        <Text style={styles.name} numberOfLines={1}>{name}</Text>
        <Text style={styles.status}>{statusText}</Text>

        <View style={styles.spacer} />

        {incoming ? (
          <View style={styles.row}>
            <View style={styles.btnCol}>
              <TouchableOpacity
                style={[styles.actionBtn, styles.endBtn]}
                onPress={() => callService.reject()}
                activeOpacity={0.85}
              >
                <MaterialCommunityIcons name="phone-hangup" size={30} color="#FFF" />
              </TouchableOpacity>
              <Text style={styles.actionLabel}>{t('رفض')}</Text>
            </View>
            <View style={styles.btnCol}>
              <TouchableOpacity
                style={[styles.actionBtn, styles.acceptBtn]}
                onPress={() => callService.answer()}
                activeOpacity={0.85}
              >
                <Ionicons name="call" size={30} color="#FFF" />
              </TouchableOpacity>
              <Text style={styles.actionLabel}>{t('رد')}</Text>
            </View>
          </View>
        ) : (
          <View style={styles.row}>
            <TouchableOpacity
              style={[styles.smallBtn, state.muted && styles.smallBtnOn]}
              onPress={() => callService.toggleMute()}
              activeOpacity={0.8}
            >
              <Ionicons
                name={state.muted ? 'mic-off' : 'mic'}
                size={24}
                color={state.muted ? '#111B21' : '#FFF'}
              />
              <Text style={[styles.smallLabel, state.muted && styles.smallLabelOn]}>
                {t('كتم')}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.actionBtn, styles.endBtn]}
              onPress={() => callService.hangup()}
              activeOpacity={0.85}
            >
              <MaterialCommunityIcons name="phone-hangup" size={30} color="#FFF" />
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.smallBtn, state.speakerOn && styles.smallBtnOn]}
              onPress={() => callService.toggleSpeaker()}
              activeOpacity={0.8}
            >
              <Ionicons
                name="volume-high"
                size={24}
                color={state.speakerOn ? '#111B21' : '#FFF'}
              />
              <Text style={[styles.smallLabel, state.speakerOn && styles.smallLabelOn]}>
                {t('سبيكر')}
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    </Modal>
  );
};

const baseStyles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: ChatDark.bg,
    alignItems: 'center',
    paddingBottom: 60,
    paddingHorizontal: 24,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    alignSelf: 'stretch',
  },
  minBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  net: {
    fontSize: 13,
    color: ChatDark.meta,
    fontWeight: '600',
  },
  avatarWrap: {
    marginTop: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  halo: {
    position: 'absolute',
    width: 150,
    height: 150,
    borderRadius: 75,
    backgroundColor: 'rgba(0,168,132,0.30)',
  },
  avatarRing: {
    padding: 10,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: 'rgba(0,168,132,0.25)',
  },
  avatarRingActive: {
    borderColor: 'rgba(0,168,132,0.65)',
  },
  avatar: {
    width: 110,
    height: 110,
    borderRadius: 55,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: 44,
    fontWeight: '800',
    color: '#FFF',
  },
  name: {
    fontSize: 26,
    fontWeight: '700',
    color: '#FFF',
    marginTop: 22,
  },
  status: {
    fontSize: 16,
    color: ChatDark.textSub,
    marginTop: 10,
    writingDirection: 'ltr',
  },
  spacer: { flex: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    alignSelf: 'stretch',
    paddingHorizontal: 10,
  },
  btnCol: {
    alignItems: 'center',
  },
  actionLabel: {
    color: ChatDark.textSub,
    fontSize: 13,
    marginTop: 8,
    fontWeight: '600',
  },
  actionBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
  },
  endBtn: {
    backgroundColor: '#EF4444',
  },
  acceptBtn: {
    backgroundColor: '#00A884',
  },
  smallBtn: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: ChatDark.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallBtnOn: {
    backgroundColor: '#FFFFFF',
  },
  smallLabel: {
    fontSize: 9,
    color: ChatDark.textSub,
    marginTop: 2,
    fontWeight: '600',
  },
  smallLabelOn: {
    color: '#111B21',
  },
});
