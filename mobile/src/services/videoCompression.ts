/**
 * WhatsApp-style local video compression.
 *
 * The native module is loaded lazily on purpose: an older binary must never
 * crash at module-evaluation time if a newer JS bundle is ever side-loaded.
 * When the module is absent or compression fails, callers fall back to the
 * original file — compression is an optimization, never a hard dependency.
 */

type CompressProgress = (percent: number) => void;

type CompressorVideoApi = {
  compress(
    uri: string,
    options: {
      compressionMethod?: 'auto' | 'manual';
      maxSize?: number;
      minimumFileSizeForCompress?: number;
      progressDivider?: number;
      preserveMetadata?: boolean;
    },
    onProgress?: (progress: number) => void
  ): Promise<string>;
  activateBackgroundTask?(): Promise<unknown>;
  deactivateBackgroundTask?(): Promise<unknown>;
};

let cachedVideoApi: CompressorVideoApi | null | false;

const loadVideoApi = (): CompressorVideoApi | null => {
  if (cachedVideoApi !== undefined) return cachedVideoApi || null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require: older binaries must fall back instead of crashing at module load.
    const mod = require('react-native-compressor');
    cachedVideoApi = mod?.Video?.compress ? (mod.Video as CompressorVideoApi) : false;
  } catch {
    cachedVideoApi = false;
  }
  return cachedVideoApi || null;
};

// The native module keeps ONE static wake lock. Several independent chat
// uploads may queue compression work, so reference-count it in JS — otherwise
// the first finisher would release the CPU while another video is still
// transcoding.
let wakeLockUsers = 0;
const acquireWakeLock = async (video: CompressorVideoApi) => {
  wakeLockUsers++;
  if (wakeLockUsers === 1) {
    try { await video.activateBackgroundTask?.(); } catch {}
  }
};
const releaseWakeLock = async (video: CompressorVideoApi) => {
  wakeLockUsers = Math.max(0, wakeLockUsers - 1);
  if (wakeLockUsers === 0) {
    try { await video.deactivateBackgroundTask?.(); } catch {}
  }
};

// Native transcoding is CPU/RAM-heavy. Serialise it globally: two concurrent
// long videos can otherwise OOM the app before either upload even starts.
let compressionChain: Promise<unknown> = Promise.resolve();

const normalizePercent = (p: number): number => {
  const pct = p <= 1 ? p * 100 : p;
  return Math.max(0, Math.min(100, pct));
};

/**
 * Compress one local video for upload. `hd` maps to a 1280px ceiling (the
 * app's HD semantics); standard sends use WhatsApp's 640px ceiling. Returns
 * the compressed file uri, or null when unavailable/failed.
 */
export const compressVideoForUpload = async (
  uri: string,
  opts: { hd?: boolean; onProgress?: CompressProgress } = {}
): Promise<string | null> => {
  const video = loadVideoApi();
  if (!video || !uri) return null;

  const run = compressionChain.then(async () => {
    try {
      // Transcoding long clips can take minutes. Hold the CPU while the native
      // compressor works; otherwise a screen-off/background transition can put
      // the device to sleep mid-file even though the process is still alive.
      await acquireWakeLock(video);
      const result = await video.compress(
        uri,
        {
          compressionMethod: 'auto',
          maxSize: opts.hd === false ? 640 : 1280,
          // Megabytes — clips already small enough for a mobile uplink should
          // not pay a full re-encode delay before they can even start sending.
          minimumFileSizeForCompress: 8,
          progressDivider: 1,
          preserveMetadata: true,
        },
        (p) => opts.onProgress?.(normalizePercent(p))
      );
      return typeof result === 'string' && result.length > 0 ? result : null;
    } catch {
      return null;
    } finally {
      await releaseWakeLock(video);
    }
  });
  compressionChain = run.catch(() => null);
  return run;
};
