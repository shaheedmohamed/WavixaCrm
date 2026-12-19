<template>
  <div class="h-full flex flex-col bg-[var(--wa-bg)] text-[var(--wa-text)]">
    <header class="shrink-0 bg-[var(--wa-elev)] border-b border-[var(--wa-hairline)] px-4 py-3 flex items-center gap-3">
      <div class="w-10 h-10 rounded-xl bg-red-400/15 text-red-300 flex items-center justify-center">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
      </div>
      <div class="flex-1">
        <h1 class="font-bold text-lg">{{ $tl('صالة الانتظار') }}</h1>
        <p class="text-xs text-[var(--wa-meta)]">{{ filtered.length ? filtered.length + ' محادثة مستنية رد' : 'مفيش حد مستني' }}</p>
      </div>
      <button @click="load" class="p-2 rounded-full text-[var(--wa-meta)] hover:text-[#00a884] hover:bg-[var(--wa-hairline)]" :title="$tl('تحديث')">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
      </button>
    </header>

    <!-- Window tabs -->
    <div class="shrink-0 flex items-center gap-2 px-4 pt-3 pb-2 bg-[var(--wa-bg)]">
      <button
        v-for="w in winTabs"
        :key="w.minutes"
        @click="windowMin = w.minutes"
        class="px-4 py-1.5 rounded-full text-xs font-bold transition-colors border"
        :class="windowMin === w.minutes ? 'bg-[#00a884] text-[var(--wa-bg)] border-[#00a884]' : 'bg-[var(--wa-elev)] text-[var(--wa-text-sub)] border-[var(--wa-hairline)] hover:text-white'"
      >{{ w.label }}</button>
    </div>

    <!-- Auto distribute -->
    <div v-if="unassignedCount > 0" class="shrink-0 px-4 pb-2">
      <button
        @click="autoDistribute"
        :disabled="distributing"
        class="w-full flex items-center justify-center gap-2 rounded-xl bg-[#00a884] hover:bg-[#02906f] text-[var(--wa-bg)] font-black text-sm py-2.5 transition-colors disabled:opacity-60"
      >
        <span v-if="distributing" class="wx-spinner w-4 h-4" style="border-top-color:#111b21;border-color:rgba(17,27,33,0.3)"></span>
        {{ distributing ? 'جاري التوزيع…' : `🔀 وزّع ${unassignedCount} محادثة غير مسندة تلقائيًا` }}
      </button>
    </div>

    <div class="flex-1 overflow-y-auto">
      <div v-if="loading" class="p-16 flex flex-col items-center gap-3 text-sm text-[var(--wa-meta)]">
        <span class="wx-spinner w-7 h-7"></span>
        {{ $tl('جاري تحميل صالة الانتظار…') }}
      </div>
      <div v-else-if="!filtered.length" class="p-16 flex flex-col items-center gap-2 text-center">
        <div class="w-16 h-16 rounded-full bg-[var(--wa-elev)] flex items-center justify-center text-2xl mb-1">✅</div>
        <p class="font-bold">{{ rows.length === 0 ? 'مفيش حد مستني' : 'مفيش حاجة في الفترة دي' }}</p>
        <p class="text-xs text-[var(--wa-meta)]">{{ rows.length === 0 ? 'كل العملاء مردود عليهم — شغل مظبوط' : 'جرّب فترة أوسع من التابات فوق' }}</p>
      </div>

      <div v-else class="max-w-2xl mx-auto p-3 space-y-2">
        <div
          v-for="item in filtered"
          :key="item.id"
          class="flex items-center gap-3 rounded-2xl bg-[var(--wa-surface)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] px-3.5 py-3"
        >
          <button class="flex-1 min-w-0 text-right" @click="openInChat(item)">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-sm truncate">
                {{ item.contact_name || (item.contact_phone ? '+' + item.contact_phone : 'محادثة') }}
                <span v-if="item.is_group" class="text-[10px] text-violet-300">{{ $tl('(مجموعة)') }}</span>
              </span>
              <span class="flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-black shrink-0" :style="{ backgroundColor: waitMeta(waitMinutes(item.last_message_at)).bg, color: waitMeta(waitMinutes(item.last_message_at)).color }">
                ⏱ {{ waitMeta(waitMinutes(item.last_message_at)).label }}
              </span>
            </div>
            <p class="text-xs text-[var(--wa-text-sub)] truncate mt-0.5">{{ item.last_message || '' }}</p>
            <p class="text-[10px] text-[var(--wa-meta)] mt-1">
              {{ item.assigned_agent?.name ? 'مع ' + item.assigned_agent.name : 'غير مسندة' }}
              <template v-if="item.unread_count"> · {{ item.unread_count }} غير مقروء</template>
              <template v-if="item.last_message_at"> · {{ formatDayTime(item.last_message_at) }}</template>
            </p>
          </button>
          <div class="flex flex-col gap-1 shrink-0">
            <button @click="pickFor = item" class="px-3 py-1.5 rounded-lg bg-[#00a884] text-[var(--wa-bg)] text-[11px] font-black">
              {{ item.assigned_agent_id ? 'نقل' : 'إسناد' }}
            </button>
            <button @click="doResolve(item)" class="px-3 py-1.5 rounded-lg bg-emerald-600/20 text-emerald-300 text-[11px] font-bold hover:bg-emerald-600/30">
              {{ $tl('إنهاء') }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Assign picker modal -->
    <div v-if="pickFor" class="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" @click.self="pickFor = null">
      <div class="w-full max-w-sm bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-2xl shadow-2xl overflow-hidden">
        <div class="px-4 py-3 border-b border-[var(--wa-hairline)] flex items-center justify-between">
          <h3 class="font-bold">{{ pickFor.assigned_agent_id ? 'نقل المحادثة لـ' : 'إسناد المحادثة لـ' }}</h3>
          <button @click="pickFor = null" class="text-[var(--wa-meta)] hover:text-[var(--wa-text)] p-1">✕</button>
        </div>
        <div class="max-h-80 overflow-y-auto">
          <button
            v-for="a in agents"
            :key="a.id"
            @click="doAssign(a.id)"
            class="w-full flex items-center gap-3 px-4 py-3 hover:bg-[var(--wa-hairline)] text-right"
          >
            <span class="w-9 h-9 rounded-full bg-gradient-to-br from-emerald-600 to-teal-500 text-white text-xs font-bold flex items-center justify-center shrink-0">{{ (a.name || '؟').slice(0, 2) }}</span>
            <span class="flex-1">
              <span class="block text-sm font-bold">{{ a.name }}</span>
              <span class="block text-[11px] text-[var(--wa-meta)]">{{ a.active_chats ?? 0 }}/{{ a.max_active_chats ?? '∞' }} محادثة{{ a.is_full ? ' — ممتلئ' : '' }}</span>
            </span>
            <span v-if="a.is_full" class="text-red-400">⚠️</span>
          </button>
          <p v-if="!agents.length" class="text-center text-xs text-[var(--wa-meta)] py-6">{{ $tl('مفيش موظفين — ضيفهم من صفحة الفريق') }}</p>
        </div>
        <div class="p-3 border-t border-[var(--wa-hairline)] space-y-1.5">
          <button v-if="pickFor.assigned_agent_id" @click="doAssign(null)" class="w-full py-2 rounded-xl bg-amber-500/15 text-amber-300 text-sm font-bold hover:bg-amber-500/25">
            {{ $tl('إرجاع للانتظار (إلغاء الإسناد)') }}
          </button>
          <button @click="pickFor = null" class="w-full py-2 rounded-xl bg-[var(--wa-surface)] text-[var(--wa-text-sub)] text-sm font-bold hover:text-[var(--wa-text)]">{{ $tl('إلغاء') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import crm from '@/services/crm';

const router = useRouter();
const rows = ref([]);
const agents = ref([]);
const loading = ref(true);
const pickFor = ref(null);
const distributing = ref(false);
const windowMin = ref(1440);

const winTabs = [
  { label: '٢٤ ساعة', minutes: 1440 },
  { label: '١٢ ساعة', minutes: 720 },
  { label: '٤ ساعات', minutes: 240 },
  { label: 'ساعة', minutes: 60 },
];

const waitMinutes = (iso) => iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000)) : 0;
const waitMeta = (mins) => {
  const label = mins < 60 ? `${mins} د` : mins < 1440 ? `${Math.floor(mins / 60)} س` : `${Math.floor(mins / 1440)} يوم`;
  if (mins >= 30) return { label, color: '#B91C1C', bg: '#FEE2E2' };
  if (mins >= 10) return { label, color: '#B45309', bg: '#FEF3C7' };
  return { label, color: '#047857', bg: '#D1FAE5' };
};

const formatDayTime = (iso) => {
  if (!iso) return '';
  try {
    const date = new Date(iso);
    let hours = date.getHours();
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'م' : 'ص';
    hours = hours % 12 || 12;
    return `${hours}:${minutes} ${ampm}`;
  } catch { return ''; }
};

const load = async () => {
  loading.value = true;
  try {
    const [w, a] = await Promise.all([
      crm.getConversations({ scope: 'waiting', per_page: 100, include_groups: true }),
      crm.getAgents(),
    ]);
    rows.value = (w.conversations || []).slice().sort((x, y) =>
      (x.last_message_at ? new Date(x.last_message_at).getTime() : 0) -
      (y.last_message_at ? new Date(y.last_message_at).getTime() : 0)
    );
    agents.value = a.agents || [];
  } catch {} finally {
    loading.value = false;
  }
};
onMounted(load);

const filtered = computed(() => rows.value.filter((r) => waitMinutes(r.last_message_at) <= windowMin.value));
const unassignedCount = computed(() => filtered.value.filter((r) => !r.assigned_agent_id).length);

const doResolve = async (conv) => {
  rows.value = rows.value.filter((r) => r.id !== conv.id);
  try {
    await crm.resolveConversation(conv.id);
  } catch {
    alert('الإنهاء فشل — المحادثة رجعت للقايمة');
    if (!rows.value.some((r) => r.id === conv.id)) rows.value = [...rows.value, conv];
  }
};

const doAssign = async (agentId) => {
  if (!pickFor.value) return;
  const conv = pickFor.value;
  pickFor.value = null;
  try {
    await crm.assignConversation(conv.id, agentId);
    await load();
  } catch {
    alert('الإسناد فشل — الموظف ممكن يكون وصل للحد الأقصى');
  }
};

const autoDistribute = async () => {
  const pool = filtered.value.filter((r) => !r.assigned_agent_id);
  if (!pool.length) return;
  if (!confirm(`هيتم توزيع ${pool.length} محادثة غير مسندة على الفريق حسب الحمل. كمّل؟`)) return;
  distributing.value = true;
  try {
    const loadMap = new Map();
    agents.value.forEach((a) => loadMap.set(a.id, a.active_chats ?? 0));
    let assigned = 0;
    for (const conv of pool) {
      const candidate = agents.value
        .filter((a) => a.status !== 'inactive')
        .filter((a) => (loadMap.get(a.id) ?? 0) < (a.max_active_chats ?? 5))
        .sort((a, b) => (loadMap.get(a.id) ?? 0) / (a.max_active_chats ?? 5) - (loadMap.get(b.id) ?? 0) / (b.max_active_chats ?? 5))[0];
      if (!candidate) break;
      try {
        await crm.assignConversation(conv.id, candidate.id);
        loadMap.set(candidate.id, (loadMap.get(candidate.id) ?? 0) + 1);
        assigned++;
      } catch {}
    }
    alert(`اتوزعت ${assigned} من ${pool.length} محادثة${assigned < pool.length ? ' — الباقي الفريق مليان' : ''}`);
    await load();
  } finally {
    distributing.value = false;
  }
};

const openInChat = (item) => {
  router.push({ path: '/crm/chat', query: { id: item.id } });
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
