<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[130] bg-black/60 backdrop-blur-[2px] flex items-end md:items-center justify-center p-0 md:p-6" @click.self="$emit('close')">
      <div class="w-full md:max-w-md bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-t-3xl md:rounded-2xl shadow-2xl overflow-hidden">
        <div class="px-5 py-4 border-b border-[var(--wa-hairline)] flex items-center justify-between">
          <h3 class="font-bold text-[var(--wa-text)]">{{ $tl('معلومات الرسالة') }}</h3>
          <button class="w-8 h-8 rounded-full hover:bg-[var(--wa-hairline)] text-[var(--wa-meta)] flex items-center justify-center" @click="$emit('close')">✕</button>
        </div>
        <div class="p-5 space-y-4">
          <div class="flex" :class="message?.direction === 'outgoing' ? 'justify-start' : 'justify-end'">
            <div class="max-w-[85%] rounded-xl px-3 py-2 text-sm leading-5" :class="message?.direction === 'outgoing' ? 'bg-[var(--wa-bubble-out)]' : 'bg-[var(--wa-surface-alt)]'">
              {{ previewText }}
            </div>
          </div>
          <div class="rounded-xl border border-[var(--wa-hairline)] divide-y divide-[var(--wa-hairline)] overflow-hidden">
            <div v-for="row in rows" :key="row.label" class="px-4 py-3 flex items-center justify-between gap-3 bg-[var(--wa-surface)]">
              <div>
                <div class="text-sm font-bold text-[var(--wa-text)]">{{ row.label }}</div>
                <div class="text-xs mt-0.5" :class="row.active ? 'text-[var(--wa-text-sub)]' : 'text-[var(--wa-meta)]'">{{ row.time }}</div>
              </div>
              <span class="text-xl leading-none" :class="row.color">{{ row.icon }}</span>
            </div>
          </div>
          <div v-if="['failed', 'ambiguous'].includes(status)" class="rounded-xl px-3 py-2.5 text-sm flex items-start gap-2" :class="status === 'ambiguous' ? 'bg-amber-500/10 text-amber-300' : 'bg-red-500/10 text-red-300'">
            <span>{{ status === 'ambiguous' ? '⏳' : '⚠️' }}</span>
            <span>{{ message?.error_message || (status === 'ambiguous' ? 'الرسالة في انتظار التأكد من خادم واتساب' : 'فشل الإرسال — الرسالة لم تصل لخادم واتساب') }}</span>
          </div>
          <div v-if="message?.revoked_at" class="rounded-xl px-3 py-2.5 text-sm bg-[#f15c6d]/10 text-[#f15c6d]">
            حُذفت للجميع {{ formatStamp(message.revoked_at) }}
          </div>
          <div class="text-center text-xs text-[var(--wa-meta)] border-t border-[var(--wa-hairline)] pt-3">
            الحالة الحالية: {{ statusLabel }}
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({ message: { type: Object, default: null } });
defineEmits(['close']);

const asDate = (v) => {
  if (!v) return null;
  const d = typeof v === 'number' ? new Date(v > 1e11 ? v : v * 1000) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const formatStamp = (v) => {
  const d = asDate(v);
  if (!d) return '—';
  return d.toLocaleString('ar-EG', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'numeric', year: 'numeric' });
};
const status = computed(() => String(props.message?.status || 'pending'));
const sentAt = computed(() => asDate(props.message?.sent_at) || asDate(props.message?.timestamp) || asDate(props.message?.created_at));
const deliveredAt = computed(() => asDate(props.message?.delivered_at));
const readAt = computed(() => asDate(props.message?.read_at));
const reachedServer = computed(() => ['sent', 'delivered', 'read'].includes(status.value));
const rows = computed(() => [
  { icon: '✓', color: reachedServer.value ? 'text-[var(--wa-meta)]' : 'text-[var(--wa-hairline)]', label: 'وصل لخادم واتساب', time: reachedServer.value ? formatStamp(sentAt.value) : '—', active: reachedServer.value },
  { icon: '✓✓', color: deliveredAt.value || readAt.value ? 'text-[var(--wa-meta)]' : 'text-[var(--wa-hairline)]', label: 'تم التوصيل', time: deliveredAt.value ? formatStamp(deliveredAt.value) : '—', active: !!deliveredAt.value },
  { icon: '✓✓', color: readAt.value ? 'text-[var(--wa-link)]' : 'text-[var(--wa-hairline)]', label: 'تمت القراءة', time: readAt.value ? formatStamp(readAt.value) : '—', active: !!readAt.value },
]);
const statusLabel = computed(() => ({
  pending: 'قيد الإرسال (لم يخرج من التطبيق بعد)',
  queued: 'في طابور الإرسال (لم يخرج من الخادم بعد)',
  processing: 'جاري الإرسال إلى واتساب',
  retrying: 'جاري إعادة المحاولة',
  ambiguous: 'معلّق — جاري التحقق من الوصول لواتساب',
  sent: 'تم الإرسال لخادم واتساب (في انتظار وصوله لهاتف العميل)',
  delivered: 'تم التوصيل لهاتف العميل',
  read: 'تمت القراءة',
  failed: 'فشل الإرسال',
}[status.value] || status.value));
const previewText = computed(() => props.message?.message || ({
  image: '📷 صورة', video: '🎥 فيديو', audio: '🎵 صوت', voice: '🎤 تسجيل صوتي', document: '📄 ملف', sticker: 'ملصق', location: '📍 موقع', contact: '👤 جهة اتصال', call: '📞 مكالمة', poll: '📊 استطلاع رأي', event: '📅 حدث', invite: '👥 دعوة مجموعة',
}[String(props.message?.message_type)] || 'رسالة'));
</script>
