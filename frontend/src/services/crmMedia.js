// Shared media helpers for CRM pages (library, starred, statuses…).
// Mirrors mobile/src/services/media.ts so every surface resolves files the
// same way: live media_url first, encrypted history rows via /crm/media.
import crm from '@/services/crm';

export const mediaSrc = (m) => {
  if (!m) return null;
  if (m.local_uri) return m.local_uri;
  if (m.media_url) return m.media_url;
  if (m.media_meta && m.media_meta.mediaKey) {
    return `/api/crm/media/${m.id}?token=${encodeURIComponent(crm.getToken() || '')}`;
  }
  return null;
};

export const videoThumbSrc = (m) => {
  if (!m || m.message_type !== 'video') return null;
  return `/api/crm/video-thumb/${m.id}?token=${encodeURIComponent(crm.getToken() || '')}`;
};

export const authedUrl = (url) => {
  if (!url) return null;
  if (url.startsWith('/api/crm/')) {
    return url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(crm.getToken() || '');
  }
  return url;
};

const MIME_EXT = {
  'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WEBP', 'image/gif': 'GIF',
  'video/mp4': 'MP4', 'video/quicktime': 'MOV', 'video/3gpp': '3GP',
  'audio/mpeg': 'MP3', 'audio/m4a': 'M4A', 'audio/mp4': 'M4A', 'audio/ogg': 'OGG',
  'audio/opus': 'OPUS', 'audio/aac': 'AAC', 'audio/wav': 'WAV',
  'application/pdf': 'PDF',
  'application/msword': 'DOC',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'DOCX',
  'application/vnd.ms-excel': 'XLS',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'XLSX',
  'application/zip': 'ZIP', 'text/plain': 'TXT',
};

const EXT_COLORS = {
  PDF: '#E5484D', DOC: '#2B6CB0', DOCX: '#2B6CB0', XLS: '#1E7E34', XLSX: '#1E7E34',
  TXT: '#54656F', ZIP: '#B45309', MP3: '#7C3AED', M4A: '#7C3AED', OGG: '#7C3AED',
  WAV: '#7C3AED', MP4: '#0369A1', MOV: '#0369A1',
};

export const formatBytes = (bytes) => {
  const n = Number(bytes || 0);
  if (!n) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
};

export const formatAudioSeconds = (sec) => {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

export const docInfo = (m) => {
  let fileName = m?.media_meta?.fileName;
  if (!fileName && m?.media_url) {
    try { fileName = decodeURIComponent(m.media_url.split('/').pop().split('?')[0]); } catch (e) {}
  }
  if (!fileName) fileName = m?.message_type === 'voice' ? 'رسالة صوتية' : 'ملف';
  const extFromName = fileName.includes('.') ? fileName.split('.').pop().toUpperCase() : '';
  const ext = extFromName || MIME_EXT[m?.media_mime_type] || 'FILE';
  const size = m?.media_size ? formatBytes(m.media_size) : '';
  return {
    fileName,
    ext,
    size,
    color: EXT_COLORS[ext] || '#00838F',
    sub: [ext, size].filter(Boolean).join(' · '),
  };
};

export const isAudioMessage = (m) =>
  ['audio', 'voice', 'ptt'].includes(m?.message_type) ||
  (m?.message_type === 'audio' && m?.media_mime_type && !m.media_mime_type.startsWith('audio/'));

export const isPlaceholderText = (m) => {
  const t = String(m?.message || '');
  return /^\[(image|video|audio|voice|document|sticker|location|contact)\]$/i.test(t.trim());
};

// Who handled this item — same attribution rules as the mobile library:
// outgoing + sent_by → the teammate; outgoing without → the WhatsApp phone
// app itself; incoming → the contact (group sender when present).
export const attributionOf = (item) => {
  if (item.direction === 'outgoing') {
    if (item.sent_by?.name) return { icon: 'up', label: item.sent_by.name };
    return { icon: 'wa', label: 'واتساب' };
  }
  const conv = item.conversation;
  const label =
    item.sender_name ||
    (item.sender_phone ? '+' + item.sender_phone : null) ||
    convTitle(conv);
  return { icon: 'down', label };
};

export const convTitle = (conv) => {
  if (!conv) return 'محادثة';
  return (
    conv.contact_name ||
    (conv.contact_username ? '@' + conv.contact_username : null) ||
    (conv.contact_phone ? '+' + conv.contact_phone : 'عميل')
  );
};

export const dayKey = (ts) => {
  if (!ts) return 'nodate';
  try {
    const d = new Date(ts);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  } catch { return 'nodate'; }
};

export const dayTitle = (ts) => {
  if (!ts) return 'بدون تاريخ';
  try {
    const d = new Date(ts);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return 'اليوم';
    const yesterday = new Date(now.getTime() - 86400000);
    if (d.toDateString() === yesterday.toDateString()) return 'أمس';
    return d.toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' });
  } catch { return ''; }
};

export const formatTime = (ts) => {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    let hours = d.getHours();
    const minutes = String(d.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'م' : 'ص';
    hours = hours % 12 || 12;
    return `${hours}:${minutes} ${ampm}`;
  } catch { return ''; }
};

export const formatDayTime = (ts) => {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    return `${dayTitle(ts)} ${formatTime(ts)}`.trim();
  } catch { return ''; }
};

export const firstUrl = (item) => {
  const text = `${item.message || ''} ${item.media_caption || ''}`;
  const m = text.match(/https?:\/\/[^\s<>"')]+/i);
  return m ? m[0] : null;
};

export const urlHost = (url) => {
  try { return url.replace(/^https?:\/\//i, '').split('/')[0]; } catch { return url; }
};

export const isFileItem = (m) => Boolean(m.media_url || m.media_meta?.mediaKey || m.local_uri);

// Download a CRM media item through the authenticated endpoint — browsers
// can't attach headers to a bare <a>, so fetch as blob and save.
export const downloadItem = async (m) => {
  const src = mediaSrc(m);
  if (!src) return false;
  try {
    const resp = await fetch(src);
    const blob = await resp.blob();
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = docInfo(m).fileName || `wavixa_${m.id}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return true;
  } catch { return false; }
};
