<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[128] bg-black/55 flex items-end md:items-center justify-center p-0 md:p-6" @click.self="$emit('close')">
      <div class="w-full md:max-w-xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-t-3xl md:rounded-2xl shadow-2xl max-h-[82vh] flex flex-col overflow-hidden">
        <div class="px-5 py-4 border-b border-[var(--wa-hairline)] flex items-center justify-between shrink-0">
          <div class="min-w-0">
            <h3 class="font-bold text-[var(--wa-text)]">{{ $tl('ملاحظات داخلية') }}</h3>
            <p class="text-xs text-[var(--wa-meta)] truncate mt-0.5">{{ title }} — بيشوفها كل الفريق</p>
          </div>
          <button class="w-8 h-8 rounded-full hover:bg-[var(--wa-hairline)] text-[var(--wa-meta)] flex items-center justify-center shrink-0" @click="$emit('close')">✕</button>
        </div>
        <div class="flex-1 overflow-y-auto p-4 space-y-2.5 min-h-[220px]">
          <div v-if="loading && !notes.length" class="py-12 text-center text-[var(--wa-meta)] text-sm">{{ $tl('جاري تحميل الملاحظات…') }}</div>
          <div v-else-if="!notes.length" class="py-12 text-center">
            <div class="text-4xl mb-3">📝</div>
            <p class="text-sm text-[var(--wa-meta)]">{{ $tl('مفيش ملاحظات لسه — اكتب حاجة يعرفها اللي جاي في الشيفت بعدك') }}</p>
          </div>
          <div v-for="n in notes" :key="n.id" class="rounded-xl bg-amber-400/10 border border-amber-300/20 px-3 py-2.5 flex items-start gap-2">
            <div class="flex-1 min-w-0">
              <p class="text-sm text-[var(--wa-text)] whitespace-pre-wrap leading-6">{{ n.body }}</p>
              <p class="text-[11px] text-amber-200/70 mt-1.5">{{ n.author?.name || 'فريق' }} • {{ noteTime(n.created_at) }}</p>
            </div>
            <button v-if="canDelete(n)" class="text-[var(--wa-meta)] hover:text-red-400 p-1" :title="$tl('حذف')" @click="remove(n)">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
            </button>
          </div>
        </div>
        <div class="p-4 border-t border-[var(--wa-hairline)] flex items-end gap-2 shrink-0">
          <textarea
            v-model="draft"
            rows="2"
            class="flex-1 rounded-2xl bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2.5 text-sm text-[var(--wa-text)] placeholder-[var(--wa-meta)] focus:outline-none focus:border-[#00a884] resize-none"
            :placeholder="$tl('اكتب ملاحظة للفريق…')"
            @keydown.enter.exact.prevent="submit"
          ></textarea>
          <button class="w-11 h-11 rounded-full bg-[#00a884] text-white flex items-center justify-center disabled:opacity-40" :disabled="!draft.trim() || saving" @click="submit">
            <span v-if="saving" class="wx-spinner w-4 h-4"></span>
            <svg v-else class="w-5 h-5 -scale-x-100" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8"/></svg>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import crm from '@/services/crm';
import { dateLocale } from '@/i18n';

const props = defineProps({
  conversation: { type: Object, required: true },
  currentUserId: { type: [Number, String], default: null },
  isAgent: { type: Boolean, default: false },
});
const emit = defineEmits(['close', 'changed']);
const notes = ref([]);
const loading = ref(false);
const saving = ref(false);
const draft = ref('');
const title = computed(() => props.conversation?.contact_name || (props.conversation?.contact_username ? '@' + props.conversation.contact_username : null) || (props.conversation?.contact_phone ? '+' + props.conversation.contact_phone : 'عميل واتساب'));
const noteTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const today = d.toDateString() === new Date().toDateString();
  return `${today ? 'اليوم' : d.toLocaleDateString(dateLocale())} ${d.toLocaleTimeString(dateLocale(), { hour: 'numeric', minute: '2-digit' })}`;
};
const canDelete = (n) => !props.isAgent || String(n.author?.id) === String(props.currentUserId);
const load = async () => {
  if (!props.conversation?.id) return;
  loading.value = true;
  try {
    const res = await crm.getNotes(props.conversation.id);
    if (res?.success) notes.value = res.notes || [];
  } catch {} finally {
    loading.value = false;
    emit('changed', notes.value.length);
  }
};
watch(() => props.conversation?.id, () => {
  draft.value = '';
  notes.value = [];
  void load();
}, { immediate: true });
const submit = async () => {
  const body = draft.value.trim();
  if (!body || saving.value) return;
  saving.value = true;
  try {
    const res = await crm.addNote(props.conversation.id, body);
    if (res?.success && res.note) {
      notes.value = [...notes.value, res.note];
      draft.value = '';
      emit('changed', notes.value.length);
    }
  } catch (e) {
    alert(e?.response?.data?.message || 'تعذر حفظ الملاحظة');
  } finally { saving.value = false; }
};
const remove = async (n) => {
  if (!confirm('متأكد إنك عايز تحذف الملاحظة دي؟')) return;
  try {
    await crm.deleteNote(n.id);
    notes.value = notes.value.filter((x) => x.id !== n.id);
    emit('changed', notes.value.length);
  } catch (e) {
    alert(e?.response?.data?.message || 'تعذر حذف الملاحظة');
  }
};
</script>
