<template>
  <div class="h-full flex flex-col bg-[var(--wa-bg)] text-[var(--wa-text)]">
    <header class="shrink-0 bg-[var(--wa-elev)] border-b border-[var(--wa-hairline)] px-4 py-3 flex items-center gap-3">
      <div class="w-10 h-10 rounded-xl bg-amber-400/15 text-amber-300 flex items-center justify-center">
        <svg class="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/></svg>
      </div>
      <div class="flex-1">
        <h1 class="font-bold text-lg">{{ $tl('الرسائل المميزة بنجمة') }}</h1>
        <p class="text-xs text-[var(--wa-meta)]">{{ $tl('كل الرسائل اللي مميزها بنجمة من كل المحادثات في مكان واحد') }}</p>
      </div>
      <button v-if="selected.size" @click="clearSelection" class="px-3 py-1.5 rounded-lg text-sm text-[var(--wa-text-sub)] hover:bg-[var(--wa-hairline)]">{{ $tl('إلغاء التحديد') }}</button>
    </header>

    <div class="flex-1 overflow-y-auto">
      <div v-if="loading" class="p-16 flex flex-col items-center gap-3 text-sm text-[var(--wa-meta)]">
        <span class="wx-spinner w-7 h-7"></span>
        {{ $tl('جاري التحميل…') }}
      </div>

      <div v-else-if="!items.length" class="p-16 flex flex-col items-center gap-2 text-center">
        <div class="w-16 h-16 rounded-full bg-[var(--wa-elev)] flex items-center justify-center text-2xl mb-1">⭐</div>
        <p class="font-bold">{{ $tl('لا توجد رسائل مميزة بنجمة') }}</p>
        <p class="text-xs text-[var(--wa-meta)] max-w-sm">{{ $tl('اضغط على أي رسالة في المحادثة واختر «تمييز بنجمة» وهتظهر هنا — زي واتساب بالظبط.') }}</p>
      </div>

      <div v-else class="divide-y divide-[rgb(var(--wa-elev-rgb)/0.7)]">
        <div
          v-for="m in items"
          :key="m.id"
          class="flex items-center gap-3 px-4 py-3 hover:bg-[var(--wa-surface)] cursor-pointer transition-colors"
          :class="selected.has(m.id) ? 'bg-[#1f3d33]' : ''"
          @click="onRowClick(m)"
          @contextmenu.prevent="toggleSelect(m)"
        >
          <div v-if="selected.size" class="shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center"
            :class="selected.has(m.id) ? 'bg-[#00a884] border-[#00a884]' : 'border-[var(--wa-text-sub)]'">
            <svg v-if="selected.has(m.id)" class="w-3 h-3 text-[var(--wa-text)]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7"/></svg>
          </div>

          <div class="flex-1 min-w-0">
            <!-- chat + time row -->
            <div class="flex items-center justify-between gap-2 mb-0.5">
              <button class="text-sm font-bold text-[#00a884] truncate hover:underline" @click.stop="openInChat(m)">
                {{ convTitle(m.conversation) }}
              </button>
              <span class="text-[10px] text-[var(--wa-meta)] shrink-0">{{ formatDayTime(m.starred_at || m.timestamp) }}</span>
            </div>
            <!-- sender + starred-by -->
            <p class="text-[11px] text-[var(--wa-meta)] mb-0.5">
              {{ m.direction === 'outgoing' ? 'أنت' : (m.sender_name || convTitle(m.conversation)) }}
              <template v-if="m.starred_by?.name"> · نجّمها {{ m.starred_by.name }}</template>
            </p>
            <!-- preview -->
            <p class="text-sm text-[var(--wa-text)] truncate">
              {{ previewText(m) }}
            </p>
          </div>

          <!-- thumbnail -->
          <div v-if="thumbKind(m)" class="w-12 h-12 rounded-lg overflow-hidden shrink-0 relative bg-[var(--wa-elev)]">
            <img v-if="thumbSrc(m)" :src="thumbSrc(m)" class="w-full h-full object-cover" loading="lazy" alt="" />
            <div v-else class="w-full h-full flex flex-col items-center justify-center" :style="docInfo(m).ext !== 'FILE' && thumbKind(m) === 'doc' ? { backgroundColor: docInfo(m).color } : {}">
              <span class="text-lg">{{ thumbKind(m) === 'audio' ? '🎤' : thumbKind(m) === 'doc' ? '📄' : thumbKind(m) === 'location' ? '📍' : '🖼️' }}</span>
              <span v-if="thumbKind(m) === 'doc'" class="text-[7px] font-black text-[var(--wa-text)]/90">{{ docInfo(m).ext }}</span>
            </div>
            <span v-if="m.message_type === 'video'" class="absolute bottom-0.5 left-0.5 px-1 rounded bg-black/65 text-white text-[9px]">
              🎥 {{ m.media_meta?.seconds ? formatAudioSeconds(m.media_meta.seconds) : '' }}
            </span>
          </div>

          <!-- unstar -->
          <button
            @click.stop="unstar(m)"
            class="p-2 rounded-full text-[var(--wa-meta)] hover:text-amber-300 hover:bg-[var(--wa-hairline)] shrink-0"
            :title="$tl('إزالة النجمة')"
          >
            <svg class="w-4.5 h-4.5 w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/></svg>
          </button>
        </div>
      </div>
    </div>

    <!-- bulk action bar -->
    <div v-if="selected.size" class="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 rounded-2xl bg-[var(--wa-surface-alt)] border border-[var(--wa-hairline)] shadow-2xl px-4 py-2.5">
      <span class="text-sm font-bold">{{ selected.size }} محدد</span>
      <button @click="unstarSelected" :disabled="busy" class="px-3 py-1.5 rounded-lg bg-amber-500 text-[var(--wa-bg)] text-sm font-bold disabled:opacity-50">{{ $tl('إزالة النجمة عن الكل') }}</button>
      <button @click="clearSelection" class="px-3 py-1.5 rounded-lg text-sm text-[var(--wa-text-sub)] hover:text-[var(--wa-text)]">{{ $tl('إلغاء') }}</button>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import crm from '@/services/crm';
import {
  mediaSrc, videoThumbSrc, docInfo, formatAudioSeconds, convTitle,
  isPlaceholderText,
} from '@/services/crmMedia';

const router = useRouter();
const items = ref([]);
const loading = ref(true);
const selected = ref(new Set());
const busy = ref(false);

const load = async () => {
  loading.value = true;
  try {
    const res = await crm.getGlobalStarredMessages();
    if (res?.success) items.value = res.messages || [];
  } catch {} finally {
    loading.value = false;
  }
};
onMounted(load);

const typeLabels = {
  image: '📷 صورة', video: '🎥 فيديو', audio: '🎤 رسالة صوتية', voice: '🎤 رسالة صوتية',
  ptt: '🎤 رسالة صوتية', document: '📄 مستند', sticker: 'ملصق', location: '📍 موقع',
  contact: '👤 جهة اتصال', poll: '📊 استطلاع', event: '📅 فعالية',
};
const previewText = (m) => {
  const cap = (m.media_caption || '').trim();
  const body = (m.message || '').trim();
  if (typeLabels[m.message_type]) return cap || typeLabels[m.message_type];
  if (body && !isPlaceholderText(m)) return body;
  return typeLabels[m.message_type] || 'رسالة';
};

const thumbKind = (m) => {
  if (['image', 'video', 'sticker'].includes(m.message_type)) return 'media';
  if (m.message_type === 'document') return 'doc';
  if (['audio', 'voice', 'ptt'].includes(m.message_type)) return 'audio';
  if (m.message_type === 'location') return 'location';
  return null;
};
const thumbSrc = (m) => {
  if (!['image', 'video', 'sticker'].includes(m.message_type)) return null;
  if (m.message_type === 'video') return videoThumbSrc(m) || mediaSrc(m);
  return mediaSrc(m);
};

const formatDayTime = (iso) => {
  if (!iso) return '';
  try {
    const date = new Date(iso);
    const now = new Date();
    let hours = date.getHours();
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'م' : 'ص';
    hours = hours % 12 || 12;
    const hm = `${hours}:${minutes} ${ampm}`;
    if (date.toDateString() === now.toDateString()) return hm;
    const yesterday = new Date(now.getTime() - 86400000);
    if (date.toDateString() === yesterday.toDateString()) return `أمس ${hm}`;
    return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()} ${hm}`;
  } catch { return ''; }
};

const toggleSelect = (m) => {
  const s = new Set(selected.value);
  if (s.has(m.id)) s.delete(m.id); else s.add(m.id);
  selected.value = s;
};
const clearSelection = () => { selected.value = new Set(); };

const onRowClick = (m) => {
  if (selected.value.size) { toggleSelect(m); return; }
  openInChat(m);
};

const openInChat = (m) => {
  router.push({ path: '/crm/chat', query: { id: m.conversation_id, focus: m.message_id || m.id } });
};

const unstar = async (m) => {
  try {
    await crm.toggleStar(m.id);
    items.value = items.value.filter((x) => x.id !== m.id);
    selected.value.delete(m.id);
    selected.value = new Set(selected.value);
  } catch {}
};

const unstarSelected = async () => {
  busy.value = true;
  const ids = [...selected.value];
  for (const id of ids) {
    try { await crm.toggleStar(id); } catch {}
  }
  items.value = items.value.filter((x) => !ids.includes(x.id));
  clearSelection();
  busy.value = false;
};
</script>

<style scoped>
.wx-spinner {
  display: inline-block;
  border: 2.5px solid rgba(0, 168, 132, 0.25);
  border-top-color: #00a884;
  border-radius: 50%;
  animation: wx-rotate 0.8s linear infinite;
}
@keyframes wx-rotate { to { transform: rotate(360deg); } }
</style>
