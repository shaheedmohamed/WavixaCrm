import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, AppState, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { File } from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Application from 'expo-application';
import { realtime } from '../services/realtime';
import { useAuth } from '../context/AuthContext';
import {
  downloadApk,
  fetchLatestRelease,
  launchInstaller,
  pingServer,
  updateAvailable,
  type LatestApk,
} from '../services/appUpdate';
import { Colors, ChatDark } from '../constants/theme';
import { useDarkMode } from '../hooks/useDarkMode';
import { t, tf, useDirStyles } from '../services/i18n';

const RECHECK_MS = 5 * 60 * 1000;
// "لاحقاً" isn't forever — the strip comes back after this so a delayed
// update still nags until it's installed.
const REMIND_MS = 30 * 60 * 1000;

type GatePhase = 'idle' | 'downloading' | 'ready' | 'install_blocked' | 'error';

/**
 * Silent self-update. Polls /api/app-release/latest on launch, every
 * foreground return and on a 5-minute timer — plus instantly via the
 * `app.update` realtime event. A pending release downloads in the
 * background with zero UI; only once the APK is verified does a thin top
 * banner offer the install. Nothing ever blocks the app — the user can
 * dismiss the strip and keep working; it reappears on the next version.
 *
 * Android only — iOS builds ignore the gate entirely.
 */
export const UpdateGate: React.FC = () => {
  const dl = useDirStyles(baseDl);
  const styles = useDirStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const dark = useDarkMode();
  const { token } = useAuth();
  const tokenRef = useRef<string | null>(token);
  useEffect(() => {
    tokenRef.current = token;
  }, [token]);
  const lastPingRef = useRef(0);
  const [latest, setLatest] = useState<LatestApk | null>(null);
  const [phase, setPhase] = useState<GatePhase>('idle');
  // Dismissal is per-version — a newer publish re-shows the banner.
  const [dismissedFor, setDismissedFor] = useState(0);
  const [connBusy, setConnBusy] = useState(false);
  const fileRef = useRef<File | null>(null);
  const busyRef = useRef(false);
  // 60s between download attempts — a failing endpoint must not hot-loop
  // a 130MB fetch every render cycle.
  const lastAttemptRef = useRef(0);
  // Auto-resume the installer ONLY right after we sent the user to the
  // unknown-sources screen. Re-firing on every foreground return loops
  // the settings intent forever — the app pops back up by itself.
  const wentToSettingsRef = useRef(false);
  const [installBusy, setInstallBusy] = useState(false);
  const installBusyRef = useRef(false);
  const lastCheckRef = useRef(0);
  const latestRef = useRef<LatestApk | null>(null);
  const remindTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [slide] = useState(() => new Animated.Value(-1));

  const check = useCallback(async (force = false) => {
    if (Platform.OS !== 'android') return;
    // Hard floor on check frequency — a foreground/retap storm must not
    // hammer the endpoint (seen live: ~1.1s hits from a looping device).
    if (!force && Date.now() - lastCheckRef.current < 15_000) return;
    lastCheckRef.current = Date.now();
    const rel = await fetchLatestRelease();
    if (!updateAvailable(rel)) {
      latestRef.current = null;
      setLatest(null);
      fileRef.current = null;
      return;
    }
    // A newer release landed while an older download sat ready — drop the
    // stale file so the effect below fetches the right APK.
    if (rel!.version_code !== latestRef.current?.version_code) {
      fileRef.current = null;
      lastAttemptRef.current = 0; // fresh publish — bypass the retry cooldown
      setPhase('idle');
    }
    latestRef.current = rel;
    setLatest(rel);
  }, []);

  const startDownload = useCallback(async (rel: LatestApk) => {
    if (busyRef.current || Date.now() - lastAttemptRef.current < 60_000) return;
    busyRef.current = true;
    lastAttemptRef.current = Date.now();
    setPhase('downloading');
    try {
      const file = await downloadApk(rel);
      fileRef.current = file;
      setPhase('ready');
    } catch {
      // Silent — the next 5-min/foreground check retries automatically.
      setPhase('error');
    } finally {
      busyRef.current = false;
    }
  }, []);

  const install = useCallback(async () => {
    const file = fileRef.current;
    if (!file || installBusyRef.current) return;
    // The cache/files eviction ate the file since the download — refetch
    // instead of handing the installer a dead URI (shows as a dialog that
    // opens and instantly dies).
    if (!file.exists) {
      fileRef.current = null;
      setPhase('idle');
      if (latestRef.current) startDownload(latestRef.current);
      return;
    }
    installBusyRef.current = true;
    setInstallBusy(true);
    try {
      const res = await launchInstaller(file);
      if (res === 'settings') {
        // We auto-fell into the unknown-sources screen — flag it so coming
        // back foregrounds the installer without a second tap.
        wentToSettingsRef.current = true;
        setPhase('install_blocked');
      } else if (res !== 'installer') {
        setPhase('install_blocked');
      }
    } finally {
      installBusyRef.current = false;
      setInstallBusy(false);
    }
  }, [startDownload]);

  const dismiss = useCallback((versionCode: number) => {
    setDismissedFor(versionCode);
    if (remindTimer.current) clearTimeout(remindTimer.current);
    remindTimer.current = setTimeout(() => setDismissedFor(0), REMIND_MS);
  }, []);

  useEffect(
    () => () => {
      if (remindTimer.current) clearTimeout(remindTimer.current);
    },
    []
  );

  // Download is TAP-GATED, never automatic: releases ship almost daily and a
  // silent ~130MB pull per release per device burned mobile data + CPU in the
  // background — the phone got hot and laggy with no visible cause. The
  // banner announces the release; the fetch starts only when the user asks.
  const requestInstall = useCallback(() => {
    if (fileRef.current) {
      install();
      return;
    }
    if (latestRef.current) {
      void startDownload(latestRef.current).then(() => {
        // User already consented by tapping — go straight to the installer.
        if (fileRef.current) install();
      });
    }
  }, [install, startDownload]);

  const phaseRef = useRef<GatePhase>(phase);
  const installRef = useRef(install);

  useEffect(() => {
    phaseRef.current = phase;
    installRef.current = install;
  }, [phase, install]);

  useEffect(() => {
    const kickoff = setTimeout(check, 0);
    // Liveness heartbeat — cold-start ping is how "الاب بيقفل لوحده" shows
    // up in data; foreground pings are throttled to one per minute.
    void pingServer(tokenRef.current);
    lastPingRef.current = Date.now();
    const timer = setInterval(check, RECHECK_MS);
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      if (Date.now() - lastPingRef.current > 60_000) {
        lastPingRef.current = Date.now();
        void pingServer(tokenRef.current);
      }
      check();
      // Back from the unknown-sources screen → resume the installer once.
      // Only when WE sent them there — a blind install_blocked → launch on
      // every foreground traps the app in an intent loop.
      if (phaseRef.current === 'install_blocked' && fileRef.current && wentToSettingsRef.current) {
        wentToSettingsRef.current = false;
        installRef.current();
      }
    });
    const offRealtime = realtime.on((ev) => {
      if (ev.type === 'app.update') check();
    });
    const offStatus = realtime.onStatus((s) => {
      setConnBusy(s === 'connecting' || s === 'disconnected');
    });
    return () => {
      clearTimeout(kickoff);
      clearInterval(timer);
      sub.remove();
      offRealtime();
      offStatus();
    };
  }, [check]);

  const bannerVisible =
    !!latest &&
    (latest.version_code !== dismissedFor || phase === 'install_blocked');

  useEffect(() => {
    Animated.timing(slide, {
      toValue: bannerVisible ? 0 : -1,
      duration: 200,
      useNativeDriver: true,
    }).start();
  }, [bannerVisible, slide]);

  if (!latest) return null;

  const top = insets.top + (connBusy ? 34 : 0);
  const blocked = phase === 'install_blocked';

  return (
    <Animated.View
      pointerEvents={bannerVisible ? 'auto' : 'none'}
      style={[
        styles.wrap,
        {
          paddingTop: top,
          transform: [
            {
              translateY: slide.interpolate({
                inputRange: [-1, 0],
                outputRange: [-(top + 72), 0],
              }),
            },
          ],
        },
      ]}
    >
      <View style={[styles.card, dark && dl.card]}>
        <Ionicons
          name={blocked ? 'shield-checkmark-outline' : 'arrow-down-circle'}
          size={22}
          color={Colors.primary}
        />
        <View style={styles.textWrap}>
          <Text style={[styles.title, dark && dl.title]}>
            {blocked ? t('محتاج إذن التثبيت') : tf('تحديث {} متاح', latest.version_name)}
          </Text>
          <Text style={[styles.sub, dark && dl.sub]}>
            {blocked
              ? t('فعّل «تثبيت من مصادر غير معروفة» من الإعدادات')
              : phase === 'downloading'
                ? t('جاري تحميل التحديث…')
                : tf('~{}MB — ثبّته لما تكون فاضي', Math.max(1, Math.round((latest.size_bytes || 0) / 1048576)))}
          </Text>
        </View>
        <TouchableOpacity
          style={styles.actionBtn}
          activeOpacity={0.85}
          disabled={installBusy || phase === 'downloading'}
          onPress={blocked
            ? () => {
                wentToSettingsRef.current = true;
                IntentLauncher.startActivityAsync(
                  IntentLauncher.ActivityAction.MANAGE_UNKNOWN_APP_SOURCES,
                  { data: `package:${Application.applicationId}` }
                ).catch(() => {});
              }
            : requestInstall}
        >
          <Text style={styles.actionText}>
            {blocked
              ? t('الإعدادات')
              : phase === 'downloading'
                ? t('بيحمّل…')
                : installBusy
                  ? t('جاري…')
                  : t('ثبّت')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.dismissBtn}
          hitSlop={10}
          onPress={() => dismiss(latest.version_code)}
        >
          <Ionicons name="close" size={17} color={dark ? ChatDark.meta : '#8A9BA8'} />
        </TouchableOpacity>
      </View>
    </Animated.View>
  );
};

const baseStyles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 998,
    paddingHorizontal: 10,
    paddingBottom: 4,
  },
  card: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 12,
    elevation: 8,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  textWrap: { flex: 1, alignItems: 'flex-end' },
  title: { fontSize: 13.5, fontWeight: '800', color: '#111B21', textAlign: 'right' },
  sub: { fontSize: 11.5, color: '#667781', textAlign: 'right', marginTop: 1 },
  actionBtn: {
    backgroundColor: Colors.primary,
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  actionText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  dismissBtn: { padding: 4 },
});


// «الوضع الداكن»
const baseDl = StyleSheet.create({
  card: { backgroundColor: ChatDark.surface },
  title: { color: ChatDark.text },
  sub: { color: ChatDark.textSub },
});
