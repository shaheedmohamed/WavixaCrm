<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[132] bg-black/55 flex items-center justify-center p-4" @click.self="$emit('close')">
      <div class="w-full max-w-md bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-2xl shadow-2xl p-5">
        <h3 class="font-bold text-[var(--wa-text)] mb-1">{{ $tl('ملاحظة داخلية (الفريق فقط)') }}</h3>
        <p class="text-xs text-[var(--wa-meta)] mb-3">{{ $tl('بتظهر تحت الرسالة لكل الفريق ومش بتتبعت للعميل') }}</p>
        <textarea
          ref="inputEl"
          v-model="draft"
          rows="4"
          class="w-full rounded-xl bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2.5 text-sm text-[var(--wa-text)] placeholder-[var(--wa-meta)] focus:outline-none focus:border-[#00a884] resize-none"
          :placeholder="$tl('اكتب ملاحظة للفريق على هذه الرسالة...')"
        ></textarea>
        <div class="flex items-center justify-between mt-4">
          <button v-if="message?.internal_note" class="text-sm text-red-400 hover:text-red-300 font-bold" :disabled="saving" @click="save(null)">{{ $tl('حذف الملاحظة') }}</button>
          <span v-else></span>
          <div class="flex gap-2">
            <button class="px-4 py-2 rounded-xl text-sm text-[var(--wa-text-sub)] hover:bg-[var(--wa-hairline)]" @click="$emit('close')">{{ $tl('إلغاء') }}</button>
            <button class="px-5 py-2 rounded-xl text-sm bg-[#00a884] text-[#06251f] font-black disabled:opacity-40" :disabled="saving" @click="save(draft.trim())">
              {{ saving ? '...' : 'حفظ' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { onMounted, ref, watch } from 'vue';
import crm from '@/services/crm';

const props = defineProps({ message: { type: Object, required: true } });
const emit = defineEmits(['close', 'saved']);
const draft = ref(props.message?.internal_note || '');
const saving = ref(false);
const inputEl = ref(null);
watch(() => props.message, (m) => { draft.value = m?.internal_note || ''; });
onMounted(() => setTimeout(() => inputEl.value?.focus(), 50));
const save = async (note) => {
  if (saving.value) return;
  saving.value = true;
  try {
    const res = await crm.setMessageNote(props.message.id, note);
    emit('saved', { message: props.message, note, response: res });
    emit('close');
  } catch (e) {
    alert(e?.response?.data?.message || 'تعذر حفظ الملاحظة');
  } finally {
    saving.value = false;
  }
};
</script>
