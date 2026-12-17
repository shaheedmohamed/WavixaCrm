import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { createAudioPlayer, AudioPlayer, AudioStatus, setAudioModeAsync } from 'expo-audio';
import { Message } from '../types/crm';
import { Colors, ChatDark } from '../constants/theme';
import { formatAudioSeconds, waveformBars } from '../services/media';
import { getCachedMediaUri, subscribeMediaCache } from '../services/mediaCache';
import { useDirStyles } from '../services/i18n';

// Only one voice note plays at a time — starting one pauses the previous.
let activePlayer: { key: string; pause: () => void } | null = null;

// On Android, expo-audio's play() first requests transient audio focus; if
// the system denies or delays it the call silently does nothing and the
// button looks dead. mixWithOthers skips that focus request entirely so a
// tap always reaches the real player. Re-applied if recording toggled mode.
let audioModeMixReady = false;
export const invalidatePlaybackAudioMode = () => {
  audioModeMixReady = false;
};
const ensureAudioMode = (): Promise<void> => {
  if (audioModeMixReady) return Promise.resolve();
  return setAudioModeAsync({
    allowsRecording: false,
    playsInSilentMode: true,
    interruptionMode: 'mixWithOthers',
  })
    .then(() => {
      audioModeMixReady = true;
    })
    .catch(() => {});
};

const SPEEDS = [1, 1.5, 2];
const MAX_BARS = 72;

interface AudioMessageBubbleProps {
  message: Message;
  uri: string;
  isOutgoing: boolean;
  avatarUri?: string | null;
  avatarFallback?: string;
  footer?: React.ReactNode;
  /** WhatsApp-dark palette on the waDark wallpaper. */
  dark?: boolean;
}

/** WhatsApp voice-note look: play control on one end of the bubble, the
 *  sender avatar on the other end (it swaps to a 1×/1.5×/2× speed control
 *  while playing), and a dense seekable waveform filling the middle. */
const AudioMessageBubbleComponent: React.FC<AudioMessageBubbleProps> = ({
  message,
  uri,
  isOutgoing,
  avatarUri,
  avatarFallback,
  footer,
  dark = false,
}) => {
  const styles = useDirStyles(baseStyles);
  const key = String(message.id || message.message_id);
  // The prefetch cache drops the file on disk ahead of the tap — a file://
  // player loads instantly where the remote URI would buffer first.
  const cachedUri = useSyncExternalStore(subscribeMediaCache, () => getCachedMediaUri(message));
  const playerRef = useRef<AudioPlayer | null>(null);
  const subRef = useRef<{ remove: () => void } | null>(null);
  // User intent to hear audio — survives the load/buffer gap where the
  // player reports playing=false even though play() was issued.
  const wantPlayRef = useRef(false);
  const mountedRef = useRef(true);
  const playerUriRef = useRef<string | null>(null);
  const rateRef = useRef(1);
  const [rate, setRate] = useState(1);
  const [status, setStatus] = useState<Pick<AudioStatus, 'playing' | 'currentTime' | 'duration' | 'isLoaded' | 'didJustFinish'>>({
    playing: false,
    currentTime: 0,
    duration: 0,
    isLoaded: false,
    didJustFinish: false,
  });

  // Smooth the raw bars so heights vary gradually — a real voice
  // waveform silhouette instead of visual noise.
  const bars = useMemo(() => {
    const raw = waveformBars(key, MAX_BARS);
    const smooth = raw.map((h, i) => {
      const prev = raw[Math.max(0, i - 1)];
      const next = raw[Math.min(raw.length - 1, i + 1)];
      return (prev + h * 2 + next) / 4;
    });
    const smooth2 = smooth.map((h, i) => {
      const prev = smooth[Math.max(0, i - 1)];
      const next = smooth[Math.min(smooth.length - 1, i + 1)];
      return (prev + h * 2 + next) / 4;
    });
    // Rescale into an 8–26px band — tall enough to balance the 40px
    // avatar instead of looking like a faint scratch beside it.
    const min = Math.min(...smooth2);
    const max = Math.max(...smooth2);
    const span = Math.max(1, max - min);
    return smooth2.map((h) => 8 + ((h - min) / span) * 18);
  }, [key]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      wantPlayRef.current = false;
      subRef.current?.remove();
      subRef.current = null;
      try {
        playerRef.current?.release();
      } catch {}
      playerRef.current = null;
      playerUriRef.current = null;
      if (activePlayer?.key === key) activePlayer = null;
    };
  }, [key]);

  const ensurePlayer = (): AudioPlayer => {
    const targetUri = cachedUri || uri;
    if (playerRef.current && playerUriRef.current !== targetUri && !wantPlayRef.current && !status.playing) {
      try {
        playerRef.current.replace({ uri: targetUri });
        playerUriRef.current = targetUri;
      } catch {}
    }
    if (!playerRef.current) {
      const p = createAudioPlayer({ uri: targetUri }, { updateInterval: 150 });
      playerUriRef.current = targetUri;
      try {
        p.shouldCorrectPitch = true;
        if (rateRef.current !== 1) p.setPlaybackRate(rateRef.current, 'high');
      } catch {}
      playerRef.current = p;
      subRef.current = p.addListener('playbackStatusUpdate', (s: AudioStatus) => {
        if (!mountedRef.current) return;
        if (s.error) {
          wantPlayRef.current = false;
          console.warn('[voice] playback error:', s.error);
        }
        if (s.didJustFinish) {
          wantPlayRef.current = false;
        } else if (wantPlayRef.current && s.isLoaded && !s.playing && !s.error) {
          // play() issued before the remote file finished loading is a
          // no-op — re-fire it the moment the player reports ready.
          try { p.play(); } catch {}
        }
        const nextPlaying = s.playing || wantPlayRef.current;
        setStatus((prev) => {
          if (
            prev.playing === nextPlaying &&
            prev.isLoaded === s.isLoaded &&
            prev.didJustFinish === s.didJustFinish &&
            Math.round(prev.currentTime * 10) === Math.round(s.currentTime * 10) &&
            Math.round(prev.duration * 10) === Math.round(s.duration * 10)
          ) {
            return prev;
          }
          return {
            playing: nextPlaying,
            currentTime: s.currentTime,
            duration: s.duration,
            isLoaded: s.isLoaded,
            didJustFinish: s.didJustFinish,
          };
        });
      });
    }
    return playerRef.current;
  };

  const toggle = () => {
    const p = ensurePlayer();
    if (status.playing || wantPlayRef.current) {
      wantPlayRef.current = false;
      try { p.pause(); } catch {}
      setStatus((prev) => ({ ...prev, playing: false }));
      return;
    }
    if (activePlayer && activePlayer.key !== key) {
      try { activePlayer.pause(); } catch {}
    }
    activePlayer = { key, pause: () => { wantPlayRef.current = false; try { p.pause(); } catch {} } };
    if (status.didJustFinish) {
      try { p.seekTo(0); } catch {}
    }
    wantPlayRef.current = true;
    // Flip to pause instantly — buffering a remote file can take a
    // moment and an unchanged icon feels like the tap didn't register.
    setStatus((prev) => ({ ...prev, playing: true }));
    if (audioModeMixReady) {
      try { p.play(); } catch {}
      return;
    }
    ensureAudioMode().then(() => {
      if (mountedRef.current && wantPlayRef.current && playerRef.current === p) {
        try { p.play(); } catch {}
      }
    });
  };

  const cycleRate = () => {
    const next = SPEEDS[(SPEEDS.indexOf(rateRef.current) + 1) % SPEEDS.length];
    rateRef.current = next;
    setRate(next);
    try {
      playerRef.current?.setPlaybackRate(next, 'high');
    } catch {}
  };

  const seek = (evt: any, width: number) => {
    const p = playerRef.current;
    const total = status.duration || message.media_meta?.seconds || 0;
    if (!p || !width || !total) return;
    const ratio = Math.min(1, Math.max(0, evt.nativeEvent.locationX / width));
    p.seekTo(ratio * total);
    setStatus((prev) => ({ ...prev, currentTime: ratio * total }));
  };

  const duration = status.duration || message.media_meta?.seconds || 0;
  const playedRatio = duration > 0 ? Math.min(1, status.currentTime / duration) : 0;
  const accent = Colors.primary;
  const dimColor = dark
    ? isOutgoing
      ? 'rgba(233,241,238,0.35)'
      : ChatDark.surfaceAlt
    : isOutgoing
      ? '#9FCDAA'
      : '#B9C6CC';
  const iconColor = dark ? ChatDark.text : '#54656F';

  // While the note plays, the avatar spot turns into the speed control.
  const showSpeed = status.playing || (status.currentTime > 0 && !status.didJustFinish);

  const label =
    status.currentTime > 0 && !status.didJustFinish
      ? formatAudioSeconds(status.currentTime)
      : formatAudioSeconds(duration);

  const avatarOrSpeed = showSpeed ? (
    <Pressable
      onPress={cycleRate}
      style={[styles.speedCircle, { borderColor: accent }, dark && styles.speedCircleDark]}
      hitSlop={5}
    >
      <Text style={[styles.speedText, { color: accent }]}>{rate}×</Text>
    </Pressable>
  ) : (
    <View style={styles.avatarWrap}>
      {avatarUri ? (
        <Image source={{ uri: avatarUri }} style={styles.avatarImg} contentFit="cover" />
      ) : (
        <View style={styles.avatarFallback}>
          <Text style={styles.avatarLetter}>
            {(avatarFallback || ' ').charAt(0).toUpperCase()}
          </Text>
        </View>
      )}
      <View
        style={[
          styles.micBadge,
          {
            borderColor: isOutgoing
              ? dark ? ChatDark.bubbleOut : '#D9FDD3'
              : dark ? ChatDark.bubbleIn : '#FFFFFF',
          },
        ]}
      >
        <MaterialCommunityIcons name="microphone" size={8} color="#FFFFFF" />
      </View>
    </View>
  );

  const playBtn = (
    <Pressable onPress={toggle} style={styles.playBtn} hitSlop={6}>
      {status.playing ? (
        <Ionicons name="pause" size={28} color={iconColor} />
      ) : (
        <Ionicons name="play" size={28} color={iconColor} style={{ marginLeft: 3 }} />
      )}
    </Pressable>
  );

  const wave = (
    <View style={styles.mid}>
      <WaveBars
        bars={bars}
        playedRatio={playedRatio}
        showThumb={playedRatio > 0 || status.playing}
        played={accent}
        dim={dimColor}
        thumbBorder={dark ? ChatDark.bubbleIn : '#FFFFFF'}
        onSeek={seek}
      />
    </View>
  );

  return (
    <View>
      <View style={styles.row}>
        {/* Play on one end, avatar/speed on the other — waveform
            fills the middle like WhatsApp. */}
        {isOutgoing ? (
          <>
            {playBtn}
            {wave}
            {avatarOrSpeed}
          </>
        ) : (
          <>
            {avatarOrSpeed}
            {wave}
            {playBtn}
          </>
        )}
      </View>

      {/* Duration + send-time share one bottom line, like WhatsApp. */}
      <View style={styles.footerRow}>
        <View style={styles.durationWrap}>
          <MaterialCommunityIcons name="microphone" size={10} color="#8696A0" />
          <Text style={[styles.durationText, dark && styles.durationTextDark]}>{label}</Text>
        </View>
        {/* Keep the time+ticks as ONE glued block so space-between
            only splits duration vs. the whole footer group. */}
        <View style={styles.footerRight}>{footer}</View>
      </View>
    </View>
  );
};

const BAR_W = 3;
const BAR_GAP = 3;

const WaveBars: React.FC<{
  bars: number[];
  playedRatio: number;
  showThumb: boolean;
  played: string;
  dim: string;
  thumbBorder: string;
  onSeek: (evt: any, width: number) => void;
}> = ({ bars, playedRatio, showThumb, played, dim, thumbBorder, onSeek }) => {
  // Waveform is a physical time axis — plays left→right in every language
  // (the seek thumb is positioned by physical `left:` px), so keep the row.
  const styles = useDirStyles(baseStyles, { keepRow: ['barsTrack'] });
  const [width, setWidth] = useState(0);
  // Fit as many bars as the real width allows (capped to keep row views lean).
  const count = Math.max(14, Math.min(38, Math.floor((width + BAR_GAP) / (BAR_W + BAR_GAP))));
  const shown = useMemo(() => {
    if (bars.length <= count) return bars;
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      out.push(bars[Math.floor((i * bars.length) / count)]);
    }
    return out;
  }, [bars, count]);
  const thumbX = Math.max(0, Math.min(1, playedRatio)) * width;
  return (
    <Pressable
      style={styles.barsTrack}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      onPress={(e) => onSeek(e, width)}
    >
      {shown.map((h, i) => (
        <View
          key={i}
          style={[
            styles.bar,
            { height: h, backgroundColor: i / count < playedRatio ? played : dim },
          ]}
        />
      ))}
      {width > 0 && showThumb ? (
        <View
          style={[
            styles.thumb,
            {
              left: Math.min(width - 11, Math.max(0, thumbX - 5.5)),
              backgroundColor: '#53BDEB',
              borderColor: thumbBorder,
            },
          ]}
        />
      ) : null}
    </Pressable>
  );
};

const baseStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 235,
    maxWidth: 290,
    gap: 10,
    paddingVertical: 3,
  },
  playBtn: {
    width: 36,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mid: {
    flex: 1,
    justifyContent: 'center',
  },
  barsTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: BAR_GAP,
    height: 28,
    position: 'relative',
  },
  bar: {
    width: BAR_W,
    borderRadius: 2,
  },
  thumb: {
    position: 'absolute',
    top: 8.5,
    width: 11,
    height: 11,
    borderRadius: 5.5,
    borderWidth: 2,
    borderColor: '#FFFFFF',
    elevation: 1,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  durationWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  footerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  durationText: {
    fontSize: 10.5,
    color: '#667781',
    fontVariant: ['tabular-nums'],
  },
  durationTextDark: {
    color: ChatDark.meta,
  },
  speedCircleDark: {
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  speedCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1.6,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.7)',
  },
  speedText: {
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  avatarWrap: {
    position: 'relative',
  },
  avatarImg: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#C4CDD1',
  },
  avatarFallback: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#8AA0A9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarLetter: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  micBadge: {
    position: 'absolute',
    bottom: -1,
    right: -1,
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#53BDEB',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
  },
});

export const AudioMessageBubble = React.memo(AudioMessageBubbleComponent);
