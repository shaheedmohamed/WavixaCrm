<template>
  <div class="h-full flex flex-col bg-[var(--wa-bg)] text-[var(--wa-text)]">
    <!-- Header -->
    <header class="shrink-0 bg-[var(--wa-elev)] border-b border-[var(--wa-hairline)] px-4 py-3 flex items-center gap-3">
      <div class="w-10 h-10 rounded-xl bg-[#00a884]/15 text-[#00a884] flex items-center justify-center">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
      </div>
      <div class="flex-1">
        <h1 class="font-bold text-lg">{{ $tl('مكتبة الوسائط') }}</h1>
        <p class="text-xs text-[var(--wa-meta)]">{{ $tl('كل الصور والفيديوهات والمستندات والروابط من كل المحادثات') }}</p>
      </div>
      <button v-if="selected.size" @click="clearSelection" class="px-3 py-1.5 rounded-lg text-sm text-[var(--wa-text-sub)] hover:bg-[var(--wa-hairline)]">{{ $tl('إلغاء التحديد') }}</button>
    </header>

    <!-- Tabs -->
    <div class="shrink-0 flex items-center gap-2 px-4 py-2.5 bg-[var(--wa-surface)] border-b border-[var(--wa-hairline)]">
      <button
        v-for="tb in tabs"
        :key="tb.key"
        @click="switchTab(tb.key)"
        class="px-4 py-1.5 rounded-full text-sm font-bold transition-colors flex items-center gap-1.5"
        :class="kind === tb.key ? 'bg-[#00a884] text-[var(--wa-bg)]' : 'bg-[var(--wa-surface-alt)] text-[var(--wa-text-sub)] hover:text-white'"
      >
        <span v-html="tb.icon" class="[&>svg]:w-4 [&>svg]:h-4"></span>
        {{ tb.label }}
      </button>
    </div>

    <!-- Content -->
    <div ref="scrollEl" class="flex-1 overflow-y-auto p-3" @scroll.passive="onScroll">
      <div v-if="loading && !items.length" class="p-16 flex flex-col items-center gap-3 text-sm text-[var(--wa-meta)]">
        <span class="wx-spinner w-7 h-7"></span>
        {{ $tl('جاري تحميل المكتبة…') }}
      </div>

      <div v-else-if="!items.length" class="p-16 flex flex-col items-center gap-2 text-center">
        <div class="w-16 h-16 rounded-full bg-[var(--wa-elev)] flex items-center justify-center text-[var(--wa-meta)] text-2xl mb-1">🗂️</div>
        <p class="font-bold">{{ $tl('لا يوجد محتوى هنا بعد') }}</p>
        <p class="text-xs text-[var(--wa-meta)]">{{ kind === 'media' ? 'الصور والفيديوهات المتبادلة هتظهر هنا' : kind === 'docs' ? 'المستندات والملفات الصوتية هتظهر هنا' : 'الروابط المتبادلة في المحادثات هتظهر هنا' }}</p>
      </div>

      <!-- Media grid grouped by day -->
      <template v-else-if="kind === 'media'">
        <div v-for="sec in mediaSections" :key="sec.key" class="mb-4">
          <h3 class="text-xs font-bold text-[var(--wa-meta)] mb-2 sticky top-0 bg-[rgb(var(--wa-bg-rgb)/0.95)] py-1 z-10">{{ sec.title }}</h3>
          <div class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-1.5">
            <div
              v-for="m in sec.items"
              :key="m.id"
              class="relative aspect-square rounded-lg overflow-hidden cursor-pointer group bg-[var(--wa-elev)]"
              :class="selected.has(m.id) ? 'ring-2 ring-[#00a884]' : ''"
              @click="onItemClick(m)"
              @contextmenu.prevent="toggleSelect(m)"
            >
              <img v-if="thumbFor(m)" :src="thumbFor(m)" class="w-full h-full object-cover" loading="lazy" alt="" />
              <div v-else class="w-full h-full flex items-center justify-center text-[var(--wa-meta)]">
                <svg class="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
              </div>
              <span v-if="m.message_type === 'video'" class="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/60 text-white text-[10px] flex items-center gap-1">
                🎥 {{ m.media_meta?.seconds ? formatAudioSeconds(m.media_meta.seconds) : 'فيديو' }}
              </span>
              <span v-if="m.revoked_at" class="absolute top-1 right-1 text-[10px]">🚫</span>
              <!-- Sender strip -->
              <div class="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/75 to-transparent px-1.5 pt-4 pb-1 flex items-center gap-1">
                <span class="text-[9px] text-[var(--wa-text)]/90 truncate">{{ senderLabel(m) }}</span>
              </div>
              <!-- selection check -->
              <div v-if="selected.has(m.id)" class="absolute top-1 right-1 w-5 h-5 rounded-full bg-[#00a884] flex items-center justify-center">
                <svg class="w-3 h-3 text-[var(--wa-text)]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7"/></svg>
              </div>
            </div>
          </div>
        </div>
      </template>

      <!-- Docs / links rows grouped by day -->
      <template v-else>
        <div v-for="sec in mediaSections" :key="sec.key" class="mb-4">
          <h3 class="text-xs font-bold text-[var(--wa-meta)] mb-1.5 sticky top-0 bg-[rgb(var(--wa-bg-rgb)/0.95)] py-1 z-10">{{ sec.title }}</h3>
          <div class="space-y-1">
            <div
              v-for="m in sec.items"
              :key="m.id"
              class="flex items-center gap-3 rounded-xl bg-[var(--wa-surface)] hover:bg-[var(--wa-elev)] border border-transparent px-3 py-2.5 cursor-pointer transition-colors"
              :class="selected.has(m.id) ? 'border-[#00a884]/60 bg-[#1f3d33]' : ''"
              @click="onItemClick(m)"
              @contextmenu.prevent="toggleSelect(m)"
            >
              <!-- doc icon or link icon -->
              <template v-if="kind === 'docs'">
                <div class="w-11 h-12 rounded-lg flex flex-col items-center justify-center shrink-0" :style="{ backgroundColor: docInfo(m).color }">
                  <svg class="w-5 h-5 text-[var(--wa-text)]/95" viewBox="0 0 24 24" fill="currentColor"><path d="M6 2a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8l-6-6H6zm7 1.5L18.5 9H13V3.5z"/></svg>
                  <span class="text-[7px] font-black text-[var(--wa-text)] leading-none mt-0.5 px-0.5 truncate w-full text-center">{{ docInfo(m).ext }}</span>
                </div>
              </template>
              <div v-else class="w-10 h-10 rounded-lg bg-sky-500/15 text-sky-400 flex items-center justify-center shrink-0">
                <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"/></svg>
              </div>

              <div class="flex-1 min-w-0">
                <p class="text-sm font-bold truncate">{{ kind === 'docs' ? docInfo(m).fileName : linkTitle(m) }}</p>
                <p class="text-[11px] text-[var(--wa-meta)] truncate mt-0.5">
                  <template v-if="kind === 'docs'">{{ docInfo(m).sub }}<template v-if="m.media_caption"> · {{ m.media_caption }}</template></template>
                  <template v-else>{{ firstUrl(m) }}</template>
                </p>
                <div class="flex items-center gap-2 mt-1 text-[10px] text-[var(--wa-meta)]">
                  <span class="flex items-center gap-0.5">
                    <span v-if="m.direction === 'outgoing'">↑</span><span v-else>↓</span>
                    {{ senderLabel(m) }}
                  </span>
                  <span>·</span>
                  <button class="text-[#00a884] hover:underline" @click.stop="openInChat(m)">{{ convTitle(m.conversation) }}</button>
                  <span>·</span>
                  <span>{{ formatTime(m.timestamp) }}</span>
                </div>
              </div>

              <div class="flex items-center gap-1 shrink-0">
                <button v-if="isFileItem(m)" @click.stop="downloadItem(m)" class="p-2 rounded-full text-[var(--wa-meta)] hover:text-[#00a884] hover:bg-[var(--wa-hairline)]" :title="$tl('تحميل')">
                  <svg class="w-4.5 h-4.5 w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3"/></svg>
                </button>
                <div v-if="selected.has(m.id)" class="w-5 h-5 rounded-full bg-[#00a884] flex items-center justify-center">
                  <svg class="w-3 h-3 text-[var(--wa-text)]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7"/></svg>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>

      <!-- footer -->
      <div class="py-6 text-center">
        <span v-if="loadingMore" class="wx-spinner w-6 h-6 inline-block"></span>
        <p v-else-if="hasMore" class="text-xs text-[var(--wa-meta)]">{{ $tl('اسحب للأسفل لتحميل المزيد') }}</p>
        <p v-else-if="items.length" class="text-xs text-[var(--wa-meta)]">{{ $tl('وصلت لنهاية الوسائط المتاحة') }}</p>
      </div>
    </div>

    <!-- Selection action bar -->
    <div v-if="selected.size" class="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 rounded-2xl bg-[var(--wa-surface-alt)] border border-[var(--wa-hairline)] shadow-2xl px-4 py-2.5">
      <span class="text-sm font-bold">{{ selected.size }} محدد</span>
      <button @click="forwardSelected" class="px-3 py-1.5 rounded-lg bg-[#00a884] text-[var(--wa-bg)] text-sm font-bold">{{ $tl('تمرير') }}</button>
      <button @click="downloadSelected" class="px-3 py-1.5 rounded-lg text-sm text-sky-300 hover:bg-sky-400/10">{{ $tl('تحميل الكل') }}</button>
      <button @click="clearSelection" class="px-3 py-1.5 rounded-lg text-sm text-[var(--wa-text-sub)] hover:text-[var(--wa-text)]">{{ $tl('إلغاء') }}</button>
    </div>

    <!-- Lightbox viewer -->
    <div v-if="viewerItem" class="fixed inset-0 z-50 bg-black/90 flex flex-col" @click.self="viewerItem = null">
      <div class="flex items-center justify-between px-4 py-3 bg-black/60">
        <div class="min-w-0">
          <p class="text-sm font-bold truncate">{{ convTitle(viewerItem.conversation) }}</p>
          <p class="text-[11px] text-[var(--wa-text)]/60">{{ senderLabel(viewerItem) }} · {{ formatDayTime(viewerItem.timestamp) }}</p>
        </div>
        <div class="flex items-center gap-1">
          <button @click="openInChat(viewerItem)" class="px-3 py-1.5 rounded-lg bg-[#00a884]/20 text-[#00a884] text-xs font-bold hover:bg-[#00a884]/30">{{ $tl('فتح في المحادثة') }}</button>
          <button v-if="isFileItem(viewerItem)" @click="downloadItem(viewerItem)" class="p-2 text-[var(--wa-text)]/70 hover:text-[var(--wa-text)]" :title="$tl('تحميل')">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3"/></svg>
          </button>
          <button @click="viewerItem = null" class="p-2 text-[var(--wa-text)]/70 hover:text-[var(--wa-text)]">✕</button>
        </div>
      </div>
      <div class="flex-1 flex items-center justify-center p-4 min-h-0 relative">
        <button v-if="viewerIndex > 0" @click.stop="viewerItem = mediaItems[viewerIndex - 1]" class="absolute right-3 z-10 w-10 h-10 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80">‹</button>
        <img v-if="viewerItem.message_type !== 'video'" :src="mediaSrc(viewerItem)" class="max-w-full max-h-full object-contain rounded-lg" alt="" />
        <video v-else :src="mediaSrc(viewerItem)" controls autoplay class="max-w-full max-h-full rounded-lg"></video>
        <button v-if="viewerIndex < mediaItems.length - 1" @click.stop="viewerItem = mediaItems[viewerIndex + 1]" class="absolute left-3 z-10 w-10 h-10 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80">›</button>
      </div>
      <p v-if="viewerItem.media_caption" class="px-4 pb-4 text-center text-sm text-[var(--wa-text)]/85">{{ viewerItem.media_caption }}</p>
    </div>

    <!-- Forward picker modal -->
    <div v-if="forwardOpen" class="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" @click.self="forwardOpen = false">
      <div class="w-full max-w-md bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-2xl shadow-2xl overflow-hidden">
        <div class="px-4 py-3 border-b border-[var(--wa-hairline)]">
          <h3 class="font-bold">تمرير {{ selected.size }} عنصر إلى…</h3>
          <input v-model="forwardQuery" :placeholder="$tl('ابحث في المحادثات…')" class="mt-2 w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm focus:outline-none focus:border-[#00a884]" />
        </div>
        <div class="max-h-80 overflow-y-auto">
          <button
            v-for="c in forwardTargets"
            :key="c.id"
            @click="doForward(c)"
            class="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-[var(--wa-hairline)] text-right"
          >
            <div class="w-9 h-9 rounded-full bg-gradient-to-br from-emerald-600 to-teal-500 text-white text-xs font-bold flex items-center justify-center shrink-0">{{ (convTitle(c) || '؟')[0] }}</div>
            <span class="flex-1 text-sm truncate">{{ convTitle(c) }}</span>
          </button>
          <p v-if="!forwardTargets.length" class="text-center text-xs text-[var(--wa-meta)] py-6">{{ $tl('لا توجد محادثات مطابقة') }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import crm from '@/services/crm';
import {
  mediaSrc, videoThumbSrc, docInfo, formatAudioSeconds, attributionOf,
  convTitle, dayKey, dayTitle, formatTime, formatDayTime, firstUrl, isFileItem,
  downloadItem as downloadItemHelper,
} from '@/services/crmMedia';

const router = useRouter();
const tabs = [
  { key: 'media', label: 'الوسائط', icon: '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>' },
  { key: 'docs', label: 'المستندات', icon: '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>' },
  { key: 'links', label: 'الروابط', icon: '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"/></svg>' },
];

const kind = ref('media');
const items = ref([]);
const loading = ref(false);
const loadingMore = ref(false);
const hasMore = ref(false);
const selected = ref(new Set());
const viewerItem = ref(null);
const scrollEl = ref(null);
const loaded = { media: false, docs: false, links: false };
let busy = false;

const PAGE_LIMIT = 90;

const load = async (mode = 'initial') => {
  if (busy) return;
  busy = true;
  if (mode === 'more') loadingMore.value = true;
  else loading.value = true;
  try {
    const beforeId = mode === 'more' ? items.value[items.value.length - 1]?.id : undefined;
    const res = await crm.getMediaLibrary({ kind: kind.value, before_id: beforeId, limit: PAGE_LIMIT });
    if (res?.success) {
      hasMore.value = !!res.has_more;
      if (mode === 'more') {
        const seen = new Set(items.value.map((i) => i.id));
        items.value = [...items.value, ...(res.items || []).filter((i) => !seen.has(i.id))];
      } else {
        items.value = res.items || [];
      }
    }
  } catch {} finally {
    busy = false;
    loading.value = false;
    loadingMore.value = false;
  }
};

const switchTab = (k) => {
  if (kind.value === k) return;
  kind.value = k;
  clearSelection();
  items.value = [];
  hasMore.value = false;
  loaded[k] = true;
  load();
};

onMounted(() => {
  loaded.media = true;
  load();
});

const onScroll = () => {
  const el = scrollEl.value;
  if (!el || !hasMore.value || busy) return;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 400) load('more');
};

const mediaSections = computed(() => {
  const out = [];
  let lastDay = '';
  for (const it of items.value) {
    const dk = dayKey(it.timestamp);
    if (dk !== lastDay) {
      out.push({ key: dk + '-' + it.id, title: dayTitle(it.timestamp), items: [] });
      lastDay = dk;
    }
    out[out.length - 1].items.push(it);
  }
  return out;
});

const mediaItems = computed(() => items.value.filter((m) => ['image', 'video', 'sticker'].includes(m.message_type)));
const viewerIndex = computed(() => viewerItem.value ? mediaItems.value.findIndex((m) => m.id === viewerItem.value.id) : -1);

const thumbFor = (m) => {
  if (m.message_type === 'video') return videoThumbSrc(m) || mediaSrc(m);
  return mediaSrc(m);
};

const senderLabel = (m) => attributionOf(m).label;
const linkTitle = (m) => {
  const u = firstUrl(m);
  if (!u) return m.message || 'رابط';
  try { return new URL(u).host; } catch { return u; }
};

const toggleSelect = (m) => {
  const s = new Set(selected.value);
  if (s.has(m.id)) s.delete(m.id); else s.add(m.id);
  selected.value = s;
};
const clearSelection = () => { selected.value = new Set(); };

const onItemClick = (m) => {
  if (selected.value.size) { toggleSelect(m); return; }
  if (kind.value === 'media') {
    viewerItem.value = m;
  } else if (kind.value === 'links') {
    const u = firstUrl(m);
    if (u) window.open(u, '_blank', 'noopener');
  } else {
    openInChat(m);
  }
};

const openInChat = (m) => {
  router.push({ path: '/crm/chat', query: { id: m.conversation_id, focus: m.message_id || m.id } });
};

const downloadItem = downloadItemHelper;

const downloadSelected = async () => {
  const list = items.value.filter((m) => selected.value.has(m.id) && isFileItem(m));
  for (const m of list) {
    await downloadItem(m);
    await new Promise((r) => setTimeout(r, 400));
  }
  clearSelection();
};

// ---- forward ----
const forwardOpen = ref(false);
const forwardQuery = ref('');
const forwardConvs = ref([]);
const forwardSelected = async () => {
  forwardOpen.value = true;
  if (!forwardConvs.value.length) {
    try {
      const res = await crm.getConversations({ limit: 200 });
      forwardConvs.value = res.conversations || [];
    } catch {}
  }
};
const forwardTargets = computed(() => {
  const q = forwardQuery.value.trim().toLowerCase();
  if (!q) return forwardConvs.value.slice(0, 60);
  return forwardConvs.value.filter((c) =>
    (c.contact_name || '').toLowerCase().includes(q) ||
    String(c.contact_phone || '').includes(q)
  ).slice(0, 60);
});
const doForward = async (conv) => {
  const list = items.value.filter((m) => selected.value.has(m.id));
  forwardOpen.value = false;
  if (!list.length) return;
  try {
    const res = await crm.forwardMessage({
      message_ids: list.map((m) => m.id),
      target_conversation_ids: [conv.id],
      client_ref: 'weblib_fwd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
    });
    if (res?.success === false) throw new Error(res.message || 'failed');
    alert(`تم تمرير ${list.length} عنصر إلى ${convTitle(conv)}`);
  } catch (e) {
    alert(e?.response?.data?.message || 'فشل التمرير');
  }
  clearSelection();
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
