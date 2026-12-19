<template>
  <div class="h-full flex flex-col bg-[var(--wa-bg)] text-[var(--wa-text)]">
    <header class="shrink-0 bg-[var(--wa-elev)] border-b border-[var(--wa-hairline)] px-4 py-3 flex items-center gap-3">
      <div class="w-10 h-10 rounded-xl bg-amber-400/15 text-amber-300 flex items-center justify-center text-xl">🏪</div>
      <div class="flex-1">
        <h1 class="font-bold text-lg">{{ $tl('البياع') }}</h1>
        <p class="text-xs text-[var(--wa-meta)]">{{ settings?.is_enabled ? 'شغال وبيبيع دلوقتي 🟢' : 'شاتبوت مبيعات تريندات' }}</p>
      </div>
    </header>

    <!-- Tabs -->
    <div class="shrink-0 flex items-center bg-[var(--wa-surface)] border-b border-[var(--wa-hairline)]">
      <button
        v-for="tb in tabs"
        :key="tb.key"
        @click="tab = tb.key"
        class="flex-1 flex items-center justify-center gap-1.5 py-3 text-xs font-bold border-b-2 transition-colors"
        :class="tab === tb.key ? 'border-[#00a884] text-[#00a884]' : 'border-transparent text-[var(--wa-meta)] hover:text-[var(--wa-text)]'"
      >
        <span>{{ tb.icon }}</span>
        <span>{{ tb.label }}</span>
      </button>
    </div>

    <div class="flex-1 min-h-0 flex flex-col">
      <!-- ══ Coach tab ══ -->
      <div v-show="tab === 'coach'" class="flex-1 min-h-0 flex flex-col">
        <div class="shrink-0 flex items-center gap-2 px-3 py-2 bg-[#00a884]/10 border-b border-[#00a884]/20">
          <span>🎓</span>
          <p class="text-xs text-[#00a884] leading-4">{{ $tl('علّم البياع هنا — ابعتله معلومات أو تعليمات وهو هيحفظها في قاعدة معرفته ويعتمد عليها مع العملاء') }}</p>
        </div>

        <div class="flex-1 overflow-y-auto px-3 py-3" ref="coachListEl">
          <div v-if="coachLoading" class="p-10 flex justify-center"><span class="wx-spinner w-7 h-7"></span></div>
          <div v-else-if="!coachMessages.length" class="pt-16 flex flex-col items-center gap-3 text-center">
            <span class="text-5xl">🤖</span>
            <p class="text-sm text-[var(--wa-meta)] leading-6">{{ $tl('أهلاً! أنا البياع 🏪') }}<br>{{ $tl('ابعتلي أي معلومة عن المنتجات أو العروض أو سياسات البيع وهحفظها عندي.') }}</p>
          </div>
          <div v-for="m in coachMessages" :key="m.id" class="mb-2 flex" :class="m.role === 'owner' ? 'justify-start flex-row-reverse' : 'justify-start'">
            <div
              class="max-w-[82%] rounded-xl px-3 py-2 text-sm leading-6 whitespace-pre-wrap"
              :class="m.role === 'owner' ? 'bg-[var(--wa-bubble-out)] rounded-tl-sm' : 'bg-[var(--wa-elev)] rounded-tr-sm'"
              dir="auto"
            >
              {{ m.content }}
              <div v-if="m.role === 'bot' && m.learned?.length" class="mt-1.5 flex items-center gap-1 px-2 py-1 rounded-lg bg-[#00a884]/15 text-[#00a884] text-[11px] font-bold w-fit">
                ✔ حفظ: {{ m.learned.map((l) => l.title).join('، ') }}
              </div>
            </div>
          </div>
        </div>

        <div class="shrink-0 flex items-end gap-2 px-3 py-2.5 bg-[var(--wa-surface)] border-t border-[var(--wa-hairline)]">
          <button
            @click="coachSend"
            :disabled="!coachInput.trim() || coachSending"
            class="w-10 h-10 rounded-full bg-[#00a884] text-[var(--wa-bg)] flex items-center justify-center shrink-0 disabled:opacity-40"
          >
            <span v-if="coachSending" class="wx-spinner w-4 h-4" style="border-top-color:#111b21;border-color:rgba(17,27,33,.3)"></span>
            <svg v-else class="w-5 h-5 -scale-x-100" fill="currentColor" viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
          </button>
          <textarea
            v-model="coachInput"
            @keydown.enter.exact.prevent="coachSend"
            rows="1"
            :placeholder="$tl('اكتب معلومة أو تعليمات للبياع…')"
            class="flex-1 rounded-xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] px-3 py-2.5 text-sm focus:outline-none focus:border-[#00a884] resize-none max-h-28"
          ></textarea>
        </div>
      </div>

      <!-- ══ Knowledge tab ══ -->
      <div v-show="tab === 'knowledge'" class="flex-1 min-h-0 flex flex-col relative">
        <div class="flex-1 overflow-y-auto px-3 py-3 pb-20">
          <div v-if="knowLoading" class="p-10 flex justify-center"><span class="wx-spinner w-7 h-7"></span></div>
          <div v-else-if="!knowItems.length" class="pt-16 flex flex-col items-center gap-3 text-center">
            <span class="text-5xl">🧠</span>
            <p class="text-sm text-[var(--wa-meta)] leading-6 max-w-sm">{{ $tl('قاعدة معرفة البياع فاضية — علّمه من تاب «تدريب البياع» أو ضيف معلومة يدوياً من الزرار تحت.') }}</p>
          </div>
          <div v-for="item in knowItems" :key="item.id" class="mb-2.5 rounded-xl bg-[var(--wa-surface)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] p-3.5 max-w-2xl">
            <div class="flex items-center gap-2">
              <span class="px-2 py-0.5 rounded-full bg-[#00a884]/15 text-[#00a884] text-[10px] font-bold">{{ kindLabel(item.kind) }}</span>
              <span class="flex-1 font-bold text-sm truncate">{{ item.title }}</span>
              <button
                @click="knowToggle(item)"
                class="w-10 h-5.5 h-6 rounded-full relative transition-colors shrink-0"
                :class="item.is_enabled ? 'bg-[#00a884]' : 'bg-[var(--wa-hairline)]'"
              >
                <span class="absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all" :class="item.is_enabled ? 'left-[18px]' : 'left-0.5'"></span>
              </button>
            </div>
            <p class="text-xs text-[var(--wa-text-sub)] leading-5 mt-1.5 line-clamp-3" dir="auto">{{ item.content }}</p>
            <div class="flex items-center gap-4 mt-2">
              <button @click="knowEdit = { ...item }" class="flex items-center gap-1 text-xs text-sky-400 hover:text-sky-300">{{ $tl('✏️ تعديل') }}</button>
              <button @click="knowRemove(item)" class="flex items-center gap-1 text-xs text-red-400 hover:text-red-300">{{ $tl('🗑 حذف') }}</button>
              <span v-if="item.source === 'coach'" class="text-[11px] text-[var(--wa-meta)]">{{ $tl('اتعلمتها من التدريب') }}</span>
            </div>
          </div>
        </div>

        <button
          @click="knowEdit = { kind: 'fact', is_enabled: true, title: '', content: '' }"
          class="absolute bottom-5 left-5 w-13 h-13 w-14 h-14 rounded-full bg-[#00a884] text-[var(--wa-bg)] text-2xl flex items-center justify-center shadow-lg hover:bg-[#02b892] transition-colors"
        >+</button>

        <!-- Edit modal -->
        <div v-if="knowEdit" class="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-4" @click.self="knowEdit = null">
          <div class="w-full max-w-lg bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-2xl shadow-2xl p-4">
            <h3 class="font-bold mb-3">{{ knowEdit.id ? 'تعديل معلومة' : 'معلومة جديدة للبياع' }}</h3>
            <input v-model="knowEdit.title" :placeholder="$tl('العنوان (مثال: سياسة الاستبدال)')" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm mb-2 focus:outline-none focus:border-[#00a884]" />
            <textarea v-model="knowEdit.content" rows="4" :placeholder="$tl('المحتوى بالتفصيل — البياع هيعتمد عليه مع العملاء')" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm focus:outline-none focus:border-[#00a884] resize-none"></textarea>
            <div class="flex flex-wrap gap-1.5 mt-3">
              <button
                v-for="k in kindKeys"
                :key="k"
                @click="knowEdit.kind = k"
                class="px-3 py-1 rounded-full text-xs font-bold transition-colors"
                :class="knowEdit.kind === k ? 'bg-[#00a884] text-[var(--wa-bg)]' : 'bg-[var(--wa-surface-alt)] text-[var(--wa-text-sub)] hover:text-white'"
              >{{ kindLabel(k) }}</button>
            </div>
            <div class="flex items-center gap-2 mt-4">
              <button @click="knowSave" :disabled="knowSaving" class="flex-1 py-2.5 rounded-xl bg-[#00a884] text-[var(--wa-bg)] font-black text-sm disabled:opacity-50">
                <span v-if="knowSaving" class="wx-spinner w-4 h-4 inline-block align-middle" style="border-top-color:#111b21;border-color:rgba(17,27,33,.3)"></span>
                <template v-else>{{ $tl('حفظ') }}</template>
              </button>
              <button @click="knowEdit = null" class="flex-1 py-2.5 rounded-xl bg-[var(--wa-surface)] text-[var(--wa-text-sub)] text-sm font-bold hover:text-[var(--wa-text)]">{{ $tl('إلغاء') }}</button>
            </div>
          </div>
        </div>
      </div>

      <!-- ══ Orders tab ══ -->
      <div v-show="tab === 'orders'" class="flex-1 min-h-0 flex flex-col">
        <div class="flex-1 overflow-y-auto px-3 py-3">
          <div v-if="ordersLoading" class="p-10 flex justify-center"><span class="wx-spinner w-7 h-7"></span></div>
          <div v-else-if="!orders.length" class="pt-16 flex flex-col items-center gap-3 text-center">
            <span class="text-5xl">🧾</span>
            <p class="text-sm text-[var(--wa-meta)]">{{ $tl('مفيش طلبات لسه — أول ما البياع يقفل بيع هتلاقيه هنا.') }}</p>
          </div>
          <div v-for="o in orders" :key="o.id" class="mb-2.5 rounded-xl bg-[var(--wa-surface)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] p-3.5 max-w-2xl">
            <div class="flex items-center justify-between gap-2">
              <span class="font-black text-sm">طلب #{{ o.id }}</span>
              <span class="px-2.5 py-1 rounded-full text-[11px] font-bold" :style="{ backgroundColor: orderMeta(o.status).bg, color: orderMeta(o.status).color }">
                {{ orderMeta(o.status).label }}
              </span>
            </div>
            <p class="text-xs text-[var(--wa-text-sub)] mt-1.5 truncate">{{ o.customer_name || 'عميل' }} — {{ o.customer_phone || (o.customer_jid || '').split('@')[0] }}</p>
            <p v-if="orderItems(o)" class="text-xs text-[var(--wa-meta)] mt-1 line-clamp-2">{{ orderItems(o) }}</p>
            <div class="flex items-center justify-between mt-2">
              <span class="text-sm font-black text-[#00a884]">{{ o.total != null ? o.total + ' ' + (o.currency || 'جنيه') : '—' }}</span>
              <span v-if="o.store_order_id" class="text-[11px] text-sky-400">متجر #{{ o.store_order_id }}</span>
            </div>
            <p v-if="o.address" class="text-[11px] text-[var(--wa-meta)] mt-1.5 line-clamp-2">📍 {{ o.address }}</p>
            <div v-if="o.status === 'pending_confirmation'" class="flex items-center gap-2 mt-2.5">
              <button @click="updateOrder(o, 'confirmed')" class="px-3 py-1.5 rounded-lg bg-emerald-600/20 text-emerald-300 text-[11px] font-bold hover:bg-emerald-600/30">{{ $tl('تأكيد') }}</button>
              <button @click="updateOrder(o, 'cancelled')" class="px-3 py-1.5 rounded-lg bg-red-600/15 text-red-300 text-[11px] font-bold hover:bg-red-600/25">{{ $tl('إلغاء') }}</button>
            </div>
          </div>
        </div>
      </div>

      <!-- ══ Settings tab ══ -->
      <div v-show="tab === 'settings'" class="flex-1 min-h-0 overflow-y-auto">
        <div v-if="!settingsLoaded" class="p-10 flex justify-center"><span class="wx-spinner w-7 h-7"></span></div>
        <div v-else class="max-w-2xl mx-auto p-4 space-y-3">
          <!-- Enable -->
          <div class="rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] p-4">
            <div class="flex items-center justify-between gap-3">
              <h3 class="font-bold text-sm">{{ $tl('تفعيل البياع') }}</h3>
              <button
                @click="form.is_enabled = !form.is_enabled"
                class="w-11 h-6 rounded-full relative transition-colors shrink-0"
                :class="form.is_enabled ? 'bg-[#00a884]' : 'bg-[var(--wa-hairline)]'"
              >
                <span class="absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all" :class="form.is_enabled ? 'left-[22px]' : 'left-0.5'"></span>
              </button>
            </div>
            <p class="text-xs text-[var(--wa-meta)] mt-1.5">{{ $tl('لما يتفعل، البياع يرد على كل رسايل العملاء على الرقم المختار — والرد التلقائي العادي بيسكتله.') }}</p>
          </div>

          <!-- Device -->
          <div class="rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] p-4">
            <h3 class="font-bold text-sm mb-2">{{ $tl('رقم الواتساب') }}</h3>
            <p v-if="!sessions.length" class="text-xs text-[var(--wa-meta)]">{{ $tl('مفيش أجهزة واتساب متصلة — وصّل جهاز الأول.') }}</p>
            <button
              v-for="s in sessions"
              :key="s.id"
              @click="form.session_id = s.id"
              class="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl mb-1.5 border transition-colors text-right"
              :class="form.session_id === s.id ? 'border-[#00a884] bg-[#00a884]/10' : 'border-[var(--wa-hairline)] bg-[var(--wa-surface)] hover:border-[var(--wa-hairline)]'"
            >
              <span class="w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0" :class="form.session_id === s.id ? 'border-[#00a884]' : 'border-[var(--wa-meta)]'">
                <span v-if="form.session_id === s.id" class="w-2 h-2 rounded-full bg-[#00a884]"></span>
              </span>
              <span class="flex-1 text-sm">{{ s.phone_number || 'جهاز #' + s.id }} {{ s.device_name ? '• ' + s.device_name : '' }}</span>
              <span class="w-2.5 h-2.5 rounded-full shrink-0" :class="s.status === 'connected' ? 'bg-green-500' : 'bg-red-500'"></span>
            </button>
          </div>

          <!-- Store connection -->
          <div class="rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] p-4">
            <h3 class="font-bold text-sm">{{ $tl('ربط متجر تريندات (SuqLive)') }}</h3>
            <p class="text-xs text-[var(--wa-meta)] mt-0.5 mb-3">{{ $tl('البياع يقرأ المنتجات والأسعار من الـ API ده — قراءة فقط، من غير أي تعديل.') }}</p>
            <label class="block text-[11px] text-[var(--wa-meta)] mb-1">{{ $tl('رابط المتجر') }}</label>
            <input v-model="form.store_base_url" dir="ltr" placeholder="https://suqlive.example.com" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm mb-2.5 focus:outline-none focus:border-[#00a884]" />
            <label class="block text-[11px] text-[var(--wa-meta)] mb-1">{{ settings?.store_api_key_set ? 'مفتاح الـ API (محفوظ — سيبه فاضي لو مش عايز تغيره)' : 'مفتاح الـ API' }}</label>
            <input v-model="form.store_api_key" dir="ltr" type="password" placeholder="sk-…" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm mb-2.5 focus:outline-none focus:border-[#00a884]" />
            <label class="block text-[11px] text-[var(--wa-meta)] mb-1">{{ $tl('مسار المنتجات') }}</label>
            <input v-model="form.store_products_path" dir="ltr" placeholder="/api/bot/products" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm mb-2.5 focus:outline-none focus:border-[#00a884]" />
            <label class="block text-[11px] text-[var(--wa-meta)] mb-1">{{ $tl('مسار إنشاء الطلب (اختياري)') }}</label>
            <input v-model="form.store_order_path" dir="ltr" placeholder="/api/bot/orders" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm mb-2.5 focus:outline-none focus:border-[#00a884]" />
            <label class="block text-[11px] text-[var(--wa-meta)] mb-1">{{ $tl('مسار تسعير الطلب (اختياري)') }}</label>
            <input v-model="form.store_quote_path" dir="ltr" placeholder="/api/bot/quote" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm mb-2.5 focus:outline-none focus:border-[#00a884]" />
            <label class="block text-[11px] text-[var(--wa-meta)] mb-1">{{ $tl('المتجر (slug)') }}</label>
            <input v-model="form.store_slug" dir="ltr" placeholder="trendat" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm mb-3 focus:outline-none focus:border-[#00a884]" />
            <button @click="testStore" :disabled="testing" class="px-4 py-2 rounded-xl bg-[#00a884]/15 text-[#00a884] text-xs font-bold hover:bg-[#00a884]/25 disabled:opacity-50">
              <span v-if="testing" class="wx-spinner w-4 h-4 inline-block align-middle"></span>
              <template v-else>{{ $tl('اختبار الاتصال بالمتجر') }}</template>
            </button>
            <p v-if="testResult" class="text-xs mt-2" dir="auto">{{ testResult }}</p>
          </div>

          <!-- Persona -->
          <div class="rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] p-4">
            <h3 class="font-bold text-sm mb-2">{{ $tl('شخصية البياع (اختياري)') }}</h3>
            <textarea v-model="form.persona" rows="3" :placeholder="$tl('تعليمات إضافية لشخصية البياع — مثال: كلم العميل بالعامية، ركّز على عروض الجملة…')" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm mb-2.5 focus:outline-none focus:border-[#00a884] resize-none"></textarea>
            <label class="block text-[11px] text-[var(--wa-meta)] mb-1">{{ $tl('موديل الذكاء الاصطناعي') }}</label>
            <input v-model="form.ai_model" dir="ltr" placeholder="google/gemini-2.5-flash" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm mb-2.5 focus:outline-none focus:border-[#00a884]" />
            <label class="block text-[11px] text-[var(--wa-meta)] mb-1">{{ $tl('العملة') }}</label>
            <input v-model="form.currency" :placeholder="$tl('جنيه')" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm focus:outline-none focus:border-[#00a884]" />
          </div>

          <button @click="saveSettings" :disabled="saving" class="w-full py-3 rounded-xl bg-[#00a884] text-[var(--wa-bg)] font-black text-sm hover:bg-[#02b892] transition-colors disabled:opacity-50">
            <span v-if="saving" class="wx-spinner w-5 h-5 inline-block align-middle" style="border-top-color:#111b21;border-color:rgba(17,27,33,.3)"></span>
            <template v-else>{{ $tl('حفظ الإعدادات') }}</template>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, nextTick, watch } from 'vue';
import crm from '@/services/crm';

const tabs = [
  { key: 'coach', label: 'تدريب البياع', icon: '💬' },
  { key: 'knowledge', label: 'المعرفة', icon: '🧠' },
  { key: 'orders', label: 'الطلبات', icon: '🧾' },
  { key: 'settings', label: 'الإعدادات', icon: '⚙️' },
];
const tab = ref('coach');

// ── shared settings state ──
const settings = ref(null);
const sessions = ref([]);
const settingsLoaded = ref(false);
const form = ref({});
const saving = ref(false);
const testing = ref(false);
const testResult = ref(null);

const KIND_LABELS = { fact: 'معلومة', faq: 'سؤال شائع', policy: 'سياسة', tactic: 'أسلوب بيع', product: 'منتج' };
const kindKeys = Object.keys(KIND_LABELS);
const kindLabel = (k) => KIND_LABELS[k] || k;

const ORDER_STATUS = {
  pending_confirmation: { label: 'بانتظار التأكيد', color: '#B45309', bg: '#FEF3C7' },
  confirmed: { label: 'مؤكد', color: '#047857', bg: '#D1FAE5' },
  submitted: { label: 'اتبعت للمتجر', color: '#1D4ED8', bg: '#DBEAFE' },
  submit_failed: { label: 'فشل إرسال المتجر', color: '#B91C1C', bg: '#FEE2E2' },
  cancelled: { label: 'ملغي', color: '#6B7280', bg: '#F3F4F6' },
};
const orderMeta = (st) => ORDER_STATUS[st] || ORDER_STATUS.pending_confirmation;

// ── coach ──
const coachMessages = ref([]);
const coachInput = ref('');
const coachSending = ref(false);
const coachLoading = ref(true);
const coachListEl = ref(null);
let nextCoachId = -1;

const scrollCoachEnd = () => nextTick(() => {
  const el = coachListEl.value;
  if (el) el.scrollTop = el.scrollHeight;
});

const coachLoad = async () => {
  try {
    const res = await crm.sellerBotCoachHistory();
    coachMessages.value = res.messages || [];
    scrollCoachEnd();
  } catch {} finally {
    coachLoading.value = false;
  }
};

const coachSend = async () => {
  const text = coachInput.value.trim();
  if (!text || coachSending.value) return;
  coachSending.value = true;
  coachInput.value = '';
  coachMessages.value = [...coachMessages.value, { id: nextCoachId--, role: 'owner', content: text, created_at: new Date().toISOString() }];
  scrollCoachEnd();
  try {
    const res = await crm.sellerBotCoachSend(text);
    coachMessages.value = [...coachMessages.value, { id: nextCoachId--, role: 'bot', content: res.reply, learned: res.learned, created_at: new Date().toISOString() }];
  } catch {
    coachMessages.value = [...coachMessages.value, { id: nextCoachId--, role: 'bot', content: 'حصل خطأ أثناء التواصل — جرب تاني.', created_at: new Date().toISOString() }];
  } finally {
    coachSending.value = false;
    scrollCoachEnd();
  }
};

// ── knowledge ──
const knowItems = ref([]);
const knowLoading = ref(true);
const knowEdit = ref(null);
const knowSaving = ref(false);

const knowLoad = async () => {
  try {
    const res = await crm.listSellerBotKnowledge({ page: 1 });
    knowItems.value = res.items?.data || [];
  } catch {} finally {
    knowLoading.value = false;
  }
};

const knowToggle = async (item) => {
  const next = !item.is_enabled;
  knowItems.value = knowItems.value.map((i) => (i.id === item.id ? { ...i, is_enabled: next } : i));
  try {
    await crm.saveSellerBotKnowledge({ id: item.id, title: item.title, content: item.content, kind: item.kind, is_enabled: next });
  } catch {
    knowLoad();
  }
};

const knowRemove = async (item) => {
  if (!confirm(`تحذف "${item.title}" من معرفة البياع؟`)) return;
  knowItems.value = knowItems.value.filter((i) => i.id !== item.id);
  try {
    await crm.deleteSellerBotKnowledge(item.id);
  } catch {
    knowLoad();
  }
};

const knowSave = async () => {
  const e = knowEdit.value;
  if (!e?.title?.trim() || !e?.content?.trim()) return;
  knowSaving.value = true;
  try {
    await crm.saveSellerBotKnowledge({
      id: e.id,
      kind: e.kind || 'fact',
      title: e.title.trim(),
      content: e.content.trim(),
      is_enabled: e.is_enabled ?? true,
    });
    knowEdit.value = null;
    knowLoad();
  } catch {
    alert('مش قادر أحفظ — جرب تاني');
  } finally {
    knowSaving.value = false;
  }
};

// ── orders ──
const orders = ref([]);
const ordersLoading = ref(true);

const ordersLoad = async () => {
  try {
    const res = await crm.listSellerBotOrders();
    orders.value = res.orders?.data || [];
  } catch {} finally {
    ordersLoading.value = false;
  }
};

const orderItems = (o) => (o.items || []).map((i) => `${i.name} ×${i.qty}`).join('، ');

const updateOrder = async (o, status) => {
  try {
    await crm.updateSellerBotOrder(o.id, { status });
    ordersLoad();
  } catch {
    alert('تحديث الطلب فشل');
  }
};

// ── settings ──
const loadSettings = async () => {
  try {
    const res = await crm.getSellerBotSettings();
    settings.value = res.settings?.[0] ?? null;
    sessions.value = res.sessions ?? [];
    form.value = settings.value
      ? { ...settings.value }
      : { session_id: sessions.value[0]?.id, store_slug: 'trendat', currency: 'جنيه' };
  } catch {} finally {
    settingsLoaded.value = true;
  }
};

const saveSettings = async () => {
  if (!form.value.session_id) {
    alert('لازم تختار رقم الواتساب اللي البياع هيشتغل عليه');
    return;
  }
  saving.value = true;
  try {
    const res = await crm.saveSellerBotSettings(form.value);
    settings.value = res.settings;
    alert('إعدادات البياع اتحفظت ✅');
  } catch {
    alert('مش قادر أحفظ الإعدادات');
  } finally {
    saving.value = false;
  }
};

const testStore = async () => {
  testing.value = true;
  testResult.value = null;
  try {
    const res = await crm.testSellerBotStore(form.value.session_id);
    testResult.value = (res.ok ? '✅ ' : '❌ ') + (res.message || '');
  } catch {
    testResult.value = '❌ فشل الاتصال';
  } finally {
    testing.value = false;
  }
};

onMounted(() => {
  loadSettings();
  coachLoad();
  knowLoad();
  ordersLoad();
});

// lazy-refresh per tab switch so data is fresh when returning
watch(tab, (t) => {
  if (t === 'knowledge') knowLoad();
  if (t === 'orders') ordersLoad();
});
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
