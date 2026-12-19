<template>
  <div class="h-full flex flex-col bg-[var(--wa-bg)] text-[var(--wa-text)]">
    <header class="shrink-0 bg-[var(--wa-elev)] border-b border-[var(--wa-hairline)] px-4 py-3 flex items-center gap-3">
      <div class="w-10 h-10 rounded-xl bg-amber-300/15 text-amber-300 flex items-center justify-center">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/></svg>
      </div>
      <div class="flex-1">
        <h1 class="font-bold text-lg">{{ $tl('إشعارات المدير') }}</h1>
        <p class="text-xs text-[var(--wa-meta)]">{{ unread > 0 ? unread + ' تنبيه جديد' : 'المنبه الاستباقي للفريق' }}</p>
      </div>
    </header>

    <!-- Tabs -->
    <div class="shrink-0 flex items-center gap-2 px-4 py-2.5 bg-[var(--wa-surface)] border-b border-[var(--wa-hairline)]">
      <button @click="tab = 'inbox'" class="px-4 py-1.5 rounded-full text-sm font-bold transition-colors" :class="tab === 'inbox' ? 'bg-[#00a884] text-[var(--wa-bg)]' : 'bg-[var(--wa-surface-alt)] text-[var(--wa-text-sub)] hover:text-white'">
        التنبيهات{{ unread ? ` (${unread})` : '' }}
      </button>
      <button @click="tab = 'settings'" class="px-4 py-1.5 rounded-full text-sm font-bold transition-colors" :class="tab === 'settings' ? 'bg-[#00a884] text-[var(--wa-bg)]' : 'bg-[var(--wa-surface-alt)] text-[var(--wa-text-sub)] hover:text-white'">
        {{ $tl('الإعدادات') }}
      </button>
    </div>

    <div class="flex-1 overflow-y-auto">
      <div v-if="loading" class="p-16 flex flex-col items-center gap-3 text-sm text-[var(--wa-meta)]">
        <span class="wx-spinner w-7 h-7"></span>
        {{ $tl('جاري تحميل التنبيهات…') }}
      </div>

      <!-- Inbox -->
      <template v-else-if="tab === 'inbox'">
        <div v-if="!alerts.length" class="p-16 flex flex-col items-center gap-2 text-center">
          <div class="w-16 h-16 rounded-full bg-[var(--wa-elev)] flex items-center justify-center text-2xl mb-1">✅</div>
          <p class="font-bold">{{ $tl('كل حاجة تحت السيطرة') }}</p>
          <p class="text-xs text-[var(--wa-meta)]">{{ $tl('مفيش تنبيهات — الفريق شغال والعملاء مردود عليهم') }}</p>
        </div>
        <div v-else class="max-w-2xl mx-auto p-3 space-y-2">
          <button
            v-for="a in alerts"
            :key="a.id"
            @click="openAlert(a)"
            class="w-full text-right flex items-start gap-3 rounded-2xl bg-[var(--wa-surface)] border px-3.5 py-3 transition-colors hover:bg-[var(--wa-elev)]"
            :class="!a.read_at ? 'border-[#00a884]/60' : 'border-transparent'"
          >
            <span class="w-10 h-10 rounded-xl flex items-center justify-center text-lg shrink-0" :style="{ backgroundColor: typeMeta(a.type).color + '22' }">
              {{ typeMeta(a.type).icon }}
            </span>
            <span class="flex-1 min-w-0">
              <span class="flex items-center justify-between gap-2">
                <span class="font-bold text-sm truncate">{{ a.title }}</span>
                <span class="text-[10px] text-[var(--wa-meta)] shrink-0">{{ formatDayTime(a.created_at) }}</span>
              </span>
              <span class="block text-xs text-[var(--wa-text-sub)] mt-0.5 leading-5">{{ a.body }}</span>
              <span class="block text-[10px] text-[var(--wa-meta)] mt-1">{{ typeMeta(a.type).label }}<template v-if="a.conversation_id"> {{ $tl('· اضغط للفتح') }}</template></span>
            </span>
            <span v-if="!a.read_at" class="w-2.5 h-2.5 rounded-full bg-[#00a884] shrink-0 mt-1.5"></span>
          </button>
        </div>
      </template>

      <!-- Settings -->
      <template v-else-if="prefs">
        <div class="max-w-2xl mx-auto p-4 space-y-3">
          <div class="rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] p-4 flex items-center justify-between gap-3">
            <div>
              <h3 class="font-bold text-sm">{{ $tl('تشغيل التنبيهات') }}</h3>
              <p class="text-xs text-[var(--wa-meta)] mt-0.5">{{ $tl('قفلها يوقف كل القواعد تحت') }}</p>
            </div>
            <ToggleSwitch :on="prefs.enabled" @change="savePref({ enabled: $event })" />
          </div>

          <div class="rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] p-4">
            <div class="flex items-center justify-between gap-3">
              <div>
                <h3 class="font-bold text-sm">{{ $tl('محادثة مستنية رد') }}</h3>
                <p class="text-xs text-[var(--wa-meta)] mt-0.5">{{ $tl('تنبيه لو عميل استنى أكتر من المدة من غير رد') }}</p>
              </div>
              <ToggleSwitch :on="prefs.alert_wait" @change="savePref({ alert_wait: $event })" />
            </div>
            <div v-if="prefs.alert_wait" class="flex flex-wrap gap-1.5 mt-3">
              <button
                v-for="m in WAIT_OPTIONS"
                :key="m"
                @click="savePref({ wait_minutes: m })"
                class="px-3 py-1 rounded-full text-xs font-bold transition-colors"
                :class="prefs.wait_minutes === m ? 'bg-[#00a884] text-[var(--wa-bg)]' : 'bg-[var(--wa-surface-alt)] text-[var(--wa-text-sub)] hover:text-white'"
              >{{ m }} دقيقة</button>
            </div>
          </div>

          <div class="rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] p-4 flex items-center justify-between gap-3">
            <div>
              <h3 class="font-bold text-sm">{{ $tl('جهاز قطع') }}</h3>
              <p class="text-xs text-[var(--wa-meta)] mt-0.5">{{ $tl('تنبيه لما جهاز واتساب يفقد الاتصال') }}</p>
            </div>
            <ToggleSwitch :on="prefs.alert_device_down" @change="savePref({ alert_device_down: $event })" />
          </div>

          <div class="rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] p-4 flex items-center justify-between gap-3">
            <div>
              <h3 class="font-bold text-sm">{{ $tl('موظف وصل للحد الأقصى') }}</h3>
              <p class="text-xs text-[var(--wa-meta)] mt-0.5">{{ $tl('تنبيه لما موظف يملى عدد محادثاته') }}</p>
            </div>
            <ToggleSwitch :on="prefs.alert_agent_cap" @change="savePref({ alert_agent_cap: $event })" />
          </div>

          <div class="rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] p-4">
            <h3 class="font-bold text-sm">{{ $tl('كلمات مفتاحية') }}</h3>
            <p class="text-xs text-[var(--wa-meta)] mt-0.5 mb-2">{{ $tl('تنبيه لما رسالة واردة تحتوي كلمة خطيرة (شكوى، مش راضي…)') }}</p>
            <div class="flex flex-wrap gap-1.5 mb-2">
              <button
                v-for="k in (prefs.keywords || [])"
                :key="k"
                @click="removeKeyword(k)"
                class="flex items-center gap-1 px-2.5 py-1 rounded-full bg-red-500/15 text-red-300 text-xs font-bold hover:bg-red-500/25"
              >
                {{ k }} ✕
              </button>
            </div>
            <div class="flex items-center gap-2">
              <input v-model="keywordInput" @keydown.enter="addKeyword" :placeholder="$tl('اكتب كلمة واضغط إضافة')" class="flex-1 rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm focus:outline-none focus:border-[#00a884]" />
              <button @click="addKeyword" class="px-4 py-2 rounded-lg bg-[#00a884] text-[var(--wa-bg)] text-xs font-bold">{{ $tl('إضافة') }}</button>
            </div>
          </div>

          <div class="rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] p-4">
            <h3 class="font-bold text-sm">{{ $tl('تقرير نهاية اليوم') }}</h3>
            <p class="text-xs text-[var(--wa-meta)] mt-0.5 mb-2">{{ $tl('ملخص يومي يوصلك تنبيه — اكتب الوقت HH:MM أو اتركه فاضي لإيقافه') }}</p>
            <div class="flex items-center gap-2" dir="ltr">
              <input v-model="reportTime" placeholder="21:00" class="flex-1 rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm focus:outline-none focus:border-[#00a884] text-center font-mono" />
              <button @click="saveReportTime" class="px-4 py-2 rounded-lg bg-[#00a884] text-[var(--wa-bg)] text-xs font-bold">{{ $tl('حفظ') }}</button>
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, h } from 'vue';
import { useRouter } from 'vue-router';
import crm from '@/services/crm';

// Tiny inline toggle component (WhatsApp-style switch)
const ToggleSwitch = (props, { emit }) =>
  h('button', {
    class: 'w-11 h-6 rounded-full relative transition-colors shrink-0 ' + (props.on ? 'bg-[#00a884]' : 'bg-[var(--wa-hairline)]'),
    onClick: () => emit('change', !props.on),
  }, [
    h('span', {
      class: 'absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ' + (props.on ? 'left-[22px]' : 'left-0.5'),
    }),
  ]);
ToggleSwitch.props = { on: Boolean };
ToggleSwitch.emits = ['change'];

const router = useRouter();
const tab = ref('inbox');
const alerts = ref([]);
const unread = ref(0);
const prefs = ref(null);
const keywordInput = ref('');
const reportTime = ref('');
const loading = ref(true);

const WAIT_OPTIONS = [5, 10, 15, 30, 60];

const TYPE_META = {
  wait_timeout: { icon: '⏰', color: '#D97706', label: 'محادثة مستنية' },
  device_down: { icon: '📱', color: '#DC2626', label: 'جهاز قطع' },
  agent_cap: { icon: '👥', color: '#7C3AED', label: 'موظف ممتلئ' },
  keyword: { icon: '🚩', color: '#BE123C', label: 'كلمة مفتاحية' },
  daily_report: { icon: '📊', color: '#0369A1', label: 'تقرير اليوم' },
};
const typeMeta = (t) => TYPE_META[t] || { icon: '🔔', color: '#54656F', label: t };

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

const load = async () => {
  loading.value = true;
  try {
    const [a, p] = await Promise.all([crm.listAlerts({ page: 1 }), crm.getAlertPrefs()]);
    alerts.value = a.alerts || [];
    unread.value = a.unread || 0;
    prefs.value = p.prefs || p;
    reportTime.value = prefs.value?.daily_report_at ?? '';
    crm.markAlertsRead().then(() => { unread.value = 0; }).catch(() => {});
  } catch {} finally {
    loading.value = false;
  }
};
onMounted(load);

const savePref = async (patch) => {
  if (!prefs.value) return;
  const prev = { ...prefs.value };
  prefs.value = { ...prefs.value, ...patch };
  try {
    await crm.updateAlertPrefs(patch);
  } catch {
    prefs.value = prev;
    alert('حفظ الإعداد فشل');
  }
};

const addKeyword = () => {
  const k = keywordInput.value.trim();
  if (!k || !prefs.value) return;
  const keywords = [...(prefs.value.keywords ?? []), k].slice(0, 20);
  keywordInput.value = '';
  savePref({ keywords });
};

const removeKeyword = (k) => {
  if (!prefs.value) return;
  savePref({ keywords: (prefs.value.keywords ?? []).filter((x) => x !== k) });
};

const saveReportTime = () => {
  const t = reportTime.value.trim();
  savePref({ daily_report_at: /^\d{2}:\d{2}$/.test(t) ? t : null });
};

const openAlert = (a) => {
  if (a.conversation_id) {
    router.push({ path: '/crm/chat', query: { id: a.conversation_id } });
  }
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
