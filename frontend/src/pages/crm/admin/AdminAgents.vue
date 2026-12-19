<template>
  <div class="h-full overflow-y-auto p-4 md:p-8 space-y-6">
    <div>
      <h1 class="text-2xl md:text-3xl font-black text-[var(--wa-text)]">{{ $tl('كل الموظفين') }}</h1>
      <p class="text-[var(--wa-meta)] text-sm mt-1">{{ $tl('موظفو خدمة العملاء عند كل العملاء — التعيينات والنشاط') }}</p>
    </div>

    <div class="flex flex-wrap items-center gap-3">
      <div class="relative flex-1 min-w-[200px] max-w-sm">
        <input v-model="search" @input="debouncedLoad" type="text" :placeholder="$tl('بحث بالاسم أو البريد...')"
          class="w-full bg-[rgb(var(--wa-surface-rgb)/0.8)] border border-[var(--wa-hairline)] rounded-xl px-4 py-2.5 pr-10 text-sm text-[var(--wa-text)] placeholder-[var(--wa-meta)] focus:outline-none focus:border-emerald-500" />
        <svg class="w-4 h-4 text-[var(--wa-meta)] absolute right-3 top-1/2 -translate-y-1/2" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
      </div>
      <select v-model="customerFilter" @change="load(1)" class="bg-[rgb(var(--wa-surface-rgb)/0.8)] border border-[var(--wa-hairline)] rounded-xl px-3 py-2.5 text-xs text-[var(--wa-text)]">
        <option value="">{{ $tl('كل العملاء') }}</option>
        <option v-for="c in customers" :key="c.id" :value="c.id">{{ c.name }}</option>
      </select>
    </div>

    <div v-if="loading" class="p-16 text-center text-[var(--wa-meta)] text-sm">{{ $tl('جاري تحميل الموظفين...') }}</div>

    <div v-else-if="agents.length === 0" class="p-12 text-center bg-[rgb(var(--wa-surface-rgb)/0.4)] rounded-3xl border border-dashed border-[var(--wa-hairline)]">
      <p class="text-sm text-[var(--wa-meta)]">{{ $tl('لا يوجد موظفون بعد.') }}</p>
    </div>

    <div v-else class="bg-[rgb(var(--wa-surface-rgb)/0.8)] border border-[rgb(var(--wa-hairline-rgb)/0.8)] rounded-3xl overflow-hidden">
      <div class="overflow-x-auto">
        <table class="w-full text-sm min-w-[900px]">
          <thead>
            <tr class="border-b border-[rgb(var(--wa-hairline-rgb)/0.8)] text-[var(--wa-meta)] text-[11px]">
              <th class="text-right font-bold px-5 py-4">{{ $tl('الموظف') }}</th>
              <th class="text-right font-bold px-4 py-4">{{ $tl('العميل') }}</th>
              <th class="text-center font-bold px-4 py-4">{{ $tl('الحالة') }}</th>
              <th class="text-center font-bold px-4 py-4">{{ $tl('محادثات معينة') }}</th>
              <th class="text-center font-bold px-4 py-4">{{ $tl('مفتوحة') }}</th>
              <th class="text-center font-bold px-4 py-4">{{ $tl('رسائل مرسلة') }}</th>
              <th class="text-center font-bold px-4 py-4">{{ $tl('آخر نشاط') }}</th>
              <th class="text-center font-bold px-4 py-4">{{ $tl('إجراءات') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in agents" :key="a.id" class="border-b border-[rgb(var(--wa-hairline-rgb)/0.6)] hover:bg-[rgb(var(--wa-surface-rgb)/0.4)] transition-colors">
              <td class="px-5 py-4">
                <div class="flex items-center gap-3">
                  <div class="w-9 h-9 rounded-xl bg-gradient-to-tr from-sky-600 to-cyan-500 text-white font-bold flex items-center justify-center text-xs shrink-0">
                    {{ a.name ? a.name.trim().charAt(0) : 'A' }}
                  </div>
                  <div class="min-w-0">
                    <p class="font-bold text-[var(--wa-text)] truncate">{{ a.name }}</p>
                    <p class="text-[10px] text-[var(--wa-meta)]" dir="ltr">{{ a.email }}</p>
                  </div>
                </div>
              </td>
              <td class="px-4 py-4">
                <p v-if="a.customer" class="text-[var(--wa-text-sub)] text-xs font-bold">{{ a.customer.name }}</p>
                <p v-if="a.customer" class="text-[10px] text-[var(--wa-meta)]" dir="ltr">{{ a.customer.email }}</p>
                <p v-else class="text-[var(--wa-meta)] text-xs">—</p>
              </td>
              <td class="px-4 py-4 text-center">
                <span class="px-2.5 py-1 rounded-full text-[10px] font-bold"
                  :class="a.status === 'active' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-red-500/15 text-red-400'">
                  {{ a.status === 'active' ? 'نشط' : 'موقوف' }}
                </span>
              </td>
              <td class="px-4 py-4 text-center text-[var(--wa-text-sub)] font-bold" dir="ltr">{{ a.assigned_conversations }}</td>
              <td class="px-4 py-4 text-center text-amber-300 font-bold" dir="ltr">{{ a.open_conversations }}</td>
              <td class="px-4 py-4 text-center text-emerald-400 font-bold" dir="ltr">{{ a.messages_sent }}</td>
              <td class="px-4 py-4 text-center text-[11px] text-[var(--wa-meta)]" dir="ltr">{{ formatDate(a.last_activity_at) }}</td>
              <td class="px-4 py-4 text-center">
                <button v-if="a.customer" @click="$router.push(`/crm/admin/customers/${a.customer.id}`)"
                  class="px-2.5 py-1.5 rounded-lg bg-[rgb(var(--wa-surface-alt-rgb)/0.7)] hover:bg-[var(--wa-surface-alt)] text-[10px] font-bold text-[var(--wa-text-sub)] transition-colors">
                  {{ $tl('العميل') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-if="pagination.last_page > 1" class="flex items-center justify-center gap-2">
      <button :disabled="pagination.current_page <= 1" @click="load(pagination.current_page - 1)"
        class="px-3 py-1.5 rounded-lg bg-[var(--wa-surface)] text-[var(--wa-text-sub)] text-xs font-bold disabled:opacity-40">{{ $tl('السابق') }}</button>
      <span class="text-xs text-[var(--wa-meta)]">{{ pagination.current_page }} / {{ pagination.last_page }}</span>
      <button :disabled="pagination.current_page >= pagination.last_page" @click="load(pagination.current_page + 1)"
        class="px-3 py-1.5 rounded-lg bg-[var(--wa-surface)] text-[var(--wa-text-sub)] text-xs font-bold disabled:opacity-40">{{ $tl('التالي') }}</button>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import crm from '@/services/crm';

const loading = ref(true);
const agents = ref([]);
const customers = ref([]);
const search = ref('');
const customerFilter = ref('');
const pagination = ref({ current_page: 1, last_page: 1, total: 0 });
let debounce = null;

const load = async (page = 1) => {
  loading.value = true;
  try {
    const res = await crm.client().get('/admin/agents', {
      params: { q: search.value || undefined, customer_id: customerFilter.value || undefined, page },
    });
    if (res.data?.success) {
      agents.value = res.data.agents || [];
      pagination.value = res.data.pagination;
    }
  } catch (e) { console.error(e); }
  finally { loading.value = false; }
};

const debouncedLoad = () => {
  clearTimeout(debounce);
  debounce = setTimeout(() => load(1), 350);
};

const formatDate = (v) => {
  if (!v) return '—';
  return new Date(v).toLocaleString('ar-EG', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

onMounted(async () => {
  load();
  try {
    const res = await crm.client().get('/admin/customers');
    customers.value = res.data?.customers || [];
  } catch (e) { /* filter stays empty */ }
});
</script>
