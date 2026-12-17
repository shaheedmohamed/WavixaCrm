import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useDarkMode } from '../hooks/useDarkMode';
import { ChatDark } from '../constants/theme';
import { isRTL } from '../services/i18n';

// One border arc of `span` degrees starting at `start` (0 = 12 o'clock,
// clockwise). Pure-RN pie masks: each layer is a half-height clip whose
// rotation happens around the circle's center — the intersection of the
// two rotated half-planes is the visible wedge. span>180 splits into
// ≤180 chunks. No react-native-svg — keeps the OTA bundle native-free.
const ArcWedge: React.FC<{
  S: number;
  stroke: number;
  start: number;
  span: number;
  color: string;
}> = ({ S, stroke, start, span, color }) => (
  <View
    pointerEvents="none"
    style={{
      position: 'absolute',
      width: S,
      height: S,
      transform: [{ rotate: `${start + span - 90}deg` }],
    }}
  >
    <View style={{ width: S, height: S / 2, overflow: 'hidden' }}>
      <View style={{ width: S, height: S, transform: [{ rotate: `${180 - span}deg` }] }}>
        <View style={{ width: S, height: S / 2, overflow: 'hidden' }}>
          <View
            style={{
              width: S,
              height: S,
              borderRadius: S / 2,
              borderWidth: stroke,
              borderColor: color,
            }}
          />
        </View>
      </View>
    </View>
  </View>
);

const Arc: React.FC<{
  S: number;
  stroke: number;
  start: number;
  span: number;
  color: string;
}> = ({ S, stroke, start, span, color }) => {
  const parts: { s: number; sp: number }[] = [];
  let at = start;
  let rem = span;
  while (rem > 0) {
    const p = Math.min(rem, 180);
    parts.push({ s: at, sp: p });
    at += p;
    rem -= p;
  }
  return (
    <>
      {parts.map((p, i) => (
        <ArcWedge key={i} S={S} stroke={stroke} start={p.s} span={p.sp} color={color} />
      ))}
    </>
  );
};

const initials = (name?: string | null): string => {
  const n = (name || '').trim();
  if (!n) return '?';
  return n.replace(/^\+/, '').slice(0, 2);
};

// WhatsApp's status ring — one arc per story with gaps, green unseen /
// gray seen. `count` renders that many segments (>=2 splits the circle).
export const StatusRing: React.FC<{
  uri: string | null;
  name: string;
  count: number;
  seen?: boolean;
  size?: number;
  // Green "+" badge bottom-left — the "حالتي" add affordance.
  showAdd?: boolean;
}> = ({ uri, name, count, seen = false, size = 56, showAdd = false }) => {
  const dark = useDarkMode();
  const S = size + 10; // outer ring box (avatar + ring padding)
  const stroke = 2.5;
  const N = Math.max(1, count);
  const color = seen ? '#9AA8B0' : '#25D366';
  const gapDeg = N >= 2 ? 5 : 0;

  return (
    <View style={{ width: S, height: S }}>
      {N === 1 ? (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            width: S,
            height: S,
            borderRadius: S / 2,
            borderWidth: stroke,
            borderColor: color,
          }}
        />
      ) : (
        Array.from({ length: N }).map((_, i) => {
          const span = 360 / N - gapDeg;
          const start = i * (360 / N) + gapDeg / 2;
          return <Arc key={i} S={S} stroke={stroke} start={start} span={span} color={color} />;
        })
      )}

      <View
        style={[
          styles.avatar,
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: dark ? ChatDark.surfaceAlt : '#DFE5E7',
          },
        ]}
      >
        {uri ? (
          <Image source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2 }} />
        ) : (
          <Text style={[styles.avatarText, dark && { color: ChatDark.textSub }]}>
            {initials(name)}
          </Text>
        )}
      </View>

      {showAdd && (
        <View
          style={[
            styles.addBadge,
            isRTL() ? { left: 0 } : { right: 0 },
            dark && { borderColor: ChatDark.bg },
          ]}
        >
          <Ionicons name="add" size={13} color="#FFFFFF" />
        </View>
      )}
    </View>
  );
};

// Dashed-empty ring for "حالتي" with no stories yet — tapping opens the
// composer. Dashes approximate the ring (WhatsApp shows a plain avatar).
export const EmptyStatusRing: React.FC<{
  uri: string | null;
  name: string;
  size?: number;
}> = ({ uri, name, size = 56 }) => {
  const dark = useDarkMode();
  const S = size + 10;
  return (
    <View style={{ width: S, height: S }}>
      <View
        style={[
          styles.avatar,
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: dark ? ChatDark.surfaceAlt : '#DFE5E7',
          },
        ]}
      >
        {uri ? (
          <Image source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2 }} />
        ) : (
          <Text style={[styles.avatarText, dark && { color: ChatDark.textSub }]}>
            {initials(name)}
          </Text>
        )}
      </View>
      <View
        style={[
          styles.addBadge,
          isRTL() ? { left: 0 } : { right: 0 },
          dark && { borderColor: ChatDark.bg },
        ]}
      >
        <Ionicons name="add" size={13} color="#FFFFFF" />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  avatar: {
    position: 'absolute',
    top: 5,
    left: 5,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarText: {
    fontSize: 18,
    fontWeight: '700',
    color: '#54656F',
  },
  addBadge: {
    position: 'absolute',
    bottom: 0,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: '#25D366',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
});
