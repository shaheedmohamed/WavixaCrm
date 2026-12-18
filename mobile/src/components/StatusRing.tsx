import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { getThumbnailAsync } from 'expo-video-thumbnails';
import { useDarkMode } from '../hooks/useDarkMode';
import { ChatDark } from '../constants/theme';
import { isRTL } from '../services/i18n';
import { statusMediaSrc } from '../services/media';
import type { StatusItem } from '../types/crm';

// The lightest shape a ring needs to preview a story — real StatusItems and
// the backend's `thumb` payload both satisfy it.
type RingThumb = Pick<
  StatusItem,
  'id' | 'type' | 'body' | 'media_url' | 'media_mime_type' | 'has_lazy_media' | 'background_color'
>;

type RingItem = { viewed_at?: string | null; deleted_at?: string | null };

const GREEN = '#25D366';
const GRAY = '#9AA8B0';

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

// expo-image can't decode mp4 — pull a real frame per status once, then
// keep it for the session (rings re-render on every list refresh).
const videoThumbCache = new Map<number, string>();

const VideoRingThumb: React.FC<{ item: RingThumb; token?: string | null; size: number }> = ({
  item,
  token,
  size,
}) => {
  const [uri, setUri] = useState<string | null>(
    item.id ? videoThumbCache.get(item.id) ?? null : null
  );
  useEffect(() => {
    let live = true;
    const src = statusMediaSrc(item, token);
    if (!src || (item.id && videoThumbCache.has(item.id))) return;
    getThumbnailAsync(src, { time: 500 })
      .then((r) => {
        if (!live) return;
        if (item.id) videoThumbCache.set(item.id, r.uri);
        setUri(r.uri);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [item, token]);
  if (!uri) return null;
  // Overlays the avatar beneath — the contact's face stays visible until a
  // real frame is generated (StyleSheet.absoluteFill inside the circle).
  return (
    <Image
      source={{ uri }}
      style={[StyleSheet.absoluteFill, { borderRadius: size / 2 }]}
    />
  );
};

// The circle face: latest story's thumbnail (image render, generated video
// frame, colored text block, mic over avatar for voice) — avatar fallback.
const RingFace: React.FC<{
  item?: RingThumb | null;
  uri: string | null;
  name: string;
  size: number;
  token?: string | null;
  dark: boolean;
}> = ({ item, uri, name, size, token, dark }) => {
  const isVideo = item?.type === 'video';
  const isImage = item?.type === 'image';
  const isText = item?.type === 'text' || (!item?.media_url && !item?.has_lazy_media && !!item?.body);
  const isVoice = item?.type === 'voice' || item?.type === 'audio';
  const mediaUri = isImage ? statusMediaSrc(item, token) : null;
  return (
    <>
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
        {isText ? (
          <View
            style={{
              width: size,
              height: size,
              borderRadius: size / 2,
              backgroundColor: item?.background_color || '#075E54',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 5,
            }}
          >
            <Text
              numberOfLines={4}
              style={{ color: '#FFFFFF', fontSize: size > 50 ? 8 : 6.5, lineHeight: 9.5, textAlign: 'center' }}
            >
              {item?.body}
            </Text>
          </View>
        ) : mediaUri ? (
          <Image source={{ uri: mediaUri }} style={{ width: size, height: size, borderRadius: size / 2 }} />
        ) : isVideo ? (
          <>
            {uri ? (
              <Image source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2 }} />
            ) : (
              <Text style={[styles.avatarText, dark && { color: ChatDark.textSub }]}>
                {initials(name)}
              </Text>
            )}
            <VideoRingThumb item={item!} token={token} size={size} />
          </>
        ) : uri ? (
          <Image source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2 }} />
        ) : (
          <Text style={[styles.avatarText, dark && { color: ChatDark.textSub }]}>
            {initials(name)}
          </Text>
        )}
      </View>
      {isVoice ? (
        <View style={[styles.kindChip, dark && { borderColor: ChatDark.bg }]}>
          <MaterialCommunityIcons name="microphone" size={10} color="#FFFFFF" />
        </View>
      ) : null}
      {/* Video rings still get a face while the frame generates — mark the
          kind so an avatar-only fallback still reads as a video story. */}
      {isVideo ? (
        <View style={[styles.kindChip, dark && { borderColor: ChatDark.bg }]}>
          <Ionicons name="videocam" size={10} color="#FFFFFF" />
        </View>
      ) : null}
    </>
  );
};

// Arcs-only ring — wraps any circular face (ChatAvatar on the chat list)
// in the same per-story segmented border. `size` is the INNER face
// diameter; the ring adds 10px around it like StatusRing.
export const StatusRingArcs: React.FC<{
  size: number;
  count: number;
  seen?: boolean;
  items?: RingItem[] | null;
  children: React.ReactNode;
}> = ({ size, count, seen = false, items, children }) => {
  const S = size + 10;
  const stroke = 2.5;
  const segSeen: boolean[] | null =
    items && items.length ? items.map((i) => !!(i.viewed_at || i.deleted_at)) : null;
  const N = segSeen?.length ?? Math.max(1, count);
  const gapDeg = N >= 2 ? 5 : 0;
  const colorAt = (i: number) => (segSeen ? (segSeen[i] ? GRAY : GREEN) : seen ? GRAY : GREEN);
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
            borderColor: colorAt(0),
          }}
        />
      ) : (
        Array.from({ length: N }).map((_, i) => {
          const span = 360 / N - gapDeg;
          const start = i * (360 / N) + gapDeg / 2;
          return <Arc key={i} S={S} stroke={stroke} start={start} span={span} color={colorAt(i)} />;
        })
      )}
      {/* Children own their inner placement — faces position their circle
          at the 5px ring inset (RingFace bakes it; chat-list wraps it). */}
      {children}
    </View>
  );
};

// WhatsApp's status ring — one arc per story with gaps. Per-item arcs go
// green while unseen and gray once viewed/deleted, so the ring itself
// reads "you watched N of M" before the viewer even opens.
export const StatusRing: React.FC<{
  uri: string | null;
  name: string;
  count: number;
  seen?: boolean;
  size?: number;
  // Green "+" badge bottom-left — the "حالتي" add affordance.
  showAdd?: boolean;
  // Latest story for the circle face (thumb for image/video/text/voice).
  item?: RingThumb | null;
  // Per-story viewed state — drives per-segment green/gray. Without it the
  // ring falls back to the single `seen` color.
  items?: RingItem[] | null;
  token?: string | null;
}> = ({ uri, name, count, seen = false, size = 56, showAdd = false, item, items, token }) => {
  const dark = useDarkMode();
  return (
    <StatusRingArcs size={size} count={count} seen={seen} items={items}>
      <RingFace item={item} uri={uri} name={name} size={size} token={token} dark={dark} />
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
    </StatusRingArcs>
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
  kindChip: {
    position: 'absolute',
    bottom: 2,
    right: isRTL() ? undefined : 2,
    left: isRTL() ? 2 : undefined,
    width: 15,
    height: 15,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#FFFFFF',
  },
});
