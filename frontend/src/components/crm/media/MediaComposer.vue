<template>
  <div class="fixed inset-0 z-[100] bg-black flex flex-col select-none" @keydown="onKey" tabindex="-1" ref="rootEl">
    <!-- Top bar -->
    <div class="shrink-0 flex items-center justify-between px-4 py-2.5 bg-black/70 z-20">
      <button @click="$emit('close')" class="w-10 h-10 rounded-full hover:bg-white/10 text-[var(--wa-text)] flex items-center justify-center">
        <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
      </button>
      <span class="text-[var(--wa-text)]/90 text-sm font-bold truncate max-w-[50vw]">{{ recipientName ? 'إرسال إلى ' + recipientName : 'معاينة وتعديل' }}</span>
      <div class="flex items-center gap-1">
        <!-- image tools -->
        <template v-if="type === 'image'">
          <button @click="toggleMode('crop')" class="tool-btn" :class="toolCls('crop')" :title="$tl('قص')">
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M7 3v14a2 2 0 002 2h12M3 7h14a2 2 0 012 2v12"/></svg>
          </button>
          <button @click="rotateLeft" class="tool-btn text-[var(--wa-text)]/80 hover:text-[var(--wa-text)] hover:bg-white/10" :title="$tl('تدوير')">
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M3 12a9 9 0 109-9m-9 0v5m0-5h5"/></svg>
          </button>
          <button @click="toggleMode('draw')" class="tool-btn" :class="toolCls('draw')" :title="$tl('رسم')">
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 19.036 3 21l1.964-3.5L18.768 3.732z"/></svg>
          </button>
          <button @click="openTextEditor()" class="tool-btn text-[var(--wa-text)]/80 hover:text-[var(--wa-text)] hover:bg-white/10 font-black" :title="$tl('نص')">T</button>
          <button @click="toggleMode('emoji')" class="tool-btn" :class="toolCls('emoji')" :title="$tl('إيموجي')">
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M14.828 14.828a4 4 0 01-5.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
          </button>
        </template>
        <!-- video tools -->
        <template v-else>
          <button @click="videoMute = !videoMute" class="tool-btn" :class="videoMute ? 'bg-red-500/30 text-red-300' : 'text-white/80 hover:text-white hover:bg-white/10'" :title="videoMute ? 'الصوت مكتوم' : 'كتم الصوت'">
            <svg v-if="!videoMute" class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M11 5L6 9H2v6h4l5 4V5z"/></svg>
            <svg v-else class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5L6 9H2v6h4l5 4V5zM23 9l-6 6m0-6l6 6"/></svg>
          </button>
        </template>
      </div>
    </div>

    <!-- Stage -->
    <div class="flex-1 min-h-0 flex items-center justify-center relative overflow-hidden" ref="stageWrap">
      <div v-if="!ready" class="text-[var(--wa-text)]/60 text-sm">{{ $tl('جاري تجهيز المعاينة…') }}</div>

      <!-- ═══ IMAGE stage ═══ -->
      <div v-else-if="type === 'image'" class="relative" :style="{ width: disp.w + 'px', height: disp.h + 'px' }">
        <img :src="mode === 'crop' ? rotatedUrl : viewUrl" class="w-full h-full block pointer-events-none" draggable="false" />

        <!-- crop overlay -->
        <template v-if="mode === 'crop'">
          <!-- dark mask: 4 rects around the crop -->
          <div class="absolute bg-black/60 pointer-events-none" :style="maskStyle('top')"></div>
          <div class="absolute bg-black/60 pointer-events-none" :style="maskStyle('bottom')"></div>
          <div class="absolute bg-black/60 pointer-events-none" :style="maskStyle('left')"></div>
          <div class="absolute bg-black/60 pointer-events-none" :style="maskStyle('right')"></div>
          <!-- crop rect -->
          <div
            class="absolute border-2 border-white/90 cursor-move touch-none"
            :style="cropRectStyle"
            @pointerdown="cropDragStart($event, 'move')"
          >
            <!-- grid thirds -->
            <div class="absolute inset-0 pointer-events-none opacity-40">
              <div class="absolute inset-y-0 left-1/3 w-px bg-white"></div>
              <div class="absolute inset-y-0 left-2/3 w-px bg-white"></div>
              <div class="absolute inset-x-0 top-1/3 h-px bg-white"></div>
              <div class="absolute inset-x-0 top-2/3 h-px bg-white"></div>
            </div>
            <div v-for="hnd in ['nw','ne','sw','se']" :key="hnd"
              class="absolute w-5 h-5 border-white -m-2.5 touch-none"
              :class="{
                'top-0 left-0 border-t-4 border-l-4 cursor-nwse-resize': hnd === 'nw',
                'top-0 right-0 border-t-4 border-r-4 cursor-nesw-resize': hnd === 'ne',
                'bottom-0 left-0 border-b-4 border-l-4 cursor-nesw-resize': hnd === 'sw',
                'bottom-0 right-0 border-b-4 border-r-4 cursor-nwse-resize': hnd === 'se',
              }"
              @pointerdown.stop="cropDragStart($event, hnd)"
            ></div>
          </div>
        </template>

        <!-- strokes canvas (always rendered; interactive only in draw mode) -->
        <canvas
          v-show="mode !== 'crop'"
          ref="drawCanvas"
          class="absolute inset-0 w-full h-full"
          :class="mode === 'draw' ? 'cursor-crosshair touch-none' : 'pointer-events-none'"
          @pointerdown="drawStart"
          @pointermove="drawMove"
          @pointerup="drawEnd"
          @pointerleave="drawEnd"
        ></canvas>

        <!-- text overlays -->
        <template v-if="mode !== 'crop'">
          <div
            v-for="t in spec.texts"
            :key="t.id"
            class="absolute cursor-move touch-none whitespace-pre-wrap text-center leading-tight px-2 py-1 rounded-lg"
            :class="{ 'ring-2 ring-[#00a884]': editingTextId === t.id }"
            :style="textItemStyle(t)"
            @pointerdown="dragItemStart($event, 'text', t.id)"
            @dblclick="openTextEditor(t)"
          >{{ t.text }}</div>

          <!-- emoji stickers -->
          <div
            v-for="e in spec.emojis"
            :key="e.id"
            class="absolute cursor-move touch-none"
            :class="{ 'ring-2 ring-[#00a884] rounded-lg': selectedEmojiId === e.id }"
            :style="emojiItemStyle(e)"
            @pointerdown="dragItemStart($event, 'emoji', e.id)"
          >{{ e.emoji }}</div>
        </template>

        <!-- trash zone while dragging a sticker/text -->
        <div v-if="dragging" class="absolute top-2 left-1/2 -translate-x-1/2 w-14 h-14 rounded-full flex items-center justify-center transition-all z-30"
          :class="dragOverTrash ? 'bg-red-500 scale-110' : 'bg-black/60'"
        >
          <svg class="w-6 h-6 text-[var(--wa-text)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
        </div>
      </div>

      <!-- ═══ VIDEO stage ═══ -->
      <div v-else class="relative flex flex-col items-center max-w-full max-h-full">
        <video
          ref="videoEl"
          :src="videoUrl"
          class="max-h-[52vh] max-w-[86vw] rounded-lg"
          :muted="videoMute"
          playsinline
          @click="togglePlay"
          @loadedmetadata="onVideoMeta"
          @timeupdate="onVideoTime"
        ></video>
        <button @click="togglePlay" class="absolute inset-0 m-auto w-16 h-16 rounded-full bg-black/50 text-white flex items-center justify-center pointer-events-none" v-if="!videoPlaying">
          <svg class="w-8 h-8 translate-x-0.5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
        </button>
      </div>
    </div>

    <!-- Crop toolbar (aspect presets + confirm) -->
    <div v-if="mode === 'crop'" class="shrink-0 bg-black/80 border-t border-white/10 px-4 py-2.5 flex items-center justify-center gap-2 z-20">
      <button v-for="asp in aspectOpts" :key="asp.label" @click="setAspect(asp)"
        class="px-3 py-1.5 rounded-full text-xs font-bold transition-colors"
        :class="aspectLabel === asp.label ? 'bg-[#00a884] text-[var(--wa-bg)]' : 'bg-white/10 text-white/80 hover:bg-white/20'"
      >{{ asp.label }}</button>
      <span class="w-px h-5 bg-white/20 mx-1"></span>
      <button @click="resetCrop" class="px-3 py-1.5 rounded-full bg-white/10 text-[var(--wa-text)]/80 text-xs font-bold hover:bg-white/20">{{ $tl('إعادة') }}</button>
      <button @click="confirmCrop" class="px-5 py-1.5 rounded-full bg-[#00a884] text-[var(--wa-bg)] text-xs font-black">{{ $tl('تم ✓') }}</button>
    </div>

    <!-- Draw toolbar -->
    <div v-if="mode === 'draw'" class="shrink-0 bg-black/80 border-t border-white/10 px-4 py-2.5 flex items-center justify-center gap-2.5 z-20">
      <button v-for="c in PALETTE" :key="c" @click="drawColor = c"
        class="w-7 h-7 rounded-full border-2 transition-transform"
        :class="drawColor === c ? 'border-white scale-110' : 'border-transparent'"
        :style="{ backgroundColor: c }"
      ></button>
      <span class="w-px h-5 bg-white/20 mx-1"></span>
      <button v-for="b in BRUSHES" :key="b.ratio" @click="drawWidth = b.ratio"
        class="w-8 h-8 rounded-full flex items-center justify-center transition-colors"
        :class="drawWidth === b.ratio ? 'bg-white/25' : 'hover:bg-white/10'"
        :title="b.label"
      >
        <span class="rounded-full bg-white" :style="{ width: b.dot + 'px', height: b.dot + 'px' }"></span>
      </button>
      <span class="w-px h-5 bg-white/20 mx-1"></span>
      <button @click="undoStroke" :disabled="!spec.strokes.length" class="px-3 py-1.5 rounded-full bg-white/10 text-[var(--wa-text)]/80 text-xs font-bold hover:bg-white/20 disabled:opacity-40">{{ $tl('تراجع') }}</button>
      <button @click="mode = 'none'" class="px-4 py-1.5 rounded-full bg-[#00a884] text-[var(--wa-bg)] text-xs font-black">{{ $tl('تم ✓') }}</button>
    </div>

    <!-- Emoji picker panel -->
    <div v-if="mode === 'emoji'" class="shrink-0 bg-[var(--wa-bg)] border-t border-white/10 z-20 max-h-56 overflow-y-auto">
      <div class="grid grid-cols-8 sm:grid-cols-10 gap-0.5 p-2">
        <button v-for="em in EMOJIS" :key="em" @click="addEmoji(em)" class="text-2xl p-1.5 rounded-lg hover:bg-white/10 transition-colors">{{ em }}</button>
      </div>
    </div>

    <!-- selected sticker toolbar -->
    <div v-if="selectedEmoji && mode !== 'crop'" class="absolute bottom-40 left-1/2 -translate-x-1/2 flex items-center gap-1.5 bg-black/70 rounded-full px-2 py-1.5 z-30">
      <button @click="resizeEmoji(-0.03)" class="w-8 h-8 rounded-full bg-white/10 text-[var(--wa-text)] font-black hover:bg-white/20">−</button>
      <button @click="resizeEmoji(0.03)" class="w-8 h-8 rounded-full bg-white/10 text-[var(--wa-text)] font-black hover:bg-white/20">+</button>
      <button @click="rotateEmoji(Math.PI / 8)" class="w-8 h-8 rounded-full bg-white/10 text-[var(--wa-text)] hover:bg-white/20">⟳</button>
      <button @click="deleteEmoji(selectedEmojiId)" class="w-8 h-8 rounded-full bg-red-500/30 text-red-300 hover:bg-red-500/50">🗑</button>
    </div>

    <!-- text editor overlay -->
    <div v-if="textEditor.open" class="absolute inset-0 z-40 bg-black/85 flex flex-col items-center justify-center gap-5 px-6">
      <input
        ref="textInputEl"
        v-model="textEditor.text"
        :placeholder="$tl('اكتب نصاً…')"
        class="bg-transparent text-center text-3xl font-bold focus:outline-none max-w-full px-4 py-2 rounded-xl"
        :style="{ color: textEditor.color, backgroundColor: textBgPreview, caretColor: '#fff' }"
        dir="auto"
        @keydown.enter="confirmTextEditor"
        @keydown.escape="textEditor.open = false"
      />
      <div class="flex items-center gap-2.5">
        <button v-for="c in PALETTE" :key="c" @click="textEditor.color = c"
          class="w-8 h-8 rounded-full border-2 transition-transform"
          :class="textEditor.color === c ? 'border-white scale-110' : 'border-transparent'"
          :style="{ backgroundColor: c }"
        ></button>
      </div>
      <button @click="cycleTextBg" class="px-4 py-2 rounded-full bg-white/10 text-[var(--wa-text)] text-xs font-bold hover:bg-white/20">
        الخلفية: {{ { none: 'بدون', dark: 'داكنة شفافة', solid: 'مصمتة' }[textEditor.bgStyle] }}
      </button>
      <div class="flex items-center gap-3">
        <button @click="confirmTextEditor" :disabled="!textEditor.text.trim()" class="px-6 py-2.5 rounded-full bg-[#00a884] text-[var(--wa-bg)] font-black text-sm disabled:opacity-40">{{ $tl('تم ✓') }}</button>
        <button v-if="editingTextId" @click="deleteTextItem" class="px-5 py-2.5 rounded-full bg-red-500/25 text-red-300 font-bold text-sm">{{ $tl('حذف') }}</button>
        <button @click="textEditor.open = false" class="px-5 py-2.5 rounded-full bg-white/10 text-[var(--wa-text)] text-sm">{{ $tl('إلغاء') }}</button>
      </div>
    </div>

    <!-- video trim bar -->
    <div v-if="type === 'video' && videoDur > 0" class="shrink-0 bg-black/80 border-t border-white/10 px-4 pt-2 pb-1 z-20" dir="ltr">
      <div class="relative h-12 rounded-lg overflow-hidden bg-[var(--wa-bg)] select-none" ref="trimBarEl" @pointerdown="trimBarDown">
        <div class="absolute inset-0 flex">
          <img v-for="(th, i) in videoThumbs" :key="i" :src="th" class="flex-1 h-full object-cover pointer-events-none" draggable="false" />
        </div>
        <!-- dimmed outside regions -->
        <div class="absolute inset-y-0 left-0 bg-black/70 pointer-events-none" :style="{ width: (trimStart / videoDur * 100) + '%' }"></div>
        <div class="absolute inset-y-0 right-0 bg-black/70 pointer-events-none" :style="{ width: (100 - trimEnd / videoDur * 100) + '%' }"></div>
        <!-- selection border -->
        <div class="absolute inset-y-0 border-y-2 border-white/70 pointer-events-none"
          :style="{ left: (trimStart / videoDur * 100) + '%', width: ((trimEnd - trimStart) / videoDur * 100) + '%' }"></div>
        <!-- handles -->
        <div class="absolute inset-y-0 w-4 bg-white rounded-l-md cursor-ew-resize touch-none flex items-center justify-center"
          :style="{ left: 'calc(' + (trimStart / videoDur * 100) + '% - 8px)' }"
          @pointerdown.stop="trimHandleDown($event, 'start')"
        ><span class="w-0.5 h-5 bg-black/40 rounded"></span></div>
        <div class="absolute inset-y-0 w-4 bg-white rounded-r-md cursor-ew-resize touch-none flex items-center justify-center"
          :style="{ left: 'calc(' + (trimEnd / videoDur * 100) + '% - 8px)' }"
          @pointerdown.stop="trimHandleDown($event, 'end')"
        ><span class="w-0.5 h-5 bg-black/40 rounded"></span></div>
        <!-- playhead -->
        <div class="absolute inset-y-0 w-0.5 bg-red-500 pointer-events-none" :style="{ left: (playPos / videoDur * 100) + '%' }"></div>
      </div>
      <div class="flex items-center justify-between text-[11px] text-[var(--wa-text)]/60 mt-1 px-0.5">
        <span>من {{ fmtSec(trimStart) }} إلى {{ fmtSec(trimEnd) }}</span>
        <span>المدة: {{ fmtSec(trimEnd - trimStart) }}</span>
      </div>
    </div>

    <!-- footer: extras slot + caption + HD + send -->
    <div class="shrink-0 bg-black/85 border-t border-white/10 px-4 pt-2 pb-3.5 space-y-2 z-20">
      <slot name="footer-extras"></slot>
      <div class="flex items-end gap-2.5">
        <!-- HD pill -->
        <button
          @click="hd = !hd"
          class="shrink-0 px-3 h-10 rounded-full border-2 text-xs font-black transition-colors"
          :class="hd ? 'border-[#00a884] text-[#00a884] bg-[#00a884]/10' : 'border-white/30 text-white/50'"
          :title="$tl('جودة HD — الأصلية بدون ضغط')"
        >HD</button>
        <input
          v-model="caption"
          :placeholder="$tl('اكتب تعليقاً…')"
          class="flex-1 rounded-full bg-[var(--wa-elev)] border border-[var(--wa-hairline)] px-4 py-2.5 text-sm text-[var(--wa-text)] placeholder-white/40 focus:outline-none focus:border-[#00a884]"
          dir="auto"
          @keydown.enter="doSend"
        />
        <button @click="doSend" :disabled="sending" class="w-12 h-12 rounded-full bg-[#00a884] text-[var(--wa-bg)] flex items-center justify-center shrink-0 hover:bg-[#02b892] transition-colors disabled:opacity-50">
          <span v-if="sending" class="mcspinner w-5 h-5" style="border-top-color:#111b21;border-color:rgba(17,27,33,.3)"></span>
          <svg v-else class="w-6 h-6 -scale-x-100" fill="currentColor" viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue';

const props = defineProps({
  file: { type: File, required: true },
  type: { type: String, default: 'image' }, // 'image' | 'video'
  recipientName: { type: String, default: '' },
  captionSeed: { type: String, default: '' },
});
const emit = defineEmits(['close', 'send']);

const PALETTE = ['#FFFFFF', '#00A884', '#EF4444', '#F59E0B', '#3B82F6', '#EC4899', '#A855F7', 'var(--wa-bg)'];
const BRUSHES = [
  { label: 'رفيع', ratio: 0.008, dot: 6 },
  { label: 'متوسط', ratio: 0.015, dot: 10 },
  { label: 'عريض', ratio: 0.026, dot: 15 },
];
const EMOJIS = [
  '😀','😂','🤣','😊','😍','🥰','😘','😎','🤩','🥳','😅','😉','🙂','😇','🤗','🤔',
  '😴','😷','🤯','🥺','😢','😭','😤','😡','🤬','😱','😨','😬','🙄','😏','😴','🤐',
  '❤️','🧡','💛','💚','💙','💜','🖤','🤍','💔','💕','💖','💝','💯','💥','💫','🔥',
  '✨','🌟','⭐','🎉','🎊','🎈','🎁','👍','👎','👏','🙌','🙏','💪','🤝','👋','✌️',
  '🤞','👌','🤌','👀','🧠','💋','🌹','🌙','☀️','⭐','⚡','🎵','🎶','📌','📍','✅',
];

const aspectOpts = [
  { label: 'حر', ratio: null },
  { label: '1:1', ratio: 1 },
  { label: '4:3', ratio: 4 / 3 },
  { label: '16:9', ratio: 16 / 9 },
  { label: '3:4', ratio: 3 / 4 },
  { label: '9:16', ratio: 9 / 16 },
];

// ── shared state ───────────────────────────────────────────────────────
const ready = ref(false);
const mode = ref('none'); // none | crop | draw | emoji
const caption = ref(props.captionSeed || '');
const hd = ref(true);
const sending = ref(false);
const rootEl = ref(null);
const stageWrap = ref(null);

// edit spec — all coords normalized 0..1 in FINAL (post-rotation post-crop) space
const spec = ref({
  rotation: 0,
  crop: { x: 0, y: 0, w: 1, h: 1 },
  strokes: [],
  texts: [],
  emojis: [],
});

// ── image pipeline ─────────────────────────────────────────────────────
const imgEl = ref(null);       // original decoded image
const rotatedUrl = ref('');    // rotation applied, full frame
const viewUrl = ref('');       // rotation + crop applied (what the user sees)
const rotNat = ref({ w: 0, h: 0 });  // rotated full dims (working res)
const viewNat = ref({ w: 0, h: 0 }); // cropped view dims
const disp = ref({ w: 0, h: 0 });    // css px display dims
let rotCanvas = null;

const WORK_MAX = 1600;

const loadImage = () => new Promise((resolve) => {
  const url = URL.createObjectURL(props.file);
  const im = new Image();
  im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
  im.onerror = () => resolve(null);
  im.src = url;
});

const renderRotated = () => {
  const im = imgEl.value;
  if (!im) return;
  const rot = ((spec.value.rotation % 360) + 360) % 360;
  const scale = Math.min(1, WORK_MAX / Math.max(im.naturalWidth, im.naturalHeight));
  const sw = Math.round(im.naturalWidth * scale);
  const sh = Math.round(im.naturalHeight * scale);
  const quarter = rot === 90 || rot === 270;
  const dw = quarter ? sh : sw;
  const dh = quarter ? sw : sh;
  rotCanvas = document.createElement('canvas');
  rotCanvas.width = dw;
  rotCanvas.height = dh;
  const ctx = rotCanvas.getContext('2d');
  ctx.save();
  ctx.translate(dw / 2, dh / 2);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(im, -sw / 2, -sh / 2, sw, sh);
  ctx.restore();
  rotNat.value = { w: dw, h: dh };
  rotatedUrl.value = rotCanvas.toDataURL('image/jpeg', 0.92);
};

const renderView = () => {
  if (!rotCanvas) return;
  const c = normCrop(spec.value.crop);
  const sx = Math.round(c.x * rotCanvas.width);
  const sy = Math.round(c.y * rotCanvas.height);
  const sw = Math.max(8, Math.round(c.w * rotCanvas.width));
  const sh = Math.max(8, Math.round(c.h * rotCanvas.height));
  const vc = document.createElement('canvas');
  vc.width = sw;
  vc.height = sh;
  vc.getContext('2d').drawImage(rotCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
  viewNat.value = { w: sw, h: sh };
  viewUrl.value = vc.toDataURL('image/jpeg', 0.92);
  computeDisp();
  nextTick(redrawStrokes);
};

const computeDisp = () => {
  const maxW = Math.min(window.innerWidth * 0.86, 900);
  const maxH = window.innerHeight * 0.52;
  const nat = mode.value === 'crop' ? rotNat.value : viewNat.value;
  if (!nat.w) return;
  const s = Math.min(maxW / nat.w, maxH / nat.h);
  disp.value = { w: Math.round(nat.w * s), h: Math.round(nat.h * s) };
};

const normCrop = (c) => {
  const x = Math.max(0, Math.min(0.95, c.x));
  const y = Math.max(0, Math.min(0.95, c.y));
  return {
    x, y,
    w: Math.max(0.05, Math.min(1 - x, c.w)),
    h: Math.max(0.05, Math.min(1 - y, c.h)),
  };
};

// ── crop mode ──────────────────────────────────────────────────────────
const cropDraft = ref({ x: 0, y: 0, w: 1, h: 1 });
const aspectLabel = ref('حر');
const aspectRatio = ref(null);

const cropRectStyle = computed(() => ({
  left: cropDraft.value.x * 100 + '%',
  top: cropDraft.value.y * 100 + '%',
  width: cropDraft.value.w * 100 + '%',
  height: cropDraft.value.h * 100 + '%',
}));

const maskStyle = (side) => {
  const c = cropDraft.value;
  if (side === 'top') return { left: 0, top: 0, width: '100%', height: c.y * 100 + '%' };
  if (side === 'bottom') return { left: 0, top: (c.y + c.h) * 100 + '%', width: '100%', height: (1 - c.y - c.h) * 100 + '%' };
  if (side === 'left') return { left: 0, top: c.y * 100 + '%', width: c.x * 100 + '%', height: c.h * 100 + '%' };
  return { left: (c.x + c.w) * 100 + '%', top: c.y * 100 + '%', width: (1 - c.x - c.w) * 100 + '%', height: c.h * 100 + '%' };
};

let cropDrag = null;
const cropDragStart = (ev, kind) => {
  ev.preventDefault();
  ev.target.setPointerCapture?.(ev.pointerId);
  cropDrag = { kind, sx: ev.clientX, sy: ev.clientY, orig: { ...cropDraft.value } };
  const move = (e) => cropDragMove(e);
  const up = () => {
    cropDrag = null;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
};

const cropDragMove = (ev) => {
  if (!cropDrag) return;
  const dw = disp.value.w || 1;
  const dh = disp.value.h || 1;
  const dx = (ev.clientX - cropDrag.sx) / dw;
  const dy = (ev.clientY - cropDrag.sy) / dh;
  const o = cropDrag.orig;
  let { x, y, w, h } = o;
  const minW = 0.08, minH = 0.08;

  if (cropDrag.kind === 'move') {
    x = Math.max(0, Math.min(1 - w, o.x + dx));
    y = Math.max(0, Math.min(1 - h, o.y + dy));
  } else {
    // RTL page — screen x still grows rightward; handles are visual corners.
    if (cropDrag.kind.includes('e')) w = Math.max(minW, Math.min(1 - x, o.w + dx));
    if (cropDrag.kind.includes('s')) h = Math.max(minH, Math.min(1 - y, o.h + dy));
    if (cropDrag.kind.includes('w')) {
      const nx = Math.max(0, Math.min(o.x + o.w - minW, o.x + dx));
      w = o.w + (o.x - nx);
      x = nx;
    }
    if (cropDrag.kind.includes('n')) {
      const ny = Math.max(0, Math.min(o.y + o.h - minH, o.y + dy));
      h = o.h + (o.y - ny);
      y = ny;
    }
    // aspect lock — driven by width when both change
    if (aspectRatio.value) {
      const imgAspect = (rotNat.value.w || 1) / (rotNat.value.h || 1);
      // h in normalized units that yields the visual ratio: (w*dispW)/(h*dispH)=ratio
      const targetH = (w * disp.value.w) / (disp.value.h * aspectRatio.value);
      h = Math.max(minH, Math.min(1 - y, targetH));
    }
  }
  cropDraft.value = { x, y, w, h };
};

const setAspect = (asp) => {
  aspectLabel.value = asp.label;
  aspectRatio.value = asp.ratio;
  if (!asp.ratio) return;
  // recenter with the aspect
  const imgW = disp.value.w || 1;
  const imgH = disp.value.h || 1;
  let w = 0.8;
  let h = (w * imgW) / (imgH * asp.ratio);
  if (h > 0.9) {
    h = 0.9;
    w = (h * imgH * asp.ratio) / imgW;
  }
  cropDraft.value = { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
};

const resetCrop = () => {
  cropDraft.value = { x: 0, y: 0, w: 1, h: 1 };
  aspectLabel.value = 'حر';
  aspectRatio.value = null;
};

const confirmCrop = () => {
  spec.value.crop = normCrop(cropDraft.value);
  mode.value = 'none';
  renderView();
};

const rotateLeft = () => {
  spec.value.rotation = (((spec.value.rotation - 90) % 360) + 360) % 360;
  // crop lives in rotated space — rotating under it invalidates it
  spec.value.crop = { x: 0, y: 0, w: 1, h: 1 };
  cropDraft.value = { x: 0, y: 0, w: 1, h: 1 };
  renderRotated();
  renderView();
};

// ── draw mode ──────────────────────────────────────────────────────────
const drawCanvas = ref(null);
const drawColor = ref('#EF4444');
const drawWidth = ref(0.015);
let activeStroke = null;

const canvasCtx = () => drawCanvas.value?.getContext('2d');

const sizeCanvas = () => {
  const c = drawCanvas.value;
  if (!c) return;
  c.width = disp.value.w;
  c.height = disp.value.h;
};

const redrawStrokes = () => {
  const c = drawCanvas.value;
  if (!c) return;
  sizeCanvas();
  const ctx = canvasCtx();
  ctx.clearRect(0, 0, c.width, c.height);
  const minDim = Math.min(c.width, c.height);
  for (const st of spec.value.strokes) {
    ctx.strokeStyle = st.color;
    ctx.fillStyle = st.color;
    ctx.lineWidth = Math.max(2, st.widthRatio * minDim);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (st.points.length === 1) {
      ctx.beginPath();
      ctx.arc(st.points[0][0] * c.width, st.points[0][1] * c.height, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      st.points.forEach(([nx, ny], i) => {
        if (i === 0) ctx.moveTo(nx * c.width, ny * c.height);
        else ctx.lineTo(nx * c.width, ny * c.height);
      });
      ctx.stroke();
    }
  }
};

const strokePos = (ev) => {
  const rect = drawCanvas.value.getBoundingClientRect();
  return [
    Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)),
    Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)),
  ];
};

const drawStart = (ev) => {
  if (mode.value !== 'draw') return;
  ev.preventDefault();
  drawCanvas.value.setPointerCapture?.(ev.pointerId);
  const pt = strokePos(ev);
  activeStroke = { color: drawColor.value, widthRatio: drawWidth.value, points: [pt] };
  spec.value.strokes.push(activeStroke);
};
const drawMove = (ev) => {
  if (!activeStroke || mode.value !== 'draw') return;
  const pt = strokePos(ev);
  const pts = activeStroke.points;
  const last = pts[pts.length - 1];
  // thin out points — the spec travels to the server as JSON
  if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) > 0.004) {
    pts.push(pt);
    redrawStrokes();
  }
};
const drawEnd = () => {
  if (activeStroke && activeStroke.points.length > 400) {
    // cap stroke complexity for the JSON payload
    const pts = activeStroke.points;
    activeStroke.points = pts.filter((_, i) => i % 2 === 0);
  }
  activeStroke = null;
};
const undoStroke = () => {
  spec.value.strokes.pop();
  redrawStrokes();
};

// ── text overlays ──────────────────────────────────────────────────────
let uid = 1;
const textEditor = ref({ open: false, text: '', color: '#FFFFFF', bgStyle: 'dark' });
const editingTextId = ref(null);
const textInputEl = ref(null);

const textBgPreview = computed(() => {
  if (textEditor.value.bgStyle === 'none') return 'transparent';
  if (textEditor.value.bgStyle === 'solid') return textEditor.value.color === '#FFFFFF' ? '#00A884' : textEditor.value.color;
  return 'rgba(17,27,33,0.72)';
});

const cycleTextBg = () => {
  const order = ['none', 'dark', 'solid'];
  const i = order.indexOf(textEditor.value.bgStyle);
  textEditor.value.bgStyle = order[(i + 1) % 3];
};

const openTextEditor = (item = null) => {
  if (item) {
    editingTextId.value = item.id;
    textEditor.value = { open: true, text: item.text, color: item.color, bgStyle: item.bgStyle };
  } else {
    editingTextId.value = null;
    textEditor.value = { open: true, text: '', color: '#FFFFFF', bgStyle: 'dark' };
  }
  nextTick(() => textInputEl.value?.focus?.());
};

const confirmTextEditor = () => {
  const txt = textEditor.value.text.trim();
  if (!txt) return;
  if (editingTextId.value) {
    const it = spec.value.texts.find((t) => t.id === editingTextId.value);
    if (it) {
      it.text = txt;
      it.color = textEditor.value.color;
      it.bgStyle = textEditor.value.bgStyle;
    }
  } else {
    spec.value.texts.push({
      id: 't' + uid++,
      text: txt,
      x: 0.5,
      y: 0.42,
      color: textEditor.value.color,
      bgStyle: textEditor.value.bgStyle,
      fontSizeRatio: 0.055,
    });
  }
  textEditor.value.open = false;
  editingTextId.value = null;
};

const deleteTextItem = () => {
  spec.value.texts = spec.value.texts.filter((t) => t.id !== editingTextId.value);
  textEditor.value.open = false;
  editingTextId.value = null;
};

const textItemStyle = (t) => {
  const minDim = Math.min(disp.value.w, disp.value.h);
  const fs = Math.max(12, t.fontSizeRatio * minDim);
  return {
    left: t.x * 100 + '%',
    top: t.y * 100 + '%',
    transform: 'translate(-50%, -50%)',
    fontSize: fs + 'px',
    fontWeight: '700',
    color: t.bgStyle === 'solid' && t.color !== '#FFFFFF' ? '#FFFFFF' : t.color,
    backgroundColor: t.bgStyle === 'none' ? 'transparent' : t.bgStyle === 'solid' ? (t.color === '#FFFFFF' ? '#00A884' : t.color) : 'rgba(17,27,33,0.72)',
    textShadow: t.bgStyle === 'none' ? '1px 1px 3px rgba(0,0,0,0.8)' : 'none',
    maxWidth: '90%',
  };
};

// ── emoji stickers ─────────────────────────────────────────────────────
const selectedEmojiId = ref(null);
const selectedEmoji = computed(() => spec.value.emojis.find((e) => e.id === selectedEmojiId.value) || null);

const addEmoji = (emoji) => {
  const id = 'e' + uid++;
  spec.value.emojis.push({ id, emoji, x: 0.5, y: 0.4, sizeRatio: 0.16, angle: 0 });
  selectedEmojiId.value = id;
  mode.value = 'none';
};

const emojiItemStyle = (e) => {
  const minDim = Math.min(disp.value.w, disp.value.h);
  return {
    left: e.x * 100 + '%',
    top: e.y * 100 + '%',
    transform: `translate(-50%, -50%) rotate(${(e.angle || 0)}rad)`,
    fontSize: Math.max(18, e.sizeRatio * minDim) + 'px',
    lineHeight: '1',
  };
};

const resizeEmoji = (d) => {
  const e = selectedEmoji.value;
  if (!e) return;
  e.sizeRatio = Math.max(0.05, Math.min(0.5, e.sizeRatio + d));
};
const rotateEmoji = (d) => {
  const e = selectedEmoji.value;
  if (!e) return;
  e.angle = ((e.angle || 0) + d) % (Math.PI * 2);
};
const deleteEmoji = (id) => {
  spec.value.emojis = spec.value.emojis.filter((x) => x.id !== id);
  selectedEmojiId.value = null;
};

// ── drag items (text + emoji) with trash zone ─────────────────────────
const dragging = ref(null); // {kind, id}
const dragOverTrash = ref(false);
let dragState = null;

const dragItemStart = (ev, kind, id) => {
  if (mode.value === 'crop') return;
  ev.preventDefault();
  ev.stopPropagation();
  if (kind === 'emoji') selectedEmojiId.value = id;
  const item = kind === 'text'
    ? spec.value.texts.find((t) => t.id === id)
    : spec.value.emojis.find((e) => e.id === id);
  if (!item) return;
  dragging.value = { kind, id };
  dragState = { sx: ev.clientX, sy: ev.clientY, ox: item.x, oy: item.y, item, kind, id };
  const move = (e) => dragItemMove(e);
  const up = (e) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    dragItemEnd(e);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
};

const dragItemMove = (ev) => {
  if (!dragState) return;
  const dx = (ev.clientX - dragState.sx) / (disp.value.w || 1);
  const dy = (ev.clientY - dragState.sy) / (disp.value.h || 1);
  dragState.item.x = Math.max(0.02, Math.min(0.98, dragState.ox + dx));
  dragState.item.y = Math.max(0.02, Math.min(0.98, dragState.oy + dy));
  dragOverTrash.value = dragState.item.y <= 0.14 && Math.abs(dragState.item.x - 0.5) <= 0.18;
};

const dragItemEnd = () => {
  if (!dragState) return;
  const { kind, id, item } = dragState;
  if (dragOverTrash.value) {
    if (kind === 'emoji') deleteEmoji(id);
    else spec.value.texts = spec.value.texts.filter((t) => t.id !== id);
  }
  dragging.value = null;
  dragOverTrash.value = false;
  dragState = null;
};

// ── video pipeline ─────────────────────────────────────────────────────
const videoEl = ref(null);
const videoUrl = ref('');
const videoDur = ref(0);
const trimStart = ref(0);
const trimEnd = ref(0);
const videoMute = ref(false);
const videoPlaying = ref(false);
const playPos = ref(0);
const videoThumbs = ref([]);
const trimBarEl = ref(null);

const onVideoMeta = () => {
  const v = videoEl.value;
  if (!v) return;
  videoDur.value = v.duration || 0;
  trimEnd.value = v.duration || 0;
  genThumbs();
};

const togglePlay = () => {
  const v = videoEl.value;
  if (!v) return;
  if (v.paused) {
    if (v.currentTime < trimStart.value || v.currentTime >= trimEnd.value) {
      v.currentTime = trimStart.value;
    }
    v.play();
    videoPlaying.value = true;
  } else {
    v.pause();
    videoPlaying.value = false;
  }
};

const onVideoTime = () => {
  const v = videoEl.value;
  if (!v) return;
  playPos.value = v.currentTime;
  if (v.currentTime >= trimEnd.value - 0.05) {
    if (v.paused) return;
    v.currentTime = trimStart.value; // loop inside the trim range
  }
};

const genThumbs = async () => {
  const v = videoEl.value;
  if (!v || !videoDur.value) return;
  try {
    const src = document.createElement('video');
    src.muted = true;
    src.playsInline = true;
    src.preload = 'auto';
    src.src = videoUrl.value;
    await new Promise((res) => { src.onloadeddata = res; src.onerror = res; });
    const thumbs = [];
    const N = 8;
    const c = document.createElement('canvas');
    const tw = 96;
    const ratio = (src.videoHeight || 9) / (src.videoWidth || 16);
    c.width = tw;
    c.height = Math.round(tw * ratio);
    const ctx = c.getContext('2d');
    for (let i = 0; i < N; i++) {
      const tpos = (videoDur.value * (i + 0.5)) / N;
      src.currentTime = tpos;
      await new Promise((res) => {
        const to = setTimeout(res, 400);
        src.onseeked = () => { clearTimeout(to); res(); };
      });
      try {
        ctx.drawImage(src, 0, 0, c.width, c.height);
        thumbs.push(c.toDataURL('image/jpeg', 0.6));
      } catch { break; }
    }
    videoThumbs.value = thumbs;
    src.src = '';
  } catch {}
};

let trimDrag = null;
const trimHandleDown = (ev, which) => {
  ev.preventDefault();
  ev.target.setPointerCapture?.(ev.pointerId);
  trimDrag = which;
  const move = (e) => trimMove(e);
  const up = () => {
    trimDrag = null;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
};
const trimBarDown = (ev) => {
  // clicking the bar seeks the preview
  const rect = trimBarEl.value?.getBoundingClientRect();
  if (!rect || !videoEl.value) return;
  const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  videoEl.value.currentTime = frac * videoDur.value;
};
const trimMove = (ev) => {
  if (!trimDrag) return;
  const rect = trimBarEl.value?.getBoundingClientRect();
  if (!rect) return;
  const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  const tpos = frac * videoDur.value;
  if (trimDrag === 'start') {
    trimStart.value = Math.max(0, Math.min(trimEnd.value - 0.5, tpos));
  } else {
    trimEnd.value = Math.min(videoDur.value, Math.max(trimStart.value + 0.5, tpos));
  }
  if (videoEl.value) videoEl.value.currentTime = trimDrag === 'start' ? trimStart.value : trimEnd.value - 0.1;
};

const fmtSec = (s) => {
  const sec = Math.max(0, Math.round(s));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
};

// ── modes ──────────────────────────────────────────────────────────────
const toggleMode = (m) => {
  if (mode.value === m) {
    if (m === 'crop') confirmCrop();
    else mode.value = 'none';
    return;
  }
  mode.value = m;
  if (m === 'crop') {
    cropDraft.value = { ...spec.value.crop };
    computeDisp();
  } else {
    computeDisp();
    nextTick(redrawStrokes);
  }
};
const toolCls = (m) => mode.value === m ? 'bg-[#00a884]/30 text-[#00a884]' : 'text-white/80 hover:text-white hover:bg-white/10';

// ── send ───────────────────────────────────────────────────────────────
const doSend = () => {
  if (sending.value) return;
  sending.value = true;
  const out = {};
  const s = spec.value;
  if (props.type === 'image') {
    if (s.rotation % 360 !== 0) out.rotation = s.rotation;
    const c = normCrop(s.crop);
    if (c.x > 0.005 || c.y > 0.005 || c.w < 0.995 || c.h < 0.995) out.crop = c;
    if (s.strokes.length) out.strokes = s.strokes;
    if (s.texts.length) out.texts = s.texts;
    if (s.emojis.length) out.emojis = s.emojis;
  } else {
    if (trimStart.value > 0.15) out.trimStart = +trimStart.value.toFixed(2);
    if (trimEnd.value < videoDur.value - 0.25) out.trimEnd = +trimEnd.value.toFixed(2);
    if (out.trimStart || out.trimEnd) out.duration = +videoDur.value.toFixed(2);
    if (videoMute.value) out.muteAudio = true;
  }
  out.hd = hd.value;
  emit('send', { caption: caption.value.trim(), editSpec: out });
  sending.value = false;
};

// ── keyboard ───────────────────────────────────────────────────────────
const onKey = (e) => {
  if (e.key === 'Escape') {
    if (textEditor.value.open) textEditor.value.open = false;
    else if (mode.value !== 'none') mode.value = 'none';
    else emit('close');
  }
};

// ── lifecycle ──────────────────────────────────────────────────────────
const onResize = () => {
  computeDisp();
  nextTick(redrawStrokes);
};

onMounted(async () => {
  rootEl.value?.focus?.();
  if (props.type === 'image') {
    const im = await loadImage();
    if (!im) {
      emit('close');
      return;
    }
    imgEl.value = im;
    renderRotated();
    renderView();
    ready.value = true;
    nextTick(redrawStrokes);
  } else {
    videoUrl.value = URL.createObjectURL(props.file);
    ready.value = true;
  }
  window.addEventListener('resize', onResize);
});

onUnmounted(() => {
  window.removeEventListener('resize', onResize);
  if (videoUrl.value) URL.revokeObjectURL(videoUrl.value);
});

watch(disp, () => redrawStrokes(), { deep: true });
watch(() => spec.value.strokes.length, () => redrawStrokes());
</script>

<style scoped>
.tool-btn {
  width: 2.5rem;
  height: 2.5rem;
  border-radius: 9999px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: colors 0.15s;
}
.mcspinner {
  display: inline-block;
  border: 2.5px solid rgba(0, 168, 132, 0.25);
  border-top-color: #00a884;
  border-radius: 50%;
  animation: mc-rotate 0.8s linear infinite;
}
@keyframes mc-rotate { to { transform: rotate(360deg); } }
</style>
