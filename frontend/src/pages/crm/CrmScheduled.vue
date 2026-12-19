<template>
  <div class="h-full flex flex-col bg-[var(--wa-bg)] text-[var(--wa-text)]">
    <header class="shrink-0 bg-[var(--wa-elev)] border-b border-[var(--wa-hairline)] px-4 py-3 flex items-center gap-3">
      <div class="w-10 h-10 rounded-xl bg-amber-400/15 text-amber-300 flex items-center justify-center">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
      </div>
      <div class="flex-1">
        <h1 class="font-bold text-lg">{{ $tl('الرسائل المجدولة') }}</h1>
        <p class="text-xs text-[var(--wa-meta)]">{{ items.length ? items.length + ' رسالة منتظرة' : 'كل الرسايل المجدولة في كل المحادثات' }}</p>
      </div>
      <button @click="load" class="p-2 rounded-full text-[var(--wa-meta)] hover:text-[#00a884] hover:bg-[var(--wa-hairline)]" :title="$tl('تحديث')">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
      </button>
    </header>

    <div class="flex-1 overflow-y-auto">
      <div v-if="loading" class="p-16 flex flex-col items-center gap-3 text-sm text-[var(--wa-meta)]">
        <span class="wx-spinner w-7 h-7"></span>
        {{ $tl('جاري التحميل…') }}
      </div>

      <div v-else-if="!items.length" class="p-16 flex flex-col items-center gap-2 text-center">
        <div class="w-16 h-16 rounded-full bg-[var(--wa-elev)] flex items-center justify-center text-2xl mb-1">⏰</div>
        <p class="font-bold">{{ $tl('لا توجد رسائل مجدولة') }}</p>
        <p class="text-xs text-[var(--wa-meta)] max-w-sm">{{ $tl('من داخل أي محادثة اضغط زر الجدولة ⏰ في صندوق الكتابة وحدد وقت الإرسال — الرسايل هتظهر هنا.') }}</p>
      </div>

      <div v-else class="divide-y divide-[rgb(var(--wa-elev-rgb)/0.7)]">
        <div
          v-for="item in items"
          :key="item.id"
          class="flex items-start gap-3 px-4 py-3.5 hover:bg-[var(--wa-surface)] transition-colors cursor-pointer"
          @click="openInChat(item)"
        >
          <div class="w-11 h-11 rounded-full bg-gradient-to-br from-emerald-600 to-teal-500 text-white font-bold flex items-center justify-center shrink-0 overflow-hidden">
            <img v-if="item.conversation?.contact_avatar" :src="avatarUrl(item.conversation)" class="w-full h-full object-cover" alt="" />
            <span v-else>{{ (chatTitle(item.conversation) || '؟')[0] }}</span>
          </div>

          <div class="flex-1 min-w-0">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-sm truncate">
                {{ chatTitle(item.conversation) }}
                <span v-if="item.conversation?.is_group" class="text-[10px] text-violet-300">{{ $tl('(مجموعة)') }}</span>
              </span>
              <span class="flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#00a884]/10 text-[#00a884] text-[11px] font-bold shrink-0">
                <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                {{ formatDayTime(item.send_at) }}
              </span>
            </div>
            <p class="text-sm text-[var(--wa-text)] mt-1 whitespace-pre-wrap line-clamp-2">{{ item.body }}</p>
            <div class="flex items-center justify-between mt-1.5">
              <span class="text-[11px] text-[var(--wa-meta)]">
                <template v-if="item.by">جدولها {{ item.by }}</template>
                <template v-if="item.media_type"> · 📎 {{ item.media_type }}</template>
              </span>
              <div class="flex items-center gap-1" @click.stop>
                <button
                  v-if="busyId !== item.id"
                  @click="rescheduling = item"
                  class="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold text-[#00a884] hover:bg-[#00a884]/10"
                >
                  {{ $tl('إعادة جدولة') }}
                </button>
                <button
                  v-if="busyId !== item.id"
                  @click="cancelItem(item)"
                  class="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold text-red-400 hover:bg-red-400/10"
                >
                  {{ $tl('إلغاء') }}
                </button>
                <span v-if="busyId === item.id" class="wx-spinner w-4 h-4"></span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Reschedule modal -->
    <div v-if="rescheduling" class="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" @click.self="rescheduling = null">
      <div class="w-full max-w-sm bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-2xl shadow-2xl overflow-hidden">
        <div class="px-4 py-3.5 border-b border-[var(--wa-hairline)] flex items-center justify-between">
          <div>
            <h3 class="font-bold">{{ $tl('إعادة جدولة الرسالة') }}</h3>
            <p class="text-[11px] text-[var(--wa-meta)] mt-0.5 truncate max-w-[260px]">{{ rescheduling.body }}</p>
          </div>
          <button @click="rescheduling = null" class="text-[var(--wa-meta)] hover:text-[var(--wa-text)] p-1">✕</button>
        </div>
        <div class="p-3 space-y-1.5">
          <button
            v-for="p in presets"
            :key="p.label"
            @click="applyReschedule(p.at())"
            class="w-full flex items-center gap-3 rounded-xl bg-[var(--wa-surface)] hover:bg-[var(--wa-surface-alt)] border border-[var(--wa-hairline)] px-3.5 py-3 text-right transition-colors"
          >
            <span class="w-9 h-9 rounded-full bg-[#00a884]/15 text-[#00a884] flex items-center justify-center text-base">⏰</span>
            <span class="text-sm font-bold">{{ p.label }}</span>
          </button>
          <!-- custom datetime -->
          <div class="rounded-xl bg-[var(--wa-surface)] border border-[var(--wa-hairline)] px-3.5 py-3">
            <label class="text-xs font-bold text-[var(--wa-meta)] block mb-2">{{ $tl('وقت مخصص') }}</label>
            <div class="flex items-center gap-2" dir="ltr">
              <input type="datetime-local" v-model="customAt" :min="minDatetime" class="flex-1 rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-2.5 py-1.5 text-sm text-[var(--wa-text)] focus:outline-none focus:border-[#00a884] [color-scheme:dark]" />
              <button @click="applyCustom" :disabled="!customAt" class="px-3 py-1.5 rounded-lg bg-[#00a884] text-[var(--wa-bg)] text-xs font-bold disabled:opacity-40">{{ $tl('تأكيد') }}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import crm from '@/services/crm';
import { convTitle as convTitleHelper, authedUrl } from '@/services/crmMedia';

const router = useRouter();
const items = ref([]);
const loading = ref(true);
const rescheduling = ref(null);
const busyId = ref(null);
const customAt = ref('');

const chatTitle = (conv) => convTitleHelper(conv);
const avatarUrl = (conv) => authedUrl(conv?.contact_avatar);

const load = async () => {
  loading.value = true;
  try {
    const res = await crm.listAllScheduledMessages();
    if (res?.success) items.value = res.scheduled || [];
  } catch {} finally {
    loading.value = false;
  }
};
onMounted(load);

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
    if (date.toDateString() === now.toDateString()) return `اليوم ${hm}`;
    const tomorrow = new Date(now.getTime() + 86400000);
    if (date.toDateString() === tomorrow.toDateString()) return `غداً ${hm}`;
    return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()} ${hm}`;
  } catch { return ''; }
};

const presets = [
  { label: 'بعد ساعة', at: () => new Date(Date.now() + 3600_000) },
  { label: 'غداً 9 صباحاً', at: () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d; } },
  { label: 'غداً 6 مساءً', at: () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(18, 0, 0, 0); return d; } },
  { label: 'بعد 3 أيام 9 صباحاً', at: () => { const d = new Date(); d.setDate(d.getDate() + 3); d.setHours(9, 0, 0, 0); return d; } },
];

const minDatetime = computed(() => {
  const d = new Date(Date.now() + 5 * 60000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
});

const applyReschedule = async (date) => {
  const item = rescheduling.value;
  if (!item) return;
  rescheduling.value = null;
  busyId.value = item.id;
  const iso = date.toISOString();
  try {
    const res = await crm.rescheduleScheduledMessage(item.id, iso);
    if (res?.success) {
      items.value = items.value
        .map((s) => (s.id === item.id ? { ...s, send_at: res.scheduled?.send_at || iso } : s))
        .sort((a, b) => String(a.send_at).localeCompare(String(b.send_at)));
    } else {
      alert(res?.message || 'تعذر إعادة الجدولة');
    }
  } catch (err) {
    alert(err?.response?.data?.message || 'تعذر إعادة الجدولة');
  } finally {
    busyId.value = null;
    customAt.value = '';
  }
};

const applyCustom = () => {
  if (!customAt.value) return;
  const d = new Date(customAt.value);
  if (d.getTime() <= Date.now()) { alert('اختار وقت في المستقبل'); return; }
  applyReschedule(d);
};

const cancelItem = async (item) => {
  if (!confirm('متأكد إنك عايز تلغي الرسالة المجدولة دي؟')) return;
  items.value = items.value.filter((s) => s.id !== item.id);
  try {
    await crm.cancelScheduledMessage(item.id);
  } catch {}
};

const openInChat = (item) => {
  if (!item.conversation?.id) return;
  router.push({ path: '/crm/chat', query: { id: item.conversation.id } });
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
