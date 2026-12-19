<template>
  <div class="h-full flex flex-col bg-[var(--wa-bg)] text-[var(--wa-text)]">
    <header class="shrink-0 bg-[var(--wa-elev)] border-b border-[var(--wa-hairline)] px-4 py-3 flex items-center gap-3">
      <div class="w-10 h-10 rounded-xl bg-teal-400/15 text-teal-300 flex items-center justify-center">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/></svg>
      </div>
      <div class="flex-1">
        <h1 class="font-bold text-lg">{{ $tl('مراقبة الفريق') }}</h1>
        <p class="text-xs text-[var(--wa-meta)]">{{ totals ? totals.conversations_open + ' محادثة مفتوحة دلوقتي' : 'أداء الفريق المباشر' }}</p>
      </div>
      <button @click="load" class="p-2 rounded-full text-[var(--wa-meta)] hover:text-[#00a884] hover:bg-[var(--wa-hairline)]" :title="$tl('تحديث')">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
      </button>
    </header>

    <!-- Period pills -->
    <div class="shrink-0 flex items-center gap-2 px-4 py-2.5 bg-[var(--wa-surface)] border-b border-[var(--wa-hairline)]">
      <button
        v-for="p in periods"
        :key="p.key"
        @click="period = p.key"
        class="px-4 py-1.5 rounded-full text-xs font-bold transition-colors"
        :class="period === p.key ? 'bg-[#00a884] text-[var(--wa-bg)]' : 'bg-[var(--wa-surface-alt)] text-[var(--wa-text-sub)] hover:text-white'"
      >{{ p.label }}</button>
    </div>

    <!-- Totals strip -->
    <div v-if="totals" class="shrink-0 flex items-center gap-2 px-4 py-2 bg-[var(--wa-bg)] overflow-x-auto no-scrollbar">
      <div class="flex flex-col items-center px-3 py-1.5 rounded-xl bg-[var(--wa-elev)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] min-w-[74px]">
        <span class="text-base font-black text-[#00a884]">{{ totals.messages_sent }}</span>
        <span class="text-[10px] text-[var(--wa-meta)]">{{ $tl('رسايل') }}</span>
      </div>
      <div class="flex flex-col items-center px-3 py-1.5 rounded-xl bg-[var(--wa-elev)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] min-w-[74px]">
        <span class="text-base font-black text-blue-400">{{ totals.conversations_open }}</span>
        <span class="text-[10px] text-[var(--wa-meta)]">{{ $tl('مفتوحة') }}</span>
      </div>
      <div class="flex flex-col items-center px-3 py-1.5 rounded-xl bg-[var(--wa-elev)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] min-w-[74px]">
        <span class="text-base font-black" :class="totals.awaiting_reply > 0 ? 'text-red-400' : 'text-[var(--wa-text)]'">{{ totals.awaiting_reply }}</span>
        <span class="text-[10px] text-[var(--wa-meta)]">{{ $tl('مستنية') }}</span>
      </div>
      <div class="flex flex-col items-center px-3 py-1.5 rounded-xl bg-[var(--wa-elev)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] min-w-[74px]">
        <span class="text-base font-black text-emerald-300">{{ totals.resolved }}</span>
        <span class="text-[10px] text-[var(--wa-meta)]">{{ $tl('محلولة') }}</span>
      </div>
      <div class="flex flex-col items-center px-3 py-1.5 rounded-xl bg-[var(--wa-elev)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] min-w-[74px]">
        <span class="text-base font-black text-sky-300">{{ formatSeconds(totals.avg_response_seconds) }}</span>
        <span class="text-[10px] text-[var(--wa-meta)]">{{ $tl('متوسط رد') }}</span>
      </div>
    </div>

    <div class="flex-1 overflow-y-auto">
      <div v-if="loading" class="p-16 flex flex-col items-center gap-3 text-sm text-[var(--wa-meta)]">
        <span class="wx-spinner w-7 h-7"></span>
        {{ $tl('جاري تحميل أداء الفريق…') }}
      </div>
      <div v-else-if="!members.length" class="p-16 flex flex-col items-center gap-2 text-center">
        <div class="w-16 h-16 rounded-full bg-[var(--wa-elev)] flex items-center justify-center text-2xl mb-1">👥</div>
        <p class="font-bold">{{ $tl('مفيش أعضاء في الفريق') }}</p>
        <p class="text-xs text-[var(--wa-meta)]">{{ $tl('ضيف موظفين من لوحة المدير') }}</p>
      </div>

      <div v-else class="max-w-2xl mx-auto p-3 space-y-2.5">
        <div v-for="m in members" :key="m.id" class="rounded-2xl bg-[var(--wa-surface)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] p-3.5">
          <!-- Member head -->
          <button class="w-full flex items-center gap-3 text-right" @click="toggleExpand(m.id)">
            <span class="relative shrink-0">
              <span class="w-11 h-11 rounded-full bg-gradient-to-br from-emerald-600 to-teal-500 text-white text-sm font-bold flex items-center justify-center">{{ (m.name || '؟').slice(0, 2) }}</span>
              <span v-if="isOnline(m)" class="absolute -bottom-0.5 -left-0.5 w-3.5 h-3.5 rounded-full bg-[#25D366] border-2 border-[var(--wa-surface)]"></span>
            </span>
            <span class="flex-1 min-w-0">
              <span class="block font-bold truncate">{{ m.name }}</span>
              <span class="block text-[11px] text-[var(--wa-meta)]">{{ m.last_activity_at ? 'آخر نشاط ' + formatDayTime(m.last_activity_at) : 'مفيش نشاط' }}</span>
            </span>
            <span class="px-2.5 py-1 rounded-full text-[11px] font-bold shrink-0" :class="m.awaiting_reply > 0 ? 'bg-red-500/15 text-red-300' : 'bg-[var(--wa-surface-alt)] text-[var(--wa-text-sub)]'">
              {{ m.awaiting_reply > 0 ? m.awaiting_reply + ' مستني' : m.conversations_open + ' مفتوحة' }}
            </span>
            <svg class="w-4 h-4 text-[var(--wa-meta)] shrink-0 transition-transform" :class="expandedId === m.id ? 'rotate-180' : ''" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
          </button>

          <!-- Stats -->
          <div class="flex items-center gap-1.5 mt-3 flex-wrap">
            <span class="px-2.5 py-1 rounded-lg bg-[var(--wa-surface-alt)] text-[11px]"><b class="text-[#00a884]">{{ m.messages_sent }}</b> {{ $tl('رسايل') }}</span>
            <span class="px-2.5 py-1 rounded-lg bg-[var(--wa-surface-alt)] text-[11px]"><b class="text-blue-400">{{ m.conversations_open }}</b> {{ $tl('مفتوحة') }}</span>
            <span class="px-2.5 py-1 rounded-lg bg-[var(--wa-surface-alt)] text-[11px]">{{ $tl('متوسط رد') }} <b class="text-sky-300">{{ formatSeconds(m.avg_response_seconds) }}</b></span>
            <span class="px-2.5 py-1 rounded-lg bg-[var(--wa-surface-alt)] text-[11px]">{{ $tl('تحويلات') }} <b>{{ m.transfers_in }}/{{ m.transfers_out }}</b></span>
          </div>

          <!-- Expanded: held conversations + release -->
          <div v-if="expandedId === m.id" class="mt-3 pt-3 border-t border-[rgb(var(--wa-hairline-rgb)/0.6)] space-y-2">
            <button @click="doRelease(m)" class="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-black transition-colors">
              {{ $tl('فك المحادثات (ترجعها للانتظار)') }}
            </button>
            <p v-if="!(convos[m.id] || []).length" class="text-center text-xs text-[var(--wa-meta)] py-2">{{ $tl('مفيش محادثات مفتوحة عنده') }}</p>
            <div v-for="c in (convos[m.id] || [])" :key="c.id" class="flex items-center gap-2 rounded-xl bg-[var(--wa-bg)] border border-[rgb(var(--wa-hairline-rgb)/0.5)] px-3 py-2">
              <button class="flex-1 min-w-0 text-right" @click="openInChat(c)">
                <p class="text-sm font-bold truncate">{{ c.contact_name || (c.contact_phone ? '+' + c.contact_phone : 'محادثة') }}</p>
                <p class="text-[11px] text-[var(--wa-meta)] truncate">{{ c.last_message || '' }}</p>
              </button>
              <button @click="transferConv = c" class="px-3 py-1.5 rounded-lg bg-[#00a884]/15 text-[#00a884] text-[11px] font-bold hover:bg-[#00a884]/25 shrink-0">
                {{ $tl('⇄ نقل') }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Transfer picker modal -->
    <div v-if="transferConv" class="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" @click.self="transferConv = null">
      <div class="w-full max-w-sm bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-2xl shadow-2xl overflow-hidden">
        <div class="px-4 py-3 border-b border-[var(--wa-hairline)] flex items-center justify-between">
          <h3 class="font-bold">{{ $tl('نقل المحادثة لـ') }}</h3>
          <button @click="transferConv = null" class="text-[var(--wa-meta)] hover:text-[var(--wa-text)] p-1">✕</button>
        </div>
        <div class="max-h-80 overflow-y-auto">
          <button
            v-for="a in agents"
            :key="a.id"
            :disabled="busy"
            @click="doTransfer(a.id)"
            class="w-full flex items-center gap-3 px-4 py-3 hover:bg-[var(--wa-hairline)] text-right disabled:opacity-50"
          >
            <span class="w-9 h-9 rounded-full bg-gradient-to-br from-emerald-600 to-teal-500 text-white text-xs font-bold flex items-center justify-center shrink-0">{{ (a.name || '؟').slice(0, 2) }}</span>
            <span class="flex-1">
              <span class="block text-sm font-bold">{{ a.name }}</span>
              <span class="block text-[11px] text-[var(--wa-meta)]">{{ a.active_chats ?? 0 }}/{{ a.max_active_chats ?? '∞' }} محادثة{{ a.is_full ? ' — ممتلئ' : '' }}</span>
            </span>
            <span v-if="a.is_full" class="text-red-400">⚠️</span>
          </button>
        </div>
        <div class="p-3 border-t border-[var(--wa-hairline)]">
          <button @click="transferConv = null" class="w-full py-2 rounded-xl bg-[var(--wa-surface)] text-[var(--wa-text-sub)] text-sm font-bold hover:text-[var(--wa-text)]">{{ $tl('إلغاء') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import crm from '@/services/crm';

const router = useRouter();
const period = ref('today');
const members = ref([]);
const totals = ref(null);
const agents = ref([]);
const loading = ref(true);
const expandedId = ref(null);
const convos = ref({});
const transferConv = ref(null);
const busy = ref(false);

const periods = [
  { key: 'today', label: 'اليوم' },
  { key: '7d', label: '7 أيام' },
  { key: '30d', label: '30 يوم' },
  { key: 'all', label: 'الكل' },
];

const formatSeconds = (sec) => {
  if (sec == null) return '—';
  const s = Math.round(sec);
  if (s < 60) return s + ' ث';
  if (s < 3600) return Math.floor(s / 60) + ' د';
  return Math.floor(s / 3600) + ' س ' + Math.floor((s % 3600) / 60) + ' د';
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
    return `${date.getDate()}/${date.getMonth() + 1} ${hm}`;
  } catch { return ''; }
};

const isOnline = (m) => m.last_activity_at && Date.now() - new Date(m.last_activity_at).getTime() < 5 * 60 * 1000;

const load = async () => {
  loading.value = true;
  try {
    const [perf, agentRows] = await Promise.all([crm.getAgentPerformance(period.value), crm.getAgents()]);
    members.value = perf.members || [];
    totals.value = perf.totals || null;
    agents.value = agentRows.agents || [];
  } catch {} finally {
    loading.value = false;
  }
};
onMounted(load);
watch(period, load);

const toggleExpand = async (id) => {
  if (expandedId.value === id) {
    expandedId.value = null;
    return;
  }
  expandedId.value = id;
  if (!convos.value[id]) {
    try {
      const res = await crm.getAgentConversations(id);
      convos.value = { ...convos.value, [id]: res.conversations || [] };
    } catch {}
  }
};

const doRelease = async (member) => {
  if (!confirm(`هتشيل ${member.conversations_open} محادثة من ${member.name} وترجعها للانتظار. متأكد؟`)) return;
  try {
    await crm.releaseAgentConversations(member.id);
    await load();
  } catch {
    alert('معرفناش نفك المحادثات — جرّب تاني');
  }
};

const doTransfer = async (agentId) => {
  if (!transferConv.value) return;
  busy.value = true;
  try {
    await crm.transferConversation(transferConv.value.id, agentId);
    transferConv.value = null;
    convos.value = {};
    await load();
  } catch {
    alert('التحويل فشل — الموظف ممكن يكون وصل للحد الأقصى');
  } finally {
    busy.value = false;
  }
};

const openInChat = (c) => {
  router.push({ path: '/crm/chat', query: { id: c.id } });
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
