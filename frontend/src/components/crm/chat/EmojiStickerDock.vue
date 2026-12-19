<template>
  <div class="bg-[var(--wa-surface)] border border-[var(--wa-hairline)] rounded-2xl overflow-hidden">
    <!-- tab strip -->
    <div class="flex items-center gap-1 px-2 pt-2 border-b border-[rgb(var(--wa-hairline-rgb)/0.6)]">
      <button
        @click="tab = 'emoji'"
        class="flex-1 py-1.5 rounded-lg text-xs font-bold transition-colors"
        :class="tab === 'emoji' ? 'bg-[var(--wa-surface-alt)] text-[#00a884]' : 'text-[var(--wa-meta)] hover:text-[var(--wa-text)]'"
      >{{ $tl('إيموجي') }}</button>
      <button
        @click="openStickers"
        class="flex-1 py-1.5 rounded-lg text-xs font-bold transition-colors"
        :class="tab === 'stickers' ? 'bg-[var(--wa-surface-alt)] text-[#00a884]' : 'text-[var(--wa-meta)] hover:text-[var(--wa-text)]'"
      >{{ $tl('ملصقات') }}</button>
    </div>

    <!-- emoji grid -->
    <div v-if="tab === 'emoji'" class="h-60 overflow-y-auto p-2">
      <div v-for="cat in EMOJI_CATS" :key="cat.label" class="mb-1">
        <p class="text-[10px] text-[var(--wa-meta)] font-bold px-1 py-1">{{ cat.label }}</p>
        <div class="grid grid-cols-8 gap-0.5">
          <button
            v-for="e in cat.items"
            :key="e"
            @click="$emit('pick-emoji', e)"
            class="text-xl p-1 rounded-lg hover:bg-[var(--wa-surface-alt)] hover:scale-110 transition-all"
          >{{ e }}</button>
        </div>
      </div>
    </div>

    <!-- stickers grid -->
    <div v-else class="h-60 overflow-y-auto p-2" @contextmenu.prevent>
      <div v-if="loading" class="h-full flex flex-col items-center justify-center gap-2 text-xs text-[var(--wa-meta)]">
        <span class="dk-spinner w-5 h-5"></span>
        {{ $tl('جاري تحميل الملصقات…') }}
      </div>
      <div v-else-if="!stickers.length" class="h-full flex flex-col items-center justify-center gap-2 text-center px-6">
        <span class="text-3xl">✨</span>
        <p class="text-xs text-[var(--wa-meta)] leading-5">{{ $tl('مفيش ملصقات لسه — الملصقات اللي بتتبعت في المحادثات بتتجمع هنا تلقائياً، وتقدر تحفظ أي ملصق يوصلك من قائمة الرسالة.') }}</p>
      </div>
      <div v-else class="grid grid-cols-4 gap-1.5">
        <button
          v-for="st in stickers"
          :key="st.id"
          @click="pick(st)"
          @contextmenu.prevent="removeSticker(st)"
          class="relative aspect-square rounded-xl hover:bg-[var(--wa-surface-alt)] p-1.5 transition-colors group"
          :title="st.favorite ? 'مفضل — كليك يمين للإزالة' : 'كليك يمين للإزالة'"
        >
          <img :src="resolveUrl(st.media_url)" class="w-full h-full object-contain" loading="lazy" />
          <span v-if="st.favorite" class="absolute top-0.5 left-0.5 text-[10px] text-amber-400">★</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref } from 'vue';
import crm from '@/services/crm';

const emit = defineEmits(['pick-emoji', 'pick-sticker']);

const tab = ref('emoji');
const stickers = ref([]);
const loading = ref(false);
let loadedOnce = false;
let syncRetries = 3;
let syncTimer = null;

const EMOJI_CATS = [
  {
    label: 'وجوه',
    items: ['😀','😃','😄','😁','😆','😅','🤣','😂','🙂','😉','😊','😇','🥰','😍','🤩','😘','😋','😛','😜','🤪','😝','🤑','🤗','🤔','🤐','🤨','😐','😑','😶','😏','😒','🙄','😬','🤥','😌','😔','😪','🤤','😴','😷','🤒','🤕','🤢','🤮','🥵','🥶','🥴','😵','🤯','🤠','🥳','🥸','😎','🤓','🧐','😕','😟','🙁','😮','😯','😲','😳','🥺','😦','😧','😨','😰','😥','😢','😭','😱','😖','😣','😞','😓','😩','😫','🥱','😤','😡','😠','🤬','😈','👿','💀','💩','🤡','👹','👺','👻','👽','🤖'],
  },
  {
    label: 'قلوب ورموز',
    items: ['❤️','🧡','💛','💚','💙','💜','🖤','🤍','🤎','💔','❣️','💕','💞','💓','💗','💖','💘','💝','💟','💋','💯','💥','💫','💦','🔥','✨','🌟','⭐','🎉','🎊','🎈','🎁','🏆','🥇','🎯','🎵','🎶','🔔','✅','❌','⚠️','📌','📍','🕐','📷','🎥','📞','💡','🔒','🔑'],
  },
  {
    label: 'إيدين وأشخاص',
    items: ['👋','🤚','🖐️','✋','🖖','👌','🤌','🤏','✌️','🤞','🤟','🤘','🤙','👈','👉','👆','👇','☝️','👍','👎','✊','👊','🤛','🤜','👏','🙌','👐','🤲','🤝','🙏','💪','✍️','👀','👁️','🧠','🗣️','👶','🧒','👦','👧','🧑','👨','👩','🧓','👴','👵','💁','🙋','🙆','🙅','🤦','🤷','💆','💇','🚶','🏃','🕺','💃','👯'],
  },
  {
    label: 'طبيعة وأكل',
    items: ['🌹','🌺','🌸','🌼','🌻','🌙','☀️','⭐','🌈','☁️','⛅','🌧️','❄️','⚡','🌊','🔥','🍎','🍊','🍋','🍉','🍇','🍓','🍒','🍑','🥭','🍍','🥥','🥝','🍅','🥑','🍆','🌶️','🌽','🍕','🍔','🍟','🌭','🍿','🧂','🥓','🥚','🍳','🧇','🥞','🧈','🍞','🥐','☕','🍵','🧃','🥤','🍰','🎂','🍫','🍬','🍭','🍦'],
  },
];

const resolveUrl = (u) => {
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  return u;
};

const refresh = async () => {
  if (loading.value) return;
  loading.value = true;
  try {
    const res = await crm.getStickers();
    if (res?.success && Array.isArray(res.stickers)) {
      stickers.value = res.stickers;
      // A phone-side sticker pull may be in flight — re-poll a few times so
      // the fresh collection materializes without reopening the panel.
      if (res.syncing && syncRetries > 0) {
        syncRetries -= 1;
        clearTimeout(syncTimer);
        syncTimer = setTimeout(() => { loading.value = false; refresh(); }, 8000);
        return;
      }
    }
  } catch {} finally {
    loading.value = false;
  }
};

const openStickers = () => {
  tab.value = 'stickers';
  if (!loadedOnce) {
    loadedOnce = true;
    syncRetries = 3;
    refresh();
  }
};

const pick = (st) => {
  emit('pick-sticker', st);
  // recents re-rank server-side via last_used_at — bump locally for instant feedback
  stickers.value = [st, ...stickers.value.filter((x) => x.id !== st.id)];
};

const removeSticker = (st) => {
  if (!confirm('إزالة هذا الملصق من المجموعة؟')) return;
  stickers.value = stickers.value.filter((x) => x.id !== st.id);
  crm.deleteSticker(st.id).catch(() => {});
};
</script>

<style scoped>
.dk-spinner {
  display: inline-block;
  border: 2.5px solid rgba(0, 168, 132, 0.25);
  border-top-color: #00a884;
  border-radius: 50%;
  animation: dk-rotate 0.8s linear infinite;
}
@keyframes dk-rotate { to { transform: rotate(360deg); } }
</style>
