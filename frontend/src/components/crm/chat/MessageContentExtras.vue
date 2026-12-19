<template>
  <div>
    <button
      v-if="statusQuote"
      type="button"
      class="mb-1.5 w-full flex items-stretch gap-2 rounded-lg overflow-hidden bg-black/20 border-r-4 border-[#25d366] text-right hover:bg-black/25 transition-colors"
      @click.stop="$emit('open-status-quote', statusQuote)"
    >
      <div class="flex-1 min-w-0 px-2 py-1.5">
        <div class="flex items-center gap-1 text-[11px] font-bold text-[#25d366]">
          <span>◉</span>
          <span>{{ statusQuote.is_mine ? 'حالتي' : 'الحالة' }}<template v-if="statusQuote.deleted_at"> {{ $tl('· محذوفة') }}</template></span>
        </div>
        <div class="truncate text-xs text-[var(--wa-text)] mt-0.5">{{ statusQuoteText }}</div>
      </div>
      <div class="w-14 h-14 shrink-0 bg-[var(--wa-hairline)] flex items-center justify-center text-lg text-[var(--wa-text-sub)]">
        <img v-if="statusQuoteThumb" :src="statusQuoteThumb" class="w-full h-full object-cover" />
        <span v-else>{{ statusQuoteIcon }}</span>
      </div>
    </button>

    <div v-if="message?.is_view_once" class="mb-1 flex items-center gap-1 text-[11px] font-bold" :class="outgoing ? 'text-[#b8e6d5]' : 'text-[var(--wa-meta)]'">
      <span class="inline-flex w-4 h-4 rounded-full border border-current items-center justify-center text-[9px]">1</span>
      <span>{{ $tl('صورة تُعرض مرة واحدة') }}</span>
    </div>

    <div v-if="isPoll" class="mb-1.5 rounded-xl bg-black/20 border border-white/5 p-2.5 min-w-[230px] max-w-[330px]">
      <div class="flex items-center gap-1.5 text-[11px] font-bold text-[var(--wa-meta)] mb-1">
        <span class="text-[#00a884]">📊</span><span>{{ $tl('استطلاع رأي') }}</span>
      </div>
      <div class="text-sm font-bold text-[var(--wa-text)] leading-5 mb-2">{{ poll?.name || message.message || 'استطلاع رأي' }}</div>
      <div class="space-y-1.5">
        <div v-for="(opt, i) in pollOptions" :key="i" class="flex items-center gap-2 rounded-lg bg-white/5 px-2.5 py-2">
          <span class="w-3.5 h-3.5 rounded-full border border-[var(--wa-meta)] shrink-0"></span>
          <span class="text-[13px] text-[var(--wa-text)]">{{ opt }}</span>
        </div>
      </div>
      <div v-if="poll?.selectableCount > 1" class="text-[11px] text-[var(--wa-meta)] mt-2">اختيار {{ poll.selectableCount }} إجابات</div>
    </div>

    <div v-else-if="isEvent" class="mb-1.5 rounded-xl bg-black/20 border border-white/5 p-2.5 min-w-[230px] max-w-[330px]">
      <div class="flex items-center gap-1.5 text-[11px] font-bold text-[var(--wa-meta)] mb-1">
        <span class="text-[#00a884]">📅</span><span>{{ event?.isCanceled ? 'حدث — أُلغي' : 'حدث' }}</span>
      </div>
      <div class="text-sm font-bold text-[var(--wa-text)] leading-5" :class="{ 'line-through opacity-70': event?.isCanceled }">{{ event?.name || message.message || 'حدث' }}</div>
      <div v-if="event?.description" class="text-xs text-[var(--wa-text-sub)] mt-1 leading-5">{{ event.description }}</div>
      <div v-if="event?.startTime" class="text-xs text-[var(--wa-meta)] mt-1.5">
        📅 {{ formatUnix(event.startTime) }}<template v-if="event.endTime"> — {{ formatUnix(event.endTime) }}</template>
      </div>
      <div v-if="event?.locationName" class="text-xs text-[var(--wa-meta)] mt-1">📍 {{ event.locationName }}</div>
    </div>

    <component
      :is="inviteLink ? 'a' : 'div'"
      v-else-if="isInvite"
      :href="inviteLink || undefined"
      target="_blank"
      rel="noopener noreferrer"
      class="mb-1.5 block rounded-xl bg-black/20 border border-white/5 p-2.5 min-w-[230px] max-w-[330px] hover:bg-black/25 transition-colors"
      @click.stop
    >
      <div class="flex items-center gap-1.5 text-[11px] font-bold text-[var(--wa-meta)] mb-1">
        <span class="text-[#00a884]">👥</span><span>{{ $tl('دعوة مجموعة') }}</span>
      </div>
      <div class="text-sm font-bold text-[var(--wa-text)] leading-5">{{ invite?.groupName || message.message || 'دعوة مجموعة' }}</div>
      <div v-if="invite?.caption" class="text-xs text-[var(--wa-text-sub)] mt-1 leading-5">{{ invite.caption }}</div>
      <div v-if="inviteLink" class="text-xs font-bold text-[var(--wa-link)] mt-2">{{ $tl('اضغط لفتح الدعوة') }}</div>
    </component>

    <LinkPreviewCard v-if="showLinkPreview" :text="message.message" :outgoing="outgoing" />
  </div>
</template>

<script setup>
import { computed } from 'vue';
import LinkPreviewCard from './LinkPreviewCard.vue';
import crm from '@/services/crm';

const props = defineProps({
  message: { type: Object, required: true },
  outgoing: { type: Boolean, default: false },
  hasMedia: { type: Boolean, default: false },
});
defineEmits(['open-status-quote']);

const payload = computed(() => {
  const p = props.message?.payload;
  if (!p) return {};
  if (typeof p === 'string') {
    try { return JSON.parse(p); } catch { return {}; }
  }
  return p;
});
const statusQuote = computed(() => payload.value?.status_reply || payload.value?.status_quote || null);
const poll = computed(() => payload.value?.poll || null);
const event = computed(() => payload.value?.event || null);
const invite = computed(() => payload.value?.invite || null);
const type = computed(() => String(props.message?.message_type || 'text'));
const isPoll = computed(() => type.value === 'poll');
const isEvent = computed(() => type.value === 'event');
const isInvite = computed(() => type.value === 'invite');
const pollOptions = computed(() => Array.isArray(poll.value?.options) ? poll.value.options : []);
const inviteLink = computed(() => invite.value?.inviteCode ? `https://chat.whatsapp.com/${invite.value.inviteCode}` : null);
const statusQuoteThumb = computed(() => {
  const sq = statusQuote.value;
  if (!sq) return null;
  if (sq.media_url) return sq.media_url;
  if (sq.status_id) return `/api/crm/status-media/${sq.status_id}?token=${encodeURIComponent(crm.getToken() || '')}`;
  return null;
});
const statusQuoteText = computed(() => {
  const sq = statusQuote.value || {};
  if (sq.body?.trim()) return sq.body;
  return { image: '📷 صورة', video: '🎥 فيديو', voice: '🎤 حالة صوتية', audio: '🎤 حالة صوتية' }[sq.type] || 'حالة';
});
const statusQuoteIcon = computed(() => ({ image: '🖼️', video: '🎥', voice: '🎤', audio: '🎤' }[statusQuote.value?.type] || '✍️'));
const showLinkPreview = computed(() => !!props.message?.message && !props.hasMedia && !['location', 'contact', 'call', 'poll', 'event', 'invite'].includes(type.value));
const formatUnix = (v) => new Date(Number(v) * 1000).toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });
</script>
