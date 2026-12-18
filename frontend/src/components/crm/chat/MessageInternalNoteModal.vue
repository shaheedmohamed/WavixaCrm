<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[132] bg-black/55 flex items-center justify-center p-4" dir="rtl" @click.self="$emit('close')">
      <div class="w-full max-w-md bg-[#202c33] border border-[#2a3942] rounded-2xl shadow-2xl p-5">
        <h3 class="font-bold text-[#e9edef] mb-1">ملاحظة داخلية (الفريق فقط)</h3>
        <p class="text-xs text-[#8696a0] mb-3">بتظهر تحت الرسالة لكل الفريق ومش بتتبعت للعميل</p>
        <textarea
          ref="inputEl"
          v-model="draft"
          rows="4"
          class="w-full rounded-xl bg-[#111b21] border border-[#2a3942] px-3 py-2.5 text-sm text-[#e9edef] placeholder-[#667781] focus:outline-none focus:border-[#00a884] resize-none"
          placeholder="اكتب ملاحظة للفريق على هذه الرسالة..."
        ></textarea>
        <div class="flex items-center justify-between mt-4">
          <button v-if="message?.internal_note" class="text-sm text-red-400 hover:text-red-300 font-bold" :disabled="saving" @click="save(null)">حذف الملاحظة</button>
          <span v-else></span>
          <div class="flex gap-2">
            <button class="px-4 py-2 rounded-xl text-sm text-[#aebac1] hover:bg-[#374248]" @click="$emit('close')">إلغاء</button>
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
