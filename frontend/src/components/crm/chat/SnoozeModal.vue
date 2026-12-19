<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[126] bg-black/55 flex items-end md:items-center justify-center p-0 md:p-6" @click.self="$emit('close')">
      <div class="w-full md:max-w-md bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-t-3xl md:rounded-2xl shadow-2xl overflow-hidden">
        <div class="px-4 py-4 border-b border-[var(--wa-hairline)] flex items-center gap-3">
          <div class="w-11 h-11 rounded-full bg-gradient-to-br from-emerald-600 to-teal-500 text-white font-bold flex items-center justify-center overflow-hidden shrink-0">
            <img v-if="avatar" :src="avatar" class="w-full h-full object-cover" />
            <span v-else>{{ initial }}</span>
          </div>
          <div class="flex-1 min-w-0">
            <h3 class="font-bold text-[var(--wa-text)] truncate">{{ title }}</h3>
            <p class="text-xs text-[var(--wa-meta)] truncate">{{ isSnoozed ? 'مؤجلة حتى ' + snoozeLabel : 'هتختفي من قائمة الشاتات وترجع لوحدها' }}</p>
          </div>
          <button class="w-8 h-8 rounded-full hover:bg-[var(--wa-hairline)] text-[var(--wa-meta)]" @click="$emit('close')">✕</button>
        </div>
        <div class="p-4">
          <h4 class="text-sm font-bold text-[var(--wa-text)] mb-3">{{ $tl('ذكّرني بالمحادثة دي بعد...') }}</h4>
          <div class="space-y-2">
            <button v-for="opt in presets" :key="opt.label" class="w-full flex items-center gap-3 rounded-xl bg-[var(--wa-surface)] hover:bg-[var(--wa-surface-alt)] border border-[var(--wa-hairline)] px-3 py-3 text-right transition-colors" @click="pick(opt.minutes)">
              <span class="w-9 h-9 rounded-full bg-indigo-500/15 text-indigo-300 flex items-center justify-center">⏰</span>
              <span class="flex-1">
                <span class="block text-sm font-bold text-[var(--wa-text)]">{{ opt.label }}</span>
                <span class="block text-xs text-[var(--wa-meta)] mt-0.5">{{ opt.sub }}</span>
              </span>
            </button>
            <button v-if="isSnoozed" class="w-full flex items-center gap-3 rounded-xl bg-red-500/10 hover:bg-red-500/15 border border-red-400/25 px-3 py-3 text-right transition-colors" @click="pick(null)">
              <span class="w-9 h-9 rounded-full bg-red-500/15 text-red-300 flex items-center justify-center">⏰</span>
              <span class="flex-1">
                <span class="block text-sm font-bold text-red-300">{{ $tl('إلغاء التأجيل') }}</span>
                <span class="block text-xs text-[var(--wa-meta)] mt-0.5">{{ $tl('ترجع المحادثة للقائمة فوراً') }}</span>
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  conversation: { type: Object, required: true },
  avatar: { type: String, default: null },
});
const emit = defineEmits(['close', 'snooze']);
const presets = [
  { label: 'بعد ساعة', sub: 'ترجع المحادثة للقائمة تلقائياً', minutes: 60 },
  { label: 'بعد ساعتين', sub: 'تذكير سريع خلال الشيفت', minutes: 120 },
  { label: 'بعد ٤ ساعات', sub: 'نهاية الشيفت تقريباً', minutes: 240 },
  { label: 'بكرة الصبح', sub: 'ترجع الساعة ٨ صباحاً', minutes: -1 },
  { label: 'بعد أسبوع', sub: 'متابعة بعيدة المدى', minutes: 7 * 24 * 60 },
];
const title = computed(() => props.conversation.contact_name || (props.conversation.contact_username ? '@' + props.conversation.contact_username : null) || (props.conversation.contact_phone ? '+' + props.conversation.contact_phone : 'عميل واتساب'));
const initial = computed(() => (title.value || 'ع')[0]);
const isSnoozed = computed(() => !!props.conversation.snoozed_until && new Date(props.conversation.snoozed_until).getTime() > Date.now());
const snoozeLabel = computed(() => props.conversation.snoozed_until ? new Date(props.conversation.snoozed_until).toLocaleString('ar-EG', { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'numeric' }) : '');
const minutesUntilTomorrow8am = () => {
  const target = new Date();
  target.setDate(target.getDate() + 1);
  target.setHours(8, 0, 0, 0);
  return Math.max(30, Math.round((target.getTime() - Date.now()) / 60000));
};
const pick = (minutes) => {
  emit('snooze', props.conversation, minutes === -1 ? minutesUntilTomorrow8am() : minutes);
  emit('close');
};
</script>
