import type { ShareIntent, ShareIntentFile } from 'expo-share-intent';
import type { PendingMedia } from '../components/MediaComposerModal';

export interface IncomingSharePayload {
  files: PendingMedia[];
  text: string | null;
  webUrl: string | null;
}

const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'bmp']);
const VIDEO_EXT = new Set(['mp4', 'mov', 'm4v', '3gp', 'mkv', 'webm', 'avi']);
const AUDIO_EXT = new Set(['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'amr', 'flac', 'wma']);

export const mediaTypeForSharedFile = (
  mimeType?: string | null,
  fileName?: string | null
): PendingMedia['type'] => {
  const mime = (mimeType || '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  const ext = (fileName || '').split('.').pop()?.toLowerCase() || '';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  if (AUDIO_EXT.has(ext)) return 'audio';
  return 'document';
};

const cleanFileName = (file: ShareIntentFile): string | undefined => {
  if (file.fileName) return file.fileName;
  try {
    const last = decodeURIComponent(file.path.split('?')[0].split('/').pop() || '');
    return last || undefined;
  } catch {
    return file.path.split('/').pop() || undefined;
  }
};

const secondsFromMaybeMs = (duration: number | null): number | undefined => {
  if (!duration || duration <= 0) return undefined;
  return duration > 1000 ? duration / 1000 : duration;
};

export const normalizeIncomingShare = (intent: ShareIntent): IncomingSharePayload | null => {
  const files = (intent.files || [])
    .filter((file) => !!file?.path)
    .map((file) => {
      const name = cleanFileName(file);
      return {
        uri: file.path,
        name,
        mimeType: file.mimeType || undefined,
        type: mediaTypeForSharedFile(file.mimeType, name),
        width: file.width || undefined,
        height: file.height || undefined,
        durationSec: secondsFromMaybeMs(file.duration),
        fileSize: file.size || undefined,
      } satisfies PendingMedia;
    });

  const text = intent.text?.trim() || null;
  if (!files.length && !text && !intent.webUrl) return null;
  return {
    files,
    text: text || intent.webUrl || null,
    webUrl: intent.webUrl || null,
  };
};
