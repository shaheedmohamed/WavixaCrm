import React from 'react';
import { View, StyleSheet, Dimensions } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { MaterialCommunityIcons, Ionicons } from '@expo/vector-icons';
import { ChatDark } from '../constants/theme';
import { useDirStyles } from '../services/i18n';

interface ChatWallpaperProps {
  customUri?: string | null;
  mode?: 'default' | 'waDark';
}

// Bundled WhatsApp dark doodle tile (491x518, opaque dark bg) — the exact
// pattern from the WhatsApp dark-theme wallpaper. Tiled at ~0.65 of its
// pixel size, which matches the density WhatsApp renders it at on phones.
const WA_DOODLE = require('../../assets/whatsapp-doodle.png');
const DOODLE_TILE_W = 320;
const DOODLE_TILE_H = Math.round((DOODLE_TILE_W * 518) / 491); // keep 491:518 aspect

type MotifSpec = {
  lib: 'mci' | 'ion';
  name: string;
  size: number;
  rot: string;
  tone: 'warm' | 'brand';
};

const MOTIFS: MotifSpec[] = [
  { lib: 'mci', name: 'message-text-outline', size: 20, rot: '-14deg', tone: 'brand' },
  { lib: 'ion', name: 'sparkles-outline', size: 17, rot: '12deg', tone: 'warm' },
  { lib: 'mci', name: 'send-outline', size: 19, rot: '-22deg', tone: 'warm' },
  { lib: 'mci', name: 'headset', size: 20, rot: '16deg', tone: 'brand' },
  { lib: 'ion', name: 'checkmark-done-outline', size: 19, rot: '-8deg', tone: 'brand' },
  { lib: 'mci', name: 'star-four-points-outline', size: 16, rot: '20deg', tone: 'warm' },
  { lib: 'mci', name: 'lightning-bolt-outline', size: 19, rot: '-15deg', tone: 'warm' },
  { lib: 'ion', name: 'chatbubbles-outline', size: 20, rot: '10deg', tone: 'brand' },
  { lib: 'mci', name: 'shield-check-outline', size: 18, rot: '-12deg', tone: 'warm' },
  { lib: 'ion', name: 'heart-outline', size: 17, rot: '18deg', tone: 'warm' },
  { lib: 'mci', name: 'tag-outline', size: 18, rot: '-20deg', tone: 'brand' },
  { lib: 'ion', name: 'mic-outline', size: 18, rot: '14deg', tone: 'warm' },
  { lib: 'mci', name: 'camera-outline', size: 18, rot: '-10deg', tone: 'warm' },
  { lib: 'mci', name: 'compass-outline', size: 19, rot: '22deg', tone: 'brand' },
  { lib: 'ion', name: 'document-text-outline', size: 18, rot: '-16deg', tone: 'warm' },
  { lib: 'mci', name: 'clock-outline', size: 17, rot: '8deg', tone: 'warm' },
  { lib: 'ion', name: 'bookmark-outline', size: 17, rot: '-18deg', tone: 'brand' },
  { lib: 'mci', name: 'Creation', size: 16, rot: '0deg', tone: 'warm' },
];

const SAFE_MOTIFS: MotifSpec[] = MOTIFS.map((m) =>
  m.name === 'Creation' ? { ...m, name: 'shape-outline' } : m
);

type WallpaperNode =
  | {
      kind: 'icon';
      key: string;
      left: number;
      top: number;
      rot: string;
      lib: 'mci' | 'ion';
      name: string;
      size: number;
      color: string;
    }
  | {
      kind: 'dot';
      key: string;
      left: number;
      top: number;
      size: number;
      ring: boolean;
    };

const layoutCache = new Map<string, WallpaperNode[]>();

const getWallpaperNodes = (width: number, height: number): WallpaperNode[] => {
  const key = `${Math.round(width)}x${Math.round(height)}`;
  const cached = layoutCache.get(key);
  if (cached) return cached;

  const cols = Math.max(3, Math.ceil(width / 128));
  const rows = Math.max(5, Math.ceil(height / 132));
  const cellW = width / cols;
  const cellH = height / rows;

  const nodes: WallpaperNode[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = (r * 7 + c * 3) % SAFE_MOTIFS.length;
      const spec = SAFE_MOTIFS[idx];
      const staggerX = r % 2 === 1 ? cellW * 0.42 : 0;
      const jitterX = (((r * 13 + c * 29) % 11) - 5) * 2.2;
      const jitterY = (((r * 19 + c * 17) % 11) - 5) * 2.2;
      const left = c * cellW + staggerX + jitterX + 10;
      const top = r * cellH + jitterY + 10;
      if (left > width - 16) continue;

      nodes.push({
        kind: 'icon',
        key: `m-${r}-${c}`,
        left,
        top,
        rot: spec.rot,
        lib: spec.lib,
        name: spec.name,
        size: spec.size,
        color:
          spec.tone === 'brand'
            ? 'rgba(11, 77, 60, 0.085)'
            : 'rgba(110, 96, 80, 0.095)',
      });

      if ((r + c) % 2 === 0) {
        nodes.push({
          kind: 'dot',
          key: `d-${r}-${c}`,
          left: left + cellW * 0.44,
          top: top + cellH * 0.46,
          size: (r + c) % 4 === 0 ? 5 : 3.5,
          ring: (r + c) % 4 === 0,
        });
      }
    }
  }
  layoutCache.set(key, nodes);
  return nodes;
};

const ChatWallpaperComponent: React.FC<ChatWallpaperProps> = ({ customUri, mode }) => {
  const styles = useDirStyles(baseStyles);
  if (customUri) {
    return (
      <Image
        source={{ uri: customUri }}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
      />
    );
  }

  const { width, height } = Dimensions.get('window');

  if (mode === 'waDark') {
    const cols = Math.ceil(width / DOODLE_TILE_W);
    const rows = Math.ceil(height / DOODLE_TILE_H);
    const tiles: React.ReactNode[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        tiles.push(
          <Image
            key={`t-${r}-${c}`}
            source={WA_DOODLE}
            style={{
              position: 'absolute',
              left: c * DOODLE_TILE_W,
              top: r * DOODLE_TILE_H,
              width: DOODLE_TILE_W,
              height: DOODLE_TILE_H,
            }}
            contentFit="fill"
          />
        );
      }
    }
    return (
      <View style={styles.darkCanvas} pointerEvents="none">
        {tiles}
        {/* The header above is a deep-green gradient — fade the wallpaper's
            top edge out of it so the canvas slides out of the bar instead of
            butting a flat dark field against it. Bottom fade eases the
            canvas into the composer strip. */}
        <LinearGradient
          colors={['rgba(9,60,46,0.95)', 'rgba(10,37,30,0.55)', 'rgba(11,27,22,0)']}
          style={styles.topFade}
        />
        <LinearGradient
          colors={['rgba(11,27,22,0)', 'rgba(8,45,34,0.6)']}
          style={styles.bottomFade}
        />
      </View>
    );
  }
  const nodes = getWallpaperNodes(width, height);

  return (
    <View style={styles.patternCanvas} pointerEvents="none">
      {nodes.map((n) =>
        n.kind === 'icon' ? (
          <View
            key={n.key}
            style={{
              position: 'absolute',
              left: n.left,
              top: n.top,
              transform: [{ rotate: n.rot }],
            }}
          >
            {n.lib === 'mci' ? (
              <MaterialCommunityIcons name={n.name as any} size={n.size} color={n.color} />
            ) : (
              <Ionicons name={n.name as any} size={n.size} color={n.color} />
            )}
          </View>
        ) : (
          <View
            key={n.key}
            style={{
              position: 'absolute',
              left: n.left,
              top: n.top,
              width: n.size,
              height: n.size,
              borderRadius: 3,
              borderWidth: n.ring ? 1 : 0,
              borderColor: 'rgba(11, 77, 60, 0.08)',
              backgroundColor: n.ring ? 'transparent' : 'rgba(110, 96, 80, 0.08)',
            }}
          />
        )
      )}
    </View>
  );
};

const baseStyles = StyleSheet.create({
  patternCanvas: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#ECE5DD',
    overflow: 'hidden',
  },
  darkCanvas: {
    ...StyleSheet.absoluteFill,
    backgroundColor: ChatDark.bg,
    overflow: 'hidden',
  },
  topFade: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 170,
  },
  bottomFade: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 110,
  },
});

export const ChatWallpaper = React.memo(ChatWallpaperComponent);
