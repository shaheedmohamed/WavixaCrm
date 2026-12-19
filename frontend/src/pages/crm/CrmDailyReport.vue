<template>
  <div class="h-full flex flex-col bg-[var(--wa-bg)] text-[var(--wa-text)]">
    <header class="shrink-0 bg-[var(--wa-elev)] border-b border-[var(--wa-hairline)] px-4 py-3 flex items-center gap-3">
      <div class="w-10 h-10 rounded-xl bg-violet-400/15 text-violet-300 flex items-center justify-center">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/></svg>
      </div>
      <div class="flex-1">
        <h1 class="font-bold text-lg">{{ $tl('تقرير اليوم') }}</h1>
        <p class="text-xs text-[var(--wa-meta)]">{{ $tl('ملخص أداء الفريق اليومي') }}</p>
      </div>
      <button v-if="report" @click="shareReport" class="p-2 rounded-full text-[var(--wa-meta)] hover:text-[#00a884] hover:bg-[var(--wa-hairline)]" :title="$tl('مشاركة التقرير')">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z"/></svg>
      </button>
    </header>

    <!-- Day navigation -->
    <div class="shrink-0 flex items-center justify-between px-4 py-2.5 bg-[var(--wa-surface)] border-b border-[var(--wa-hairline)]">
      <button @click="dayOffset++" class="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--wa-surface-alt)] hover:bg-[var(--wa-hairline)] text-xs font-bold text-[#00a884] transition-colors">
        {{ $tl('‹ اللي قبله') }}
      </button>
      <span class="text-sm font-bold">{{ dayLabel }}<template v-if="report?.date"> · {{ report.date }}</template></span>
      <button @click="dayOffset = Math.max(0, dayOffset - 1)" :disabled="dayOffset === 0" class="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--wa-surface-alt)] hover:bg-[var(--wa-hairline)] text-xs font-bold text-[#00a884] transition-colors disabled:opacity-35">
        {{ $tl('اللي بعده ›') }}
      </button>
    </div>

    <div class="flex-1 overflow-y-auto p-4">
      <div v-if="loading || !report" class="p-16 flex flex-col items-center gap-3 text-sm text-[var(--wa-meta)]">
        <span class="wx-spinner w-7 h-7"></span>
        {{ $tl('جاري حساب التقرير…') }}
      </div>

      <div v-else class="max-w-2xl mx-auto space-y-4">
        <!-- Daily volume -->
        <div class="rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] p-4">
          <h3 class="font-bold mb-3">{{ $tl('الحجم اليومي') }}</h3>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div class="rounded-xl bg-[var(--wa-surface)] p-3 text-center">
              <p class="text-2xl font-black text-blue-400">{{ report.received }}</p>
              <p class="text-xs text-[var(--wa-meta)] mt-0.5">{{ $tl('واردة 📩') }}</p>
            </div>
            <div class="rounded-xl bg-[var(--wa-surface)] p-3 text-center">
              <p class="text-2xl font-black text-[#00a884]">{{ report.sent }}</p>
              <p class="text-xs text-[var(--wa-meta)] mt-0.5">{{ $tl('صادرة 📤') }}</p>
            </div>
            <div class="rounded-xl bg-[var(--wa-surface)] p-3 text-center">
              <p class="text-2xl font-black text-emerald-300">{{ report.resolved }}</p>
              <p class="text-xs text-[var(--wa-meta)] mt-0.5">{{ $tl('محلولة ✅') }}</p>
            </div>
            <div class="rounded-xl bg-[var(--wa-surface)] p-3 text-center">
              <p class="text-2xl font-black text-amber-400">{{ report.open }}</p>
              <p class="text-xs text-[var(--wa-meta)] mt-0.5">{{ $tl('مفتوحة ⏳') }}</p>
            </div>
          </div>
          <div class="grid grid-cols-2 gap-2 mt-2">
            <div class="rounded-xl bg-[var(--wa-surface)] p-3 text-center">
              <p class="text-xl font-black text-orange-300">{{ peakLabel }}</p>
              <p class="text-xs text-[var(--wa-meta)] mt-0.5">{{ $tl('🔥 ذروة الضغط') }}</p>
            </div>
            <div class="rounded-xl bg-[var(--wa-surface)] p-3 text-center">
              <p class="text-xl font-black text-sky-300">{{ formatSeconds(report.avg_handle_seconds) }}</p>
              <p class="text-xs text-[var(--wa-meta)] mt-0.5">{{ $tl('⏱ متوسط مدة الحل') }}</p>
            </div>
          </div>
        </div>

        <!-- Team ranking -->
        <div class="rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] p-4">
          <h3 class="font-bold mb-2">{{ $tl('🏆 ترتيب الفريق (بالرسايل المبعوتة)') }}</h3>
          <p v-if="!report.ranking?.length" class="text-center text-sm text-[var(--wa-meta)] py-4">{{ $tl('مفيش نشاط النهارده') }}</p>
          <div v-else class="divide-y divide-[rgb(var(--wa-hairline-rgb)/0.6)]">
            <div v-for="(r, i) in report.ranking" :key="r.id" class="flex items-center gap-3 py-2.5">
              <span
                class="w-7 h-7 rounded-full flex items-center justify-center text-xs font-black shrink-0"
                :class="i === 0 ? 'bg-amber-400 text-amber-900' : i === 1 ? 'bg-[var(--wa-hairline)] text-slate-800' : i === 2 ? 'bg-amber-700 text-amber-100' : 'bg-[var(--wa-surface)] text-[var(--wa-meta)]'"
              >{{ i + 1 }}</span>
              <span class="flex-1 font-bold text-sm truncate">{{ r.name }}</span>
              <span class="text-xs text-[var(--wa-meta)] shrink-0">{{ r.messages_sent }} رسالة · {{ r.resolved }} محلولة</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import crm from '@/services/crm';

const dayOffset = ref(0);
const report = ref(null);
const loading = ref(true);

const dateStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const load = async () => {
  loading.value = true;
  try {
    const d = new Date();
    d.setDate(d.getDate() - dayOffset.value);
    const res = await crm.getDailyReport(dayOffset.value === 0 ? null : dateStr(d));
    report.value = res?.report || null;
  } catch {
    report.value = null;
  } finally {
    loading.value = false;
  }
};
onMounted(load);
watch(dayOffset, load);

const dayLabel = computed(() => dayOffset.value === 0 ? 'اليوم' : dayOffset.value === 1 ? 'أمس' : (report.value?.date || ''));

const peakLabel = computed(() => {
  const h = report.value?.peak_hour;
  if (h == null) return '—';
  return `${h > 12 ? h - 12 : h} ${h >= 12 ? 'م' : 'ص'}`;
});

const formatSeconds = (sec) => {
  if (sec == null) return '—';
  const s = Math.round(sec);
  if (s < 60) return s + ' ثانية';
  if (s < 3600) return Math.floor(s / 60) + ' دقيقة';
  return Math.floor(s / 3600) + ' س ' + Math.floor((s % 3600) / 60) + ' د';
};

const shareReport = async () => {
  if (!report.value) return;
  const r = report.value;
  const lines = [
    `📊 تقرير CareBot — ${r.date}`,
    '',
    `📩 واردة: ${r.received}  |  📤 صادرة: ${r.sent}`,
    `✅ محلولة: ${r.resolved}  |  ⏳ مفتوحة: ${r.open}`,
    r.peak_hour != null ? `🔥 ذروة الضغط: ${peakLabel.value}` : '',
    r.avg_handle_seconds != null ? `⏱ متوسط مدة الحل: ${formatSeconds(r.avg_handle_seconds)}` : '',
    '',
    '🏆 ترتيب الفريق:',
    ...(r.ranking || []).slice(0, 5).map((x, i) => `${i + 1}. ${x.name} — ${x.messages_sent} رسالة، ${x.resolved} محلولة`),
  ].filter((l) => l !== '');
  const text = lines.join('\n');
  if (navigator.share) {
    try { await navigator.share({ text }); return; } catch {}
  }
  try {
    await navigator.clipboard.writeText(text);
    alert('تم نسخ التقرير — الصقه في أي محادثة');
  } catch {}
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
