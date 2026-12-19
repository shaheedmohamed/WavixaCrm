<template>
  <div class="h-full flex flex-col bg-[var(--wa-bg)] text-[var(--wa-text)]">
    <header class="shrink-0 bg-[var(--wa-elev)] border-b border-[var(--wa-hairline)] px-4 py-3 flex items-center gap-3">
      <div class="w-10 h-10 rounded-xl bg-violet-300/15 text-violet-300 flex items-center justify-center">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
      </div>
      <div class="flex-1">
        <h1 class="font-bold text-lg">{{ $tl('سجل التدقيق') }}</h1>
        <p class="text-xs text-[var(--wa-meta)]">{{ $tl('كل الحركات اللي اتعملت على حسابك — إرسال، حذف، تحويل، إنهاء…') }}</p>
      </div>
    </header>

    <!-- Search + filters -->
    <div class="shrink-0 px-4 py-2.5 bg-[var(--wa-surface)] border-b border-[var(--wa-hairline)] space-y-2">
      <div class="flex items-center gap-2">
        <input
          v-model="q"
          @keydown.enter="reload"
          :placeholder="$tl('دوّر باسم اللي عمل الحركة')"
          class="flex-1 rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm focus:outline-none focus:border-[#00a884]"
        />
        <button @click="reload" class="px-4 py-2 rounded-lg bg-[#00a884] text-[var(--wa-bg)] text-sm font-bold">{{ $tl('بحث') }}</button>
      </div>
      <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
        <button @click="action = null; reload()" class="px-3 py-1 rounded-full text-xs font-bold whitespace-nowrap transition-colors" :class="!action ? 'bg-[#00a884] text-[var(--wa-bg)]' : 'bg-[var(--wa-surface-alt)] text-[var(--wa-text-sub)] hover:text-white'">{{ $tl('الكل') }}</button>
        <button
          v-for="a in actions.slice(0, 12)"
          :key="a"
          @click="action = a; reload()"
          class="px-3 py-1 rounded-full text-xs font-bold whitespace-nowrap transition-colors"
          :class="action === a ? 'bg-[#00a884] text-[var(--wa-bg)]' : 'bg-[var(--wa-surface-alt)] text-[var(--wa-text-sub)] hover:text-white'"
        >{{ actionLabel(a) }}</button>
      </div>
    </div>

    <div class="flex-1 overflow-y-auto" @scroll.passive="onScroll" ref="scrollEl">
      <div v-if="loading" class="p-16 flex flex-col items-center gap-3 text-sm text-[var(--wa-meta)]">
        <span class="wx-spinner w-7 h-7"></span>
        {{ $tl('جاري تحميل السجل…') }}
      </div>
      <div v-else-if="!logs.length" class="p-16 flex flex-col items-center gap-2 text-center">
        <div class="w-16 h-16 rounded-full bg-[var(--wa-elev)] flex items-center justify-center text-2xl mb-1">📋</div>
        <p class="font-bold">{{ $tl('السجل فاضي') }}</p>
        <p class="text-xs text-[var(--wa-meta)]">{{ $tl('مفيش حركات مسجلة بالفلاتر دي') }}</p>
      </div>
      <div v-else class="max-w-2xl mx-auto p-3 space-y-2">
        <div v-for="l in logs" :key="l.id" class="rounded-xl bg-[var(--wa-surface)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] px-3.5 py-3">
          <div class="flex items-center justify-between gap-2">
            <span class="font-bold text-sm">{{ l.actor_name || 'مستخدم ' + (l.actor_id ?? '') }}</span>
            <span class="text-[10px] text-[var(--wa-meta)]">{{ formatDayTime(l.created_at) }}</span>
          </div>
          <p class="text-xs font-bold text-[#00a884] mt-1">
            {{ actionLabel(l.action) }}
            <span v-if="l.conversation_id" class="text-[var(--wa-meta)] font-normal"> · محادثة #{{ l.conversation_id }}</span>
          </p>
          <p v-if="l.meta" class="text-[11px] text-[var(--wa-meta)] mt-1 line-clamp-2" dir="auto">
            {{ metaPreview(l.meta) }}
          </p>
        </div>
        <div class="py-4 text-center">
          <span v-if="loadingMore" class="wx-spinner w-5 h-5 inline-block"></span>
          <p v-else-if="page >= lastPage && logs.length" class="text-[11px] text-[var(--wa-meta)]">{{ $tl('نهاية السجل') }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import crm from '@/services/crm';

const logs = ref([]);
const actions = ref([]);
const action = ref(null);
const q = ref('');
const page = ref(1);
const lastPage = ref(1);
const loading = ref(true);
const loadingMore = ref(false);
const scrollEl = ref(null);

const LABELS = {
  'message.send': 'إرسال رسالة',
  'message.forward': 'تمرير رسالة',
  'message.delete': 'حذف رسالة',
  'message.edit': 'تعديل رسالة',
  'conversation.resolve': 'إنهاء محادثة',
  'conversation.reopen': 'إعادة فتح',
  'conversation.claim': 'استلام محادثة',
  'conversation.transfer': 'تحويل محادثة',
  'conversation.assign': 'إسناد محادثة',
};
const actionLabel = (a) => LABELS[a] || a;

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
    return `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()} ${hm}`;
  } catch { return ''; }
};

const metaPreview = (meta) => {
  try {
    return Object.entries(meta).slice(0, 3).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('  ');
  } catch { return ''; }
};

const load = async (mode = 'initial', p = 1) => {
  if (mode === 'more') loadingMore.value = true;
  else loading.value = true;
  try {
    const res = await crm.getAuditLogs({ page: p, action: action.value || undefined, q: q.value || undefined });
    logs.value = mode === 'more' ? [...logs.value, ...(res.logs || [])] : (res.logs || []);
    actions.value = res.actions || [];
    page.value = res.pagination?.current_page ?? 1;
    lastPage.value = res.pagination?.last_page ?? 1;
  } catch {} finally {
    loading.value = false;
    loadingMore.value = false;
  }
};

const reload = () => load('initial', 1);
onMounted(reload);

const onScroll = () => {
  const el = scrollEl.value;
  if (!el || loadingMore.value || page.value >= lastPage.value) return;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 300) load('more', page.value + 1);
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
.no-scrollbar::-webkit-scrollbar { display: none; }
.no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
</style>
