<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[135] bg-black/95 flex flex-col" @click.self="$emit('close')">
      <div class="absolute top-0 inset-x-0 z-20 px-3 pt-3 flex gap-1" dir="ltr">
        <div v-for="(it, i) in items" :key="it.id" class="flex-1 h-[3px] rounded-full bg-white/25 overflow-hidden">
          <div class="h-full bg-white" :style="{ width: i < idx ? '100%' : i === idx ? '100%' : '0%', opacity: i === idx ? 0.95 : 1 }"></div>
        </div>
      </div>
      <div class="absolute top-0 inset-x-0 z-20 pt-8 pb-10 bg-gradient-to-b from-black/75 to-transparent">
        <div class="flex items-center gap-3 px-4">
          <div class="w-10 h-10 rounded-full overflow-hidden bg-[var(--wa-hairline)] flex items-center justify-center font-bold text-[var(--wa-text-sub)] shrink-0">
            <img v-if="posterAvatar" :src="posterAvatar" class="w-full h-full object-cover" />
            <span v-else>{{ (posterName || '?')[0] }}</span>
          </div>
          <div class="flex-1 min-w-0">
            <div class="font-bold text-[15px] text-[var(--wa-text)] truncate">{{ posterName }}</div>
            <div class="text-xs text-[var(--wa-text-sub)]">{{ relTime(current?.posted_at) }}</div>
          </div>
          <span v-if="current?.deleted_at" class="text-[11px] px-2.5 py-1 rounded-full bg-red-500/20 text-red-300 font-bold shrink-0">{{ $tl('محذوفة — محفوظة عندنا') }}</span>
          <button v-if="current?.is_mine" class="w-9 h-9 rounded-full hover:bg-white/10 text-[var(--wa-text)] flex items-center justify-center shrink-0" :title="$tl('من شاف الحالة')" @click.stop="loadViewers">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
          </button>
          <button class="w-9 h-9 rounded-full hover:bg-white/10 text-[var(--wa-text)] flex items-center justify-center shrink-0" :title="$tl('إعادة توجيه')" @click.stop="forwardOpen = true">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>
          </button>
          <button v-if="current?.is_mine" class="w-9 h-9 rounded-full hover:bg-red-500/20 text-red-300 flex items-center justify-center shrink-0" :title="$tl('حذف الحالة')" @click.stop="deleteCurrent">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
          </button>
          <button @click="$emit('close')" class="w-9 h-9 rounded-full hover:bg-white/10 text-[var(--wa-text)] flex items-center justify-center shrink-0">✕</button>
        </div>
      </div>

      <div class="flex-1 flex items-center justify-center relative overflow-hidden" @click="next">
        <button v-if="items.length > 1" class="absolute inset-y-0 right-0 w-1/3 z-[5]" @click.stop="prev" aria-label="prev"></button>
        <button v-if="items.length > 1" class="absolute inset-y-0 left-0 w-1/3 z-[5]" @click.stop="next" aria-label="next"></button>
        <template v-if="current">
          <img v-if="current.type === 'image' && itemSrc(current)" :src="itemSrc(current)" class="max-h-[78vh] max-w-[92vw] object-contain rounded-lg" />
          <video v-else-if="current.type === 'video' && itemSrc(current)" :src="itemSrc(current)" class="max-h-[78vh] max-w-[92vw] rounded-lg" controls autoplay @ended="next"></video>
          <div v-else-if="['audio','voice'].includes(current.type) && itemSrc(current)" class="bg-[var(--wa-elev)] rounded-2xl p-6 flex flex-col items-center gap-4">
            <div class="w-16 h-16 rounded-full bg-[#00a884] flex items-center justify-center text-3xl">🎤</div>
            <audio :src="itemSrc(current)" controls autoplay @ended="next"></audio>
          </div>
          <div v-else-if="current.type === 'text' || current.body" class="max-w-lg px-8 py-10 rounded-3xl bg-gradient-to-br from-[#0b5e4b] via-[#075e54] to-[#128c7e] text-center">
            <p class="text-2xl leading-relaxed font-medium whitespace-pre-wrap text-[var(--wa-text)]">{{ current.body }}</p>
          </div>
          <div v-else class="text-center text-[var(--wa-meta)] text-sm">{{ $tl('جارٍ تحميل الحالة…') }}</div>
          <p v-if="current.body && current.type !== 'text' && !['audio','voice'].includes(current.type)" class="absolute bottom-24 inset-x-0 text-center text-white text-sm bg-black/40 backdrop-blur-sm py-2 px-4 mx-auto max-w-xl rounded-xl">{{ current.body }}</p>
        </template>
      </div>

      <div class="absolute bottom-0 inset-x-0 z-20 bg-gradient-to-t from-black/80 to-transparent px-4 pb-4 pt-12">
        <div class="max-w-2xl mx-auto">
          <div v-if="current?.my_reaction" class="text-xs text-[var(--wa-text-sub)] mb-2 text-center">تفاعلك: {{ current.my_reaction }}</div>
          <div class="flex items-center gap-2">
            <div class="flex rounded-full bg-white/10 border border-white/10 px-2 py-1.5 gap-1 shrink-0">
              <button v-for="e in reactions" :key="e" class="text-xl hover:scale-125 transition-transform" @click="react(e)">{{ e }}</button>
            </div>
            <input
              v-model="replyText"
              class="flex-1 rounded-full bg-white/10 border border-white/10 px-4 py-2.5 text-sm text-[var(--wa-text)] placeholder-white/50 focus:outline-none focus:border-[#00a884]"
              :placeholder="$tl('رد على الحالة…')"
              @keydown.enter.prevent="sendReply"
            />
            <button class="w-10 h-10 rounded-full bg-[#00a884] text-white flex items-center justify-center disabled:opacity-40" :disabled="!replyText.trim() || sendingReply" @click="sendReply">
              <svg class="w-5 h-5 -scale-x-100" fill="currentColor" viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
            </button>
          </div>
        </div>
      </div>

      <div v-if="viewersOpen" class="absolute inset-0 z-30 bg-black/70 flex items-end md:items-center justify-center" @click.self="viewersOpen = false">
        <div class="w-full md:max-w-sm bg-[var(--wa-elev)] rounded-t-2xl md:rounded-2xl border border-[var(--wa-hairline)] p-4 max-h-[60vh] overflow-y-auto">
          <h3 class="font-bold text-[var(--wa-text)] mb-3">{{ $tl('شاهد الحالة') }}</h3>
          <div v-if="loadingViewers" class="py-8 text-center text-sm text-[var(--wa-meta)]">{{ $tl('جاري التحميل…') }}</div>
          <div v-else-if="!viewers.length" class="py-8 text-center text-sm text-[var(--wa-meta)]">{{ $tl('لا توجد مشاهدات بعد') }}</div>
          <div v-for="v in viewers" :key="v.viewer_phone || v.viewer_jid" class="py-2 flex items-center justify-between border-b border-[var(--wa-hairline)] last:border-b-0">
            <span class="text-sm text-[var(--wa-text)]">{{ v.viewer_name || v.viewer_phone || v.viewer_jid }}</span>
            <span class="text-xs text-[var(--wa-meta)]">{{ relTime(v.viewed_at) }}</span>
          </div>
        </div>
      </div>

      <div v-if="forwardOpen" class="absolute inset-0 z-30 bg-black/70 flex items-end md:items-center justify-center" @click.self="forwardOpen = false">
        <div class="w-full md:max-w-md bg-[var(--wa-elev)] rounded-t-2xl md:rounded-2xl border border-[var(--wa-hairline)] p-4 max-h-[70vh] flex flex-col">
          <h3 class="font-bold text-[var(--wa-text)] mb-3">{{ $tl('إعادة توجيه الحالة إلى محادثة') }}</h3>
          <input v-model="forwardSearch" class="rounded-xl bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm text-[var(--wa-text)] focus:outline-none focus:border-[#00a884] mb-3" :placeholder="$tl('ابحث عن محادثة…')" />
          <div class="flex-1 overflow-y-auto space-y-1">
            <button v-for="c in filteredForwardConvs" :key="c.id" class="w-full text-right px-3 py-2.5 rounded-xl hover:bg-[var(--wa-hairline)] text-sm text-[var(--wa-text)]" @click="forwardTo(c)">
              {{ c.contact_name || c.contact_username || c.contact_phone || c.contact_jid }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import crm from '@/services/crm';

const props = defineProps({
  group: { type: Object, default: null },
  statusId: { type: [Number, String], default: null },
  initialIndex: { type: Number, default: 0 },
});
const emit = defineEmits(['close', 'deleted']);
const items = ref([]);
const idx = ref(props.initialIndex || 0);
const replyText = ref('');
const sendingReply = ref(false);
const viewersOpen = ref(false);
const loadingViewers = ref(false);
const viewers = ref([]);
const forwardOpen = ref(false);
const forwardSearch = ref('');
const forwardConvs = ref([]);
const reactions = ['❤️', '👍', '😂', '😮', '😢', '🙏'];
const current = computed(() => items.value[idx.value] || null);
const posterName = computed(() => props.group?.poster_name || current.value?.poster_name || 'حالة');
const posterAvatar = computed(() => props.group?.poster_avatar || current.value?.poster_avatar || null);
const itemSrc = (it) => {
  if (!it) return null;
  if (it.media_url) return it.media_url;
  if (it.has_lazy_media) return `/api/crm/status-media/${it.id}?token=${encodeURIComponent(crm.getToken() || '')}`;
  return null;
};
const relTime = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleString('ar-EG', { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' });
};
const markViewed = async () => {
  const it = current.value;
  if (!it || it.is_mine || it.viewed_at) return;
  try {
    await crm.viewStatus(it.id);
    it.viewed_at = new Date().toISOString();
  } catch {}
};
watch(current, () => { replyText.value = ''; void markViewed(); });
const load = async () => {
  if (props.group?.items?.length) {
    items.value = props.group.items;
  } else if (props.statusId) {
    const res = await crm.getStatusItems({ status_id: props.statusId });
    items.value = res?.items || [];
  }
  idx.value = Math.min(Math.max(props.initialIndex || 0, 0), Math.max(items.value.length - 1, 0));
  void markViewed();
};
onMounted(load);
const next = () => { if (idx.value < items.value.length - 1) idx.value++; };
const prev = () => { if (idx.value > 0) idx.value--; };
const react = async (emoji) => {
  if (!current.value) return;
  try {
    const res = await crm.reactStatus(current.value.id, current.value.my_reaction === emoji ? '' : emoji);
    if (res?.success) current.value.my_reaction = current.value.my_reaction === emoji ? null : emoji;
  } catch {}
};
const sendReply = async () => {
  const text = replyText.value.trim();
  if (!text || !current.value || sendingReply.value) return;
  sendingReply.value = true;
  try {
    await crm.replyStatus(current.value.id, text);
    replyText.value = '';
  } catch (e) {
    alert(e?.response?.data?.message || 'تعذر إرسال الرد');
  } finally { sendingReply.value = false; }
};
const loadViewers = async () => {
  if (!current.value) return;
  viewersOpen.value = true;
  loadingViewers.value = true;
  try {
    const res = await crm.getStatusViewers(current.value.id);
    viewers.value = res?.viewers || [];
  } catch { viewers.value = []; } finally { loadingViewers.value = false; }
};
const deleteCurrent = async () => {
  if (!current.value || !confirm('حذف الحالة دي للجميع؟')) return;
  try {
    await crm.deleteStatus(current.value.id);
    emit('deleted', current.value);
    const id = current.value.id;
    items.value = items.value.filter((x) => x.id !== id);
    if (!items.value.length) emit('close');
    else idx.value = Math.min(idx.value, items.value.length - 1);
  } catch (e) { alert(e?.response?.data?.message || 'تعذر حذف الحالة'); }
};
const loadForwardConvs = async () => {
  if (forwardConvs.value.length) return;
  try {
    const res = await crm.getConversations({ limit: 200 });
    forwardConvs.value = res?.conversations || [];
  } catch {}
};
watch(forwardOpen, (v) => { if (v) void loadForwardConvs(); });
const filteredForwardConvs = computed(() => {
  const q = forwardSearch.value.trim().toLowerCase();
  if (!q) return forwardConvs.value.slice(0, 80);
  return forwardConvs.value.filter((c) => [c.contact_name, c.contact_username, c.contact_phone, c.contact_jid].some((v) => String(v || '').toLowerCase().includes(q))).slice(0, 80);
});
const forwardTo = async (c) => {
  if (!current.value) return;
  try {
    await crm.forwardStatus(current.value.id, c.id);
    forwardOpen.value = false;
  } catch (e) { alert(e?.response?.data?.message || 'تعذر تحويل الحالة'); }
};
</script>
