<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[129] bg-black/55 flex items-end md:items-center justify-center p-0 md:p-6" @click.self="$emit('close')">
      <div class="w-full md:max-w-xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-t-3xl md:rounded-2xl shadow-2xl max-h-[86vh] flex flex-col overflow-hidden">
        <div class="px-5 py-4 border-b border-[var(--wa-hairline)] flex items-center justify-between shrink-0">
          <div>
            <h3 class="font-bold text-[var(--wa-text)]">{{ $tl('رسالة مجدولة') }}</h3>
            <p class="text-xs text-[var(--wa-meta)] mt-0.5">{{ $tl('اكتب الرسالة في المحرر ثم اختر وقت الإرسال') }}</p>
          </div>
          <button class="w-8 h-8 rounded-full hover:bg-[var(--wa-hairline)] text-[var(--wa-meta)] flex items-center justify-center" @click="$emit('close')">✕</button>
        </div>
        <div class="flex-1 overflow-y-auto p-4 space-y-4">
          <div v-if="!composerText?.trim()" class="rounded-xl bg-amber-400/10 border border-amber-300/20 px-3 py-2 text-xs text-amber-200">
            {{ $tl('المحرر فاضي حاليًا — اكتب الرسالة الأول وبعدها ارجع هنا أو اكتبها هنا مباشرة.') }}
          </div>
          <textarea v-model="body" rows="3" class="w-full rounded-xl bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2.5 text-sm text-[var(--wa-text)] placeholder-[var(--wa-meta)] focus:outline-none focus:border-[#00a884] resize-none" :placeholder="$tl('نص الرسالة المجدولة…')"></textarea>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button v-for="p in presets" :key="p.label" class="flex items-center gap-2 rounded-xl bg-[var(--wa-surface)] hover:bg-[var(--wa-surface-alt)] border border-[var(--wa-hairline)] px-3 py-3 text-sm font-bold text-[var(--wa-text)] transition-colors" @click="pick(p.at())">
              <span class="text-[#00a884]">🕐</span>
              <span>{{ p.label }}</span>
            </button>
          </div>
          <div class="rounded-xl bg-[var(--wa-surface)] border border-[var(--wa-hairline)] p-3">
            <label class="block text-xs font-bold text-[var(--wa-meta)] mb-2">{{ $tl('وقت مخصص') }}</label>
            <div class="flex flex-col sm:flex-row gap-2">
              <input v-model="customAt" type="datetime-local" class="flex-1 rounded-xl bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm text-[var(--wa-text)] focus:outline-none focus:border-[#00a884]" />
              <button class="px-4 py-2 rounded-xl bg-[#00a884] text-[#06251f] font-black text-sm disabled:opacity-40" :disabled="!customAt" @click="pick(new Date(customAt))">{{ $tl('جدولة') }}</button>
            </div>
          </div>
          <div>
            <div class="flex items-center justify-between mb-2">
              <h4 class="text-sm font-bold text-[var(--wa-text)]">{{ $tl('مجدولة حاليًا') }}</h4>
              <button class="text-xs text-[var(--wa-meta)] hover:text-[var(--wa-text)]" @click="load">{{ $tl('تحديث') }}</button>
            </div>
            <div v-if="loading" class="py-6 text-center text-xs text-[var(--wa-meta)]">{{ $tl('جاري التحميل…') }}</div>
            <div v-else-if="!items.length" class="py-6 text-center text-xs text-[var(--wa-meta)]">{{ $tl('لا توجد رسائل مجدولة لهذه المحادثة') }}</div>
            <div v-else class="space-y-2">
              <div v-for="s in items" :key="s.id" class="rounded-xl bg-[var(--wa-surface)] border border-[var(--wa-hairline)] px-3 py-2.5 flex items-start gap-2">
                <div class="flex-1 min-w-0">
                  <p class="text-sm text-[var(--wa-text)] truncate">{{ s.body }}</p>
                  <p class="text-[11px] text-[var(--wa-meta)] mt-1">{{ formatAt(s.send_at) }}</p>
                </div>
                <button class="text-[var(--wa-meta)] hover:text-amber-300 p-1" :title="$tl('إعادة جدولة')" @click="startReschedule(s)">
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                </button>
                <button class="text-[var(--wa-meta)] hover:text-red-400 p-1" :title="$tl('إلغاء')" @click="cancel(s)">
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
                </button>
                <div v-if="reschedulingId === s.id" class="w-full sm:w-auto flex items-center gap-1">
                  <input v-model="rescheduleAt" type="datetime-local" class="rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-2 py-1 text-xs text-[var(--wa-text)]" />
                  <button class="text-[#00a884] text-xs font-bold" @click="submitReschedule(s)">{{ $tl('حفظ') }}</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref, watch } from 'vue';
import crm from '@/services/crm';
import { dateLocale } from '@/i18n';

const props = defineProps({
  conversationId: { type: [Number, String], required: true },
  composerText: { type: String, default: '' },
});
const emit = defineEmits(['close', 'scheduled', 'consume-composer']);
const body = ref(props.composerText || '');
const customAt = ref('');
const items = ref([]);
const loading = ref(false);
const saving = ref(false);
const reschedulingId = ref(null);
const rescheduleAt = ref('');
const presets = [
  { label: 'بعد ساعة', at: () => new Date(Date.now() + 3600000) },
  { label: 'غداً 9 صباحاً', at: () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d; } },
  { label: 'غداً 6 مساءً', at: () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(18, 0, 0, 0); return d; } },
  { label: 'بعد 3 أيام 9 صباحاً', at: () => { const d = new Date(); d.setDate(d.getDate() + 3); d.setHours(9, 0, 0, 0); return d; } },
];
const toApiDate = (d) => {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const formatAt = (v) => v ? new Date(String(v).replace(' ', 'T')).toLocaleString(dateLocale()) : '';
const load = async () => {
  loading.value = true;
  try {
    const res = await crm.listScheduledMessages(props.conversationId);
    if (res?.success) items.value = res.scheduled || [];
  } catch {} finally { loading.value = false; }
};
watch(() => props.conversationId, load, { immediate: true });
const pick = async (date) => {
  const text = body.value.trim();
  if (!text) { alert('اكتب نص الرسالة الأول'); return; }
  const sendAt = toApiDate(date);
  if (!sendAt || date.getTime() <= Date.now()) { alert('اختار وقت في المستقبل'); return; }
  if (saving.value) return;
  saving.value = true;
  try {
    const res = await crm.scheduleMessage(props.conversationId, text, sendAt);
    if (res?.success) {
      emit('scheduled', res.scheduled || res);
      if (props.composerText?.trim() && props.composerText.trim() === text) emit('consume-composer');
      body.value = '';
      await load();
    }
  } catch (e) {
    alert(e?.response?.data?.message || 'تعذرت جدولة الرسالة');
  } finally { saving.value = false; }
};
const cancel = async (s) => {
  if (!confirm('إلغاء الرسالة المجدولة؟')) return;
  try {
    await crm.cancelScheduledMessage(s.id);
    items.value = items.value.filter((x) => x.id !== s.id);
  } catch { alert('تعذر الإلغاء'); }
};
const startReschedule = (s) => {
  reschedulingId.value = s.id;
  const d = new Date(s.send_at);
  const pad = (n) => String(n).padStart(2, '0');
  rescheduleAt.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const submitReschedule = async (s) => {
  const at = toApiDate(new Date(rescheduleAt.value));
  if (!at) return;
  try {
    await crm.rescheduleScheduledMessage(s.id, at);
    reschedulingId.value = null;
    await load();
  } catch { alert('تعذرت إعادة الجدولة'); }
};
</script>
