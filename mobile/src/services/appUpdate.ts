/**
 * Self-update for the employee app — replaces manual APK sideloading.
 *
 * The server publishes releases via `php artisan crm:apk-publish`, which
 * registers the APK's real versionCode (aapt-parsed) and broadcasts an
 * `app.update` realtime event. This module checks the public
 * /api/app-release/latest endpoint, downloads the APK in-app with progress
 * (no browser), verifies size + sha256, then hands the file to the Android
 * package installer through our FileProvider content URI.
 *
 * The only unavoidable manual step is Android's own "update app?" system
 * dialog — silent installs require a device-owner/system app.
 */
import * as Application from 'expo-application';
import * as Device from 'expo-device';
import * as IntentLauncher from 'expo-intent-launcher';
import { Directory, File, Paths } from 'expo-file-system';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { Config } from '../constants/config';

export type LatestApk = {
  version_code: number;
  version_name: string;
  file_name: string;
  size_bytes: number;
  sha256: string | null;
  notes: string | null;
  mandatory: boolean;
  published_at: string | null;
  apk_url: string;
  // ABI splits — ~3x smaller than the universal APK. Present only when the
  // release staged <file>-arm64.apk / <file>-armv7.apk siblings; older
  // clients never see them.
  apk_url_arm64?: string | null;
  size_bytes_arm64?: number | null;
  sha256_arm64?: string | null;
  apk_url_armv7?: string | null;
  size_bytes_armv7?: number | null;
  sha256_armv7?: string | null;
};

const FLAG_GRANT_READ_URI_PERMISSION = 0x00000001;

export function installedVersionCode(): number {
  const raw = Application.nativeBuildVersion;
  const parsed = raw ? parseInt(raw, 10) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function fetchLatestRelease(): Promise<LatestApk | null> {
  try {
    const res = await fetch(
      `${Config.API_BASE_URL}/app-release/latest?v=${Date.now()}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    const body = await res.json();
    const r = body?.release;
    if (!r || typeof r.version_code !== 'number' || !r.apk_url) return null;
    return r as LatestApk;
  } catch {
    return null;
  }
}

export function updateAvailable(latest: LatestApk | null): boolean {
  if (!latest) return false;
  return latest.version_code > installedVersionCode();
}

// ── Liveness heartbeat ──────────────────────────────────────────────────
// One POST per cold start (and throttled foreground pings) — the server
// upserts a single row per install, so a device that "يقفل ويفتح لوحده"
// shows up as a sessions_count climbing fast. Fire-and-forget always:
// telemetry must never throw into app code.

const INSTALL_ID_KEY = 'wavixa.install_id';
const sessionStartedAt = new Date().toISOString();
const bootAt = Date.now();
let installIdPromise: Promise<string> | null = null;

function installId(): Promise<string> {
  if (!installIdPromise) {
    installIdPromise = (async () => {
      try {
        const saved = await AsyncStorage.getItem(INSTALL_ID_KEY);
        if (saved) return saved;
        const id = `inst_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
        await AsyncStorage.setItem(INSTALL_ID_KEY, id);
        return id;
      } catch {
        return `ephemeral_${Math.random().toString(36).slice(2, 10)}`;
      }
    })();
  }
  return installIdPromise;
}

export async function pingServer(token?: string | null): Promise<void> {
  try {
    const id = await installId();
    await fetch(`${Config.API_BASE_URL}/app-release/ping`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        install_id: id,
        app_version: Application.nativeApplicationVersion ?? null,
        version_code: installedVersionCode(),
        device:
          [Device.manufacturer, Device.modelName].filter(Boolean).join(' ') ||
          Device.deviceName ||
          null,
        session_started_at: sessionStartedAt,
        uptime_seconds: Math.round((Date.now() - bootAt) / 1000),
      }),
    });
  } catch {}
}

// Devices get their ABI's split APK — roughly a third of the universal size,
// so the installer parses it fast instead of sitting on a frozen-looking
// gap. Order matters: an arm64-userspace device lists arm64 AND armv7.
const deviceAbi = (): 'arm64' | 'armv7' | null => {
  const abis = Device.supportedCpuArchitectures || [];
  if (abis.some((a) => a.startsWith('arm64'))) return 'arm64';
  if (abis.some((a) => a.startsWith('armeabi'))) return 'armv7';
  return null;
};

const pickApk = (latest: LatestApk): { url: string; size: number; sha: string | null; abi: string } => {
  const abi = deviceAbi();
  const url = abi ? (latest as any)[`apk_url_${abi}`] : null;
  return {
    url: (url || latest.apk_url) as string,
    size: (abi ? (latest as any)[`size_bytes_${abi}`] : null) || latest.size_bytes,
    sha: (abi ? (latest as any)[`sha256_${abi}`] : null) || latest.sha256,
    abi: url ? abi! : 'universal',
  };
};

// Stale APKs from older versions — one file per release, so unbounded
// leftovers would slowly eat device storage. Cache dir included: builds
// before the document-dir move parked them there.
const reapStaleApks = (keepName: string) => {
  for (const dir of [new Directory(Paths.document), new Directory(Paths.cache)]) {
    try {
      for (const entry of dir.list()) {
        if (
          entry instanceof File &&
          /^wavixa-v\d+(-arm64|-armv7)?\.apk$/.test(entry.name) &&
          entry.name !== keepName
        ) {
          try { entry.delete(); } catch {}
        }
      }
    } catch {}
  }
};

/**
 * Downloads the release APK into the files dir with byte progress —
 * Paths.document, NOT cache: Android evicts the cache under storage pressure
 * and a vanished file is exactly what makes the install dialog die mid-open.
 * Skips the transfer when a previous run already fetched a verified copy of
 * the same versionCode (e.g. the user backed out of the installer and came
 * back). Throws on size/sha256 mismatch — corrupt files never reach the
 * installer.
 */
export async function downloadApk(
  latest: LatestApk,
  onProgress?: (written: number, total: number) => void
): Promise<File> {
  const pick = pickApk(latest);
  const target = new File(
    Paths.document,
    `wavixa-v${latest.version_code}${pick.abi !== 'universal' ? `-${pick.abi}` : ''}.apk`
  );

  if (target.exists && (await verifyFile(target, pick))) {
    reapStaleApks(target.name);
    onProgress?.(pick.size, pick.size);
    return target;
  }
  if (target.exists) {
    try { target.delete(); } catch {}
  }

  const task = File.createDownloadTask(pick.url, target, {
    onProgress: ({ bytesWritten, totalBytes }) => {
      onProgress?.(bytesWritten, totalBytes > 0 ? totalBytes : pick.size);
    },
  });

  let file: File | null;
  try {
    file = await task.downloadAsync();
  } catch (e) {
    try { target.delete(); } catch {}
    throw e;
  }

  if (!file || !(await verifyFile(file, pick))) {
    try { file?.delete(); } catch {}
    throw new Error('Downloaded APK failed integrity check');
  }
  reapStaleApks(file.name);
  return file;
}

async function verifyFile(
  file: File,
  expect: { size: number; sha: string | null }
): Promise<boolean> {
  try {
    if (!file.exists) return false;
    if (expect.size > 0 && file.size !== expect.size) return false;
    if (expect.sha) {
      const digest = await file.digest('SHA-256');
      if (digest.toLowerCase() !== expect.sha.toLowerCase()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Hands the verified APK to the system installer. If the user never granted
 * "install unknown apps" for this app, the intent is denied — open our
 * MANAGE_UNKNOWN_APP_SOURCES settings page so they can flip it and return.
 * Returns true when an install or settings screen was opened.
 */
export async function launchInstaller(file: File): Promise<'installer' | 'settings' | 'failed'> {
  if (Platform.OS !== 'android') return 'failed';
  try {
    // NO FLAG_ACTIVITY_NEW_TASK: the installer must live on OUR task so it
    // survives an app switch and Back returns to the app. In its own task
    // OEM memory killers can reap the install window by itself — which is
    // exactly the "the dialog disappeared" the users report.
    await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
      data: file.contentUri,
      type: 'application/vnd.android.package-archive',
      flags: FLAG_GRANT_READ_URI_PERMISSION,
    });
    return 'installer';
  } catch {
    // fall through to the settings deep-link
  }
  try {
    await IntentLauncher.startActivityAsync(
      IntentLauncher.ActivityAction.MANAGE_UNKNOWN_APP_SOURCES,
      { data: `package:${Application.applicationId}` }
    );
    return 'settings';
  } catch {
    return 'failed';
  }
}
