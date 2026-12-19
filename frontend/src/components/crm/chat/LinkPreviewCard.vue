<template>
  <a
    v-if="preview"
    :href="preview.url"
    target="_blank"
    rel="noopener noreferrer"
    class="block mt-1.5 rounded-lg overflow-hidden border-r-4 text-right transition-colors"
    :class="outgoing ? 'bg-black/15 border-[#25d366] hover:bg-black/20' : 'bg-black/20 border-[var(--wa-meta)] hover:bg-black/25'"
    @click.stop
  >
    <img v-if="preview.image" :src="preview.image" class="w-full h-28 object-cover bg-[var(--wa-hairline)]" loading="lazy" />
    <div class="px-2.5 py-2">
      <p v-if="preview.title" class="text-[13px] font-bold text-[var(--wa-text)] leading-5 line-clamp-2">{{ preview.title }}</p>
      <p v-if="preview.description" class="text-[12px] text-[var(--wa-text-sub)] leading-4 mt-0.5 line-clamp-2">{{ preview.description }}</p>
      <div class="flex items-center gap-1 mt-1.5 text-[11px] text-[var(--wa-meta)]" dir="ltr">
        <svg class="w-3 h-3 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 010 5.656l-3 3a4 4 0 01-5.656-5.656l1.5-1.5m9.486 9.486a4 4 0 005.656-5.656l-3-3a4 4 0 00-5.656 0"/></svg>
        <span class="truncate">{{ preview.domain }}</span>
      </div>
    </div>
  </a>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import crm from '@/services/crm';

const props = defineProps({
  text: { type: String, default: '' },
  outgoing: { type: Boolean, default: false },
});

const preview = ref(null);
const CACHE_KEY = 'wavixa_web_linkpreviews_v1';
const mem = new Map();
let cacheLoaded = false;

const firstUrl = (text) => {
  const m = String(text || '').match(/(https?:\/\/[^\s<>"'()]+|www\.[^\s<>"'()]+)/i);
  if (!m) return null;
  let u = m[1].replace(/[.,;:!?)\]}'"»]+$/, '');
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  return u;
};

const url = computed(() => firstUrl(props.text));
const loadCache = () => {
  if (cacheLoaded) return;
  cacheLoaded = true;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    Object.entries(raw ? JSON.parse(raw) : {}).forEach(([k, v]) => mem.set(k, v));
  } catch {}
};
const persist = () => {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries([...mem.entries()].slice(-120))));
  } catch {}
};

watch(url, async (u) => {
  preview.value = null;
  if (!u) return;
  loadCache();
  if (mem.has(u)) {
    preview.value = mem.get(u);
    return;
  }
  try {
    const res = await crm.getLinkPreview(u);
    const p = res?.preview || null;
    mem.set(u, p);
    persist();
    if (url.value === u) preview.value = p;
  } catch {}
}, { immediate: true });
</script>
