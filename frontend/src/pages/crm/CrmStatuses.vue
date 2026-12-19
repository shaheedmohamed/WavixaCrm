<template>
  <div class="h-full flex flex-col bg-[var(--wa-bg)] text-[var(--wa-text)] overflow-hidden">
    <!-- Header -->
    <div class="shrink-0 px-5 py-4 bg-[var(--wa-elev)] border-b border-[var(--wa-hairline)] flex items-center justify-between">
      <div class="flex items-center gap-3">
        <div class="w-10 h-10 rounded-full bg-[#00a884]/15 text-[#00a884] flex items-center justify-center">
          <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M12 21a9 9 0 100-18 9 9 0 000 18z" />
            <path stroke-linecap="round" stroke-linejoin="round" d="M12 17a5 5 0 100-10 5 5 0 000 10z" stroke-dasharray="3 2.5" />
          </svg>
        </div>
        <div>
          <h1 class="text-lg font-bold">{{ $tl('الحالات') }}</h1>
          <p class="text-xs text-[var(--wa-meta)]">{{ totalContacts }} جهة اتصال · {{ totalItems }} حالة</p>
        </div>
      </div>
      <div class="flex items-center gap-1.5">
        <button @click="openComposer('text')" class="w-9 h-9 rounded-full hover:bg-[var(--wa-hairline)] text-[var(--wa-text-sub)] hover:text-[#00a884] flex items-center justify-center transition-colors" :title="$tl('حالة نصية جديدة')">
          <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 19.036 3 21l1.964-3.5L18.768 3.732z"/></svg>
        </button>
        <button @click="openComposer('media')" class="w-9 h-9 rounded-full hover:bg-[var(--wa-hairline)] text-[var(--wa-text-sub)] hover:text-[#00a884] flex items-center justify-center transition-colors" :title="$tl('حالة صورة/فيديو')">
          <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z"/><path stroke-linecap="round" stroke-linejoin="round" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
        </button>
        <button @click="openComposer('voice')" class="w-9 h-9 rounded-full hover:bg-[var(--wa-hairline)] text-[var(--wa-text-sub)] hover:text-[#00a884] flex items-center justify-center transition-colors" :title="$tl('حالة صوتية')">
          <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z"/></svg>
        </button>
        <button @click="load(true)" class="w-9 h-9 rounded-full hover:bg-[var(--wa-hairline)] text-[var(--wa-text-sub)] flex items-center justify-center transition-colors" :class="{ 'animate-spin': loading }" :title="$tl('تحديث')">
          <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h5M20 20v-5h-5M5 9a8 8 0 0114-3M19 15a8 8 0 01-14 3"/></svg>
        </button>
      </div>
    </div>

    <div class="flex-1 overflow-y-auto">
      <div class="max-w-2xl mx-auto py-3">
        <div v-if="loading && !loaded" class="py-16 text-center text-[var(--wa-meta)] text-sm">{{ $tl('جارٍ تحميل الحالات…') }}</div>

        <template v-else>
          <!-- My status -->
          <div class="px-4">
            <div class="w-full flex items-center gap-3.5 px-2 py-3 rounded-xl hover:bg-[var(--wa-elev)] transition-colors">
              <button @click="mine.length ? openViewer(mineGroup) : openComposer('text')" class="relative shrink-0">
                <div class="w-14 h-14 rounded-full overflow-hidden bg-[var(--wa-hairline)] flex items-center justify-center text-xl font-bold text-[var(--wa-text-sub)] ring-2 ring-[#00a884] ring-offset-2 ring-offset-[var(--wa-bg)]">
                  <img v-if="myAvatar" :src="myAvatar" class="w-full h-full object-cover" />
                  <span v-else>{{ $tl('أنا') }}</span>
                </div>
                <div class="absolute -bottom-0.5 -left-0.5 w-5 h-5 rounded-full bg-[#00a884] border-2 border-[var(--wa-bg)] flex items-center justify-center text-[var(--wa-bg)] text-xs font-black">+</div>
              </button>
              <button @click="mine.length ? openViewer(mineGroup) : openComposer('text')" class="flex-1 min-w-0 text-right">
                <div class="font-bold text-[15px]">{{ $tl('حالاتي') }}</div>
                <div class="text-xs text-[var(--wa-meta)] mt-0.5">
                  <template v-if="mine.length">{{ mine.length }} حالة · آخر تحديث {{ relTime(mine[0].posted_at) }}</template>
                  <template v-else>{{ $tl('اضغط لإضافة حالة جديدة') }}</template>
                </div>
              </button>
              <span v-if="mineDeletedCount" class="text-[11px] px-2 py-0.5 rounded-full bg-red-500/15 text-red-400 font-bold">{{ mineDeletedCount }} محذوفة</span>
              <button @click="openComposer('text')" class="w-8 h-8 rounded-full bg-[var(--wa-surface-alt)] hover:bg-[#00a884] hover:text-[var(--wa-bg)] text-[var(--wa-text-sub)] flex items-center justify-center text-lg font-black transition-colors" :title="$tl('حالة جديدة')">+</button>
            </div>
          </div>

          <!-- Recent -->
          <div v-if="recent.length" class="mt-2">
            <div class="px-6 py-2 text-xs font-bold text-[var(--wa-meta)]">{{ $tl('الأخيرة') }}</div>
            <div v-for="g in recent" :key="'r-' + g.poster_phone" class="relative">
              <button
                @click="openViewer(g)"
                @contextmenu.prevent="ringMenu = { group: g, x: $event.clientX, y: $event.clientY, muted: false }"
                class="w-full flex items-center gap-3.5 px-6 py-2.5 hover:bg-[var(--wa-elev)] transition-colors text-right"
              >
                <StatusRing :count="g.count" :avatar="g.poster_avatar" :name="g.poster_name" :seen="false" />
                <div class="flex-1 min-w-0">
                  <div class="font-bold text-[15px] truncate">{{ g.poster_name }}</div>
                  <div class="text-xs text-[var(--wa-meta)] mt-0.5">
                    {{ relTime(g.latest_at) }} · {{ g.count }} {{ g.count === 1 ? 'حالة' : 'حالات' }}
                    <span v-if="g.has_deleted || (g.items || []).some(i => i.deleted_at)" class="text-red-400/80">{{ $tl('· فيها محذوفة') }}</span>
                  </div>
                </div>
              </button>
            </div>
          </div>

          <!-- Viewed -->
          <div v-if="viewed.length" class="mt-2">
            <div class="px-6 py-2 text-xs font-bold text-[var(--wa-meta)]">{{ $tl('تمت مشاهدتها') }}</div>
            <div v-for="g in viewed" :key="'v-' + g.poster_phone" class="relative">
              <button
                @click="openViewer(g)"
                @contextmenu.prevent="ringMenu = { group: g, x: $event.clientX, y: $event.clientY, muted: false }"
                class="w-full flex items-center gap-3.5 px-6 py-2.5 hover:bg-[var(--wa-elev)] transition-colors text-right"
              >
                <StatusRing :count="g.count" :avatar="g.poster_avatar" :name="g.poster_name" :seen="true" />
                <div class="flex-1 min-w-0">
                  <div class="font-medium text-[15px] text-[var(--wa-text-sub)] truncate">{{ g.poster_name }}</div>
                  <div class="text-xs text-[var(--wa-meta)] mt-0.5">
                    {{ relTime(g.latest_at) }} · {{ g.count }} {{ g.count === 1 ? 'حالة' : 'حالات' }}
                    <span v-if="g.has_deleted || (g.items || []).some(i => i.deleted_at)" class="text-red-400/80">{{ $tl('· فيها محذوفة') }}</span>
                  </div>
                </div>
              </button>
            </div>
          </div>

          <!-- Muted (collapsed) -->
          <div v-if="muted.length" class="mt-2">
            <button @click="mutedOpen = !mutedOpen" class="w-full flex items-center justify-between px-6 py-2 text-xs font-bold text-[var(--wa-meta)] hover:text-[var(--wa-text-sub)]">
              <span>الحالات التي تم كتمها ({{ muted.length }})</span>
              <svg class="w-4 h-4 transition-transform" :class="mutedOpen ? 'rotate-180' : ''" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
            </button>
            <template v-if="mutedOpen">
              <div v-for="g in muted" :key="'m-' + g.poster_phone" class="relative">
                <button
                  @click="openViewer(g)"
                  @contextmenu.prevent="ringMenu = { group: g, x: $event.clientX, y: $event.clientY, muted: true }"
                  class="w-full flex items-center gap-3.5 px-6 py-2.5 hover:bg-[var(--wa-elev)] transition-colors text-right opacity-70"
                >
                  <StatusRing :count="g.count" :avatar="g.poster_avatar" :name="g.poster_name" :seen="true" />
                  <div class="flex-1 min-w-0">
                    <div class="font-medium text-[15px] text-[var(--wa-text-sub)] truncate">{{ g.poster_name }}</div>
                    <div class="text-xs text-[var(--wa-meta)] mt-0.5">{{ relTime(g.latest_at) }} · {{ g.count }} حالة · مكتومة 🔇</div>
                  </div>
                  <button @click.stop="unmutePoster(g.poster_phone)" class="px-2.5 py-1 rounded-lg bg-[var(--wa-surface-alt)] text-[11px] text-[var(--wa-text-sub)] hover:text-[var(--wa-text)] shrink-0">{{ $tl('إلغاء الكتم') }}</button>
                </button>
              </div>
            </template>
          </div>

          <!-- Empty state -->
          <div v-if="!mine.length && !recent.length && !viewed.length && !muted.length" class="py-20 text-center">
            <div class="w-24 h-24 mx-auto rounded-full bg-[var(--wa-elev)] flex items-center justify-center mb-4">
              <svg class="w-10 h-10 text-[var(--wa-hairline)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5">
                <circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4" stroke-dasharray="2.5 2" />
              </svg>
            </div>
            <p class="text-[var(--wa-meta)] text-sm font-medium">{{ $tl('لا توجد حالات حديثة') }}</p>
            <p class="text-[var(--wa-meta)] text-xs mt-1.5">{{ $tl('انشر أول حالة ليك من الأزرار فوق — صورة أو فيديو أو نص أو صوت') }}</p>
          </div>
        </template>
      </div>
    </div>

    <!-- Ring context menu (mute / unmute) -->
    <Teleport to="body">
      <div v-if="ringMenu" class="fixed inset-0 z-[80]" @click="ringMenu = null" @contextmenu.prevent="ringMenu = null">
        <div class="absolute bg-[var(--wa-surface-alt)] border border-[var(--wa-hairline)] rounded-xl shadow-2xl py-1.5 w-44 text-sm" :style="{ top: Math.min(ringMenu.y, windowH - 120) + 'px', left: Math.max(8, ringMenu.x - 176) + 'px' }">
          <button v-if="!ringMenu.muted" @click="mutePoster(ringMenu.group.poster_phone); ringMenu = null" class="w-full text-right px-4 py-2.5 hover:bg-[var(--wa-hairline)] text-[var(--wa-text)]">🔇 كتم حالات {{ ringMenu.group.poster_name }}</button>
          <button v-else @click="unmutePoster(ringMenu.group.poster_phone); ringMenu = null" class="w-full text-right px-4 py-2.5 hover:bg-[var(--wa-hairline)] text-[var(--wa-text)]">🔊 إلغاء كتم {{ ringMenu.group.poster_name }}</button>
        </div>
      </div>
    </Teleport>

    <!-- ═══════════ Composer modal ═══════════ -->
    <Teleport to="body">
      <div v-if="composer.open" class="fixed inset-0 z-[95] bg-black flex flex-col">
        <!-- top bar -->
        <div class="shrink-0 flex items-center justify-between px-4 py-3 bg-black/60">
          <button @click="closeComposer" class="w-10 h-10 rounded-full hover:bg-white/10 text-[var(--wa-text)] flex items-center justify-center">
            <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
          <span class="text-[var(--wa-text)] font-bold text-sm">{{ composerModeTitle }}</span>
          <span class="w-10"></span>
        </div>

        <!-- TEXT mode -->
        <div v-if="composer.mode === 'text'" class="flex-1 flex items-center justify-center relative transition-colors duration-300" :style="{ backgroundColor: BG_COLORS[composer.bgIdx] }">
          <textarea
            v-model="composer.text"
            rows="3"
            :placeholder="$tl('اكتب حالة…')"
            class="w-full max-w-2xl bg-transparent text-[var(--wa-text)] text-center text-3xl leading-relaxed placeholder-white/50 focus:outline-none resize-none px-8"
            :style="fontStyle(composer.fontIdx)"
            dir="auto"
          ></textarea>
          <!-- font + color tools -->
          <div class="absolute left-4 top-1/2 -translate-y-1/2 flex flex-col gap-3">
            <button @click="composer.fontIdx = (composer.fontIdx + 1) % FONTS.length" class="w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 text-[var(--wa-text)] flex items-center justify-center font-black text-sm" :title="$tl('تغيير الخط')">Aa</button>
            <button @click="composer.bgIdx = (composer.bgIdx + 1) % BG_COLORS.length" class="w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center" :title="$tl('تغيير اللون')">
              <span class="w-6 h-6 rounded-full border-2 border-white/70" :style="{ backgroundColor: BG_COLORS[(composer.bgIdx + 1) % BG_COLORS.length] }"></span>
            </button>
          </div>
        </div>

        <!-- MEDIA mode -->
        <div v-else-if="composer.mode === 'image' || composer.mode === 'video'" class="flex-1 flex items-center justify-center bg-black relative">
          <template v-if="composer.previewUrl">
            <img v-if="composer.mode === 'image'" :src="composer.previewUrl" class="max-h-full max-w-full object-contain" />
            <video v-else :src="composer.previewUrl" class="max-h-full max-w-full" controls></video>
          </template>
          <label v-else class="flex flex-col items-center gap-4 cursor-pointer text-[var(--wa-text)]/70 hover:text-[var(--wa-text)]">
            <span class="w-20 h-20 rounded-full bg-white/10 flex items-center justify-center text-4xl">🖼</span>
            <span class="text-sm font-bold">اختار {{ composer.mode === 'image' ? 'صورة' : 'فيديو' }}</span>
            <input type="file" class="hidden" :accept="composer.mode === 'image' ? 'image/*' : 'video/*'" @change="onComposerFile" />
          </label>
          <label v-if="composer.previewUrl" class="absolute top-4 left-4 px-3 py-1.5 rounded-full bg-black/60 text-white text-xs font-bold cursor-pointer hover:bg-black/80">
            {{ $tl('تغيير الملف') }}
            <input type="file" class="hidden" :accept="composer.mode === 'image' ? 'image/*' : 'video/*'" @change="onComposerFile" />
          </label>
        </div>

        <!-- VOICE mode -->
        <div v-else-if="composer.mode === 'voice'" class="flex-1 flex items-center justify-center bg-[var(--wa-bg-deep)]">
          <div class="flex flex-col items-center gap-5">
            <div class="w-28 h-28 rounded-full flex items-center justify-center transition-colors" :class="recorder.recording ? 'bg-red-500/20 animate-pulse' : 'bg-[#00a884]/15'">
              <svg class="w-14 h-14" :class="recorder.recording ? 'text-red-400' : 'text-[#00a884]'" fill="currentColor" viewBox="0 0 24 24"><path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z"/><path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z"/></svg>
            </div>
            <p class="text-[var(--wa-text)] text-2xl font-black tabular-nums" dir="ltr">{{ recSeconds }}<span class="text-sm font-normal text-[var(--wa-text)]/60"> ث</span></p>
            <p class="text-[var(--wa-text)]/60 text-xs">{{ recorder.recording ? 'جاري التسجيل… اضغط إيقاف لما تخلص' : (composer.file ? 'الصوت جاهز — تقدر تسمعه أو تعيد تسجيله' : 'اضغط الميكروفون وابدأ الكلام') }}</p>
            <audio v-if="composer.previewUrl && !recorder.recording" :src="composer.previewUrl" controls class="h-9"></audio>
            <div class="flex items-center gap-3">
              <button v-if="!recorder.recording" @click="startRecording" class="px-6 py-2.5 rounded-full bg-red-500 text-white font-bold text-sm hover:bg-red-400">{{ $tl('● تسجيل') }}</button>
              <button v-else @click="stopRecording" class="px-6 py-2.5 rounded-full bg-white text-black font-bold text-sm">{{ $tl('■ إيقاف') }}</button>
              <button v-if="composer.file && !recorder.recording" @click="composer.file = null; composer.previewUrl = null" class="px-4 py-2.5 rounded-full bg-white/10 text-[var(--wa-text)] text-sm">{{ $tl('إعادة') }}</button>
            </div>
          </div>
        </div>

        <!-- bottom: caption + audience + mentions + send -->
        <div class="shrink-0 bg-black/80 backdrop-blur border-t border-white/10 px-4 pt-2.5 pb-4 space-y-2">
          <!-- audience chip -->
          <div class="flex items-center gap-2 flex-wrap">
            <button @click="privacyModal = true" class="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-[var(--wa-text)] text-xs font-bold">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"/></svg>
              {{ privacyLabel }}
            </button>
            <button @click="mentionModal = true" class="flex items-center gap-1 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-[var(--wa-text)] text-xs font-bold">
              @ إشارة {{ composer.mentions.length ? '(' + composer.mentions.length + ')' : '' }}
            </button>
            <span v-for="(m, i) in composer.mentions" :key="m" class="flex items-center gap-1 px-2 py-1 rounded-full bg-[#00a884]/25 text-[#7ee2c8] text-[11px] font-bold">
              @{{ mentionName(m) }}
              <button @click="composer.mentions.splice(i, 1)" class="hover:text-[var(--wa-text)]">✕</button>
            </span>
          </div>
          <div class="flex items-end gap-2">
            <input
              v-if="composer.mode === 'image' || composer.mode === 'video'"
              v-model="composer.caption"
              :placeholder="$tl('اكتب تعليقاً…')"
              class="flex-1 rounded-full bg-[var(--wa-elev)] border border-[var(--wa-hairline)] px-4 py-2.5 text-sm text-[var(--wa-text)] focus:outline-none focus:border-[#00a884]"
              dir="auto"
            />
            <span v-else class="flex-1"></span>
            <button
              @click="submitComposer"
              :disabled="!composerValid || composer.posting"
              class="w-12 h-12 rounded-full bg-[#00a884] text-[var(--wa-bg)] flex items-center justify-center shrink-0 disabled:opacity-40 hover:bg-[#02b892] transition-colors"
            >
              <span v-if="composer.posting" class="wx-spinner w-5 h-5" style="border-top-color:#111b21;border-color:rgba(17,27,33,.3)"></span>
              <svg v-else class="w-6 h-6 -scale-x-100" fill="currentColor" viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
            </button>
          </div>
          <p v-if="composer.error" class="text-red-400 text-xs text-center">{{ composer.error }}</p>
        </div>
      </div>
    </Teleport>

    <!-- ═══════════ Media editor (status image/video) ═══════════ -->
    <MediaComposer
      v-if="mediaEditorFile"
      :file="mediaEditorFile"
      :type="composer.mode === 'video' ? 'video' : 'image'"
      recipient-name="حالتك"
      @close="mediaEditorFile = null"
      @send="submitMediaStatus"
    >
      <template #footer-extras>
        <div class="flex items-center gap-2 flex-wrap">
          <button @click="privacyModal = true" class="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-[var(--wa-text)] text-xs font-bold">
            👥 {{ privacyLabel }}
          </button>
          <button @click="mentionModal = true" class="flex items-center gap-1 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-[var(--wa-text)] text-xs font-bold">
            @ إشارة {{ composer.mentions.length ? '(' + composer.mentions.length + ')' : '' }}
          </button>
          <span v-for="(m, i) in composer.mentions" :key="m" class="flex items-center gap-1 px-2 py-1 rounded-full bg-[#00a884]/25 text-[#7ee2c8] text-[11px] font-bold">
            @{{ mentionName(m) }}
            <button @click="composer.mentions.splice(i, 1)" class="hover:text-[var(--wa-text)]">✕</button>
          </span>
        </div>
        <p v-if="composer.error" class="text-red-400 text-xs">{{ composer.error }}</p>
      </template>
    </MediaComposer>

    <!-- ═══════════ Privacy modal ═══════════ -->
    <Teleport to="body">
      <div v-if="privacyModal" class="fixed inset-0 z-[110] bg-black/60 flex items-center justify-center p-4" @click.self="privacyModal = false">
        <div class="w-full max-w-md bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[80vh]">
          <div class="px-4 py-3 border-b border-[var(--wa-hairline)] flex items-center justify-between">
            <h3 class="font-bold">{{ $tl('جمهور الحالة') }}</h3>
            <button @click="privacyModal = false" class="text-[var(--wa-meta)] hover:text-[var(--wa-text)] p-1">✕</button>
          </div>
          <div class="p-3 space-y-1.5">
            <button
              v-for="opt in privacyOptions"
              :key="opt.key"
              @click="composer.privacy.mode = opt.key"
              class="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border text-right transition-colors"
              :class="composer.privacy.mode === opt.key ? 'border-[#00a884] bg-[#00a884]/10' : 'border-[var(--wa-hairline)] hover:border-[var(--wa-hairline)]'"
            >
              <span class="w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0" :class="composer.privacy.mode === opt.key ? 'border-[#00a884]' : 'border-[var(--wa-meta)]'">
                <span v-if="composer.privacy.mode === opt.key" class="w-2 h-2 rounded-full bg-[#00a884]"></span>
              </span>
              <span class="flex-1">
                <span class="block text-sm font-bold">{{ opt.label }}</span>
                <span class="block text-[11px] text-[var(--wa-meta)]">{{ opt.hint }}</span>
              </span>
            </button>
          </div>
          <template v-if="composer.privacy.mode !== 'contacts'">
            <div class="px-3 pb-1 flex items-center justify-between">
              <span class="text-xs font-bold text-[var(--wa-meta)]">{{ composer.privacy.mode === 'except' ? 'استبعاد:' : 'مشاركة مع:' }} ({{ composer.privacy.list.length }})</span>
              <input v-model="contactQuery" :placeholder="$tl('دوّر…')" class="rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-2.5 py-1 text-xs w-36 focus:outline-none focus:border-[#00a884]" />
            </div>
            <div class="flex-1 overflow-y-auto px-3 pb-3 space-y-0.5">
              <button
                v-for="c in filteredContacts"
                :key="c.phone"
                @click="togglePrivacyContact(c.phone)"
                class="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--wa-hairline)] text-right"
              >
                <span class="w-5 h-5 rounded border-2 flex items-center justify-center shrink-0" :class="composer.privacy.list.includes(c.phone) ? 'border-[#00a884] bg-[#00a884]' : 'border-[var(--wa-meta)]'">
                  <svg v-if="composer.privacy.list.includes(c.phone)" class="w-3.5 h-3.5 text-[var(--wa-bg)]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7"/></svg>
                </span>
                <span class="flex-1 text-sm truncate">{{ c.name }}</span>
                <span class="text-[11px] text-[var(--wa-meta)]" dir="ltr">+{{ c.phone }}</span>
              </button>
              <p v-if="!filteredContacts.length" class="text-center text-xs text-[var(--wa-meta)] py-5">{{ $tl('لا توجد جهات مطابقة') }}</p>
            </div>
          </template>
          <div class="p-3 border-t border-[var(--wa-hairline)]">
            <button @click="privacyModal = false" class="w-full py-2.5 rounded-xl bg-[#00a884] text-[var(--wa-bg)] font-black text-sm">{{ $tl('تم') }}</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════════ Mentions modal ═══════════ -->
    <Teleport to="body">
      <div v-if="mentionModal" class="fixed inset-0 z-[110] bg-black/60 flex items-center justify-center p-4" @click.self="mentionModal = false">
        <div class="w-full max-w-md bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[80vh]">
          <div class="px-4 py-3 border-b border-[var(--wa-hairline)] flex items-center justify-between">
            <h3 class="font-bold">{{ $tl('الإشارة لجهات اتصال') }} <span class="text-xs font-normal text-[var(--wa-meta)]">{{ $tl('(حد أقصى 5)') }}</span></h3>
            <button @click="mentionModal = false" class="text-[var(--wa-meta)] hover:text-[var(--wa-text)] p-1">✕</button>
          </div>
          <div class="p-3">
            <input v-model="contactQuery" :placeholder="$tl('دوّر باسم أو رقم…')" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm focus:outline-none focus:border-[#00a884]" />
          </div>
          <div class="flex-1 overflow-y-auto px-3 pb-3 space-y-0.5">
            <button
              v-for="c in filteredContacts"
              :key="c.phone"
              @click="toggleMention(c.phone)"
              class="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--wa-hairline)] text-right"
              :disabled="!composer.mentions.includes(c.phone) && composer.mentions.length >= 5"
            >
              <span class="w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0" :class="composer.mentions.includes(c.phone) ? 'border-[#00a884] bg-[#00a884]' : 'border-[var(--wa-meta)]'">
                <svg v-if="composer.mentions.includes(c.phone)" class="w-3.5 h-3.5 text-[var(--wa-bg)]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7"/></svg>
              </span>
              <span class="flex-1 text-sm truncate">{{ c.name }}</span>
              <span class="text-[11px] text-[var(--wa-meta)]" dir="ltr">+{{ c.phone }}</span>
            </button>
            <p v-if="!filteredContacts.length" class="text-center text-xs text-[var(--wa-meta)] py-5">{{ $tl('لا توجد جهات مطابقة') }}</p>
          </div>
          <div class="p-3 border-t border-[var(--wa-hairline)]">
            <button @click="mentionModal = false" class="w-full py-2.5 rounded-xl bg-[#00a884] text-[var(--wa-bg)] font-black text-sm">{{ $tl('تم') }}</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════════ Viewer overlay ═══════════ -->
    <Teleport to="body">
      <div v-if="viewer.group" class="fixed inset-0 z-[90] bg-black/95 flex flex-col" @click.self="closeViewer">
        <!-- progress segments -->
        <div class="absolute top-0 inset-x-0 z-10 px-3 pt-2.5 flex gap-1" dir="ltr">
          <div v-for="(it, i) in viewer.group.items" :key="it.id" class="flex-1 h-[3px] rounded-full bg-white/25 overflow-hidden">
            <div
              class="h-full bg-white rounded-full"
              :class="{ 'transition-none': i !== viewer.idx }"
              :style="{ width: i < viewer.idx ? '100%' : i === viewer.idx ? segProgress + '%' : '0%' }"
            ></div>
          </div>
        </div>

        <!-- header -->
        <div class="absolute top-0 inset-x-0 z-10 pt-6 pb-10 bg-gradient-to-b from-black/70 to-transparent">
          <div class="flex items-center gap-3 px-4">
            <div class="w-10 h-10 rounded-full overflow-hidden bg-[var(--wa-hairline)] flex items-center justify-center font-bold text-[var(--wa-text-sub)] shrink-0">
              <img v-if="viewer.group.poster_avatar" :src="viewer.group.poster_avatar" class="w-full h-full object-cover" />
              <span v-else>{{ (viewer.group.poster_name || '?')[0] }}</span>
            </div>
            <div class="flex-1 min-w-0">
              <div class="font-bold text-[15px] truncate">{{ viewer.group.poster_name }}</div>
              <div class="text-xs text-[var(--wa-text-sub)]">{{ relTime(currentItem?.posted_at) }}</div>
            </div>
            <span v-if="currentItem?.deleted_at" class="text-[11px] px-2.5 py-1 rounded-full bg-red-500/20 text-red-300 font-bold shrink-0">{{ $tl('حذفها صاحبها — محفوظة عندنا') }}</span>
            <!-- menu -->
            <div class="relative shrink-0">
              <button @click.stop="viewerMenuOpen = !viewerMenuOpen" class="w-9 h-9 rounded-full hover:bg-white/10 text-[var(--wa-text)] flex items-center justify-center">
                <svg class="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/></svg>
              </button>
              <div v-if="viewerMenuOpen" class="absolute left-0 top-11 bg-[var(--wa-surface-alt)] border border-[var(--wa-hairline)] rounded-xl shadow-2xl py-1.5 w-52 text-sm z-20" @click.stop>
                <button v-if="!currentIsMine" @click="toggleMuteFromViewer" class="w-full text-right px-4 py-2.5 hover:bg-[var(--wa-hairline)] text-[var(--wa-text)]">{{ isPosterMuted ? '🔊 إلغاء كتم الحالات' : '🔇 كتم حالات ' + viewer.group.poster_name }}</button>
                <button v-if="currentItem?.body" @click="copyText" class="w-full text-right px-4 py-2.5 hover:bg-[var(--wa-hairline)] text-[var(--wa-text)]">{{ $tl('📋 نسخ النص') }}</button>
                <button v-if="currentIsMine && !currentItem?.deleted_at" @click="deleteCurrentStatus" class="w-full text-right px-4 py-2.5 hover:bg-[var(--wa-hairline)] text-red-400">{{ $tl('🗑 حذف الحالة') }}</button>
              </div>
            </div>
            <button @click="closeViewer" class="w-9 h-9 rounded-full hover:bg-white/10 text-[var(--wa-text)] flex items-center justify-center shrink-0">
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
            </button>
          </div>
        </div>

        <!-- content -->
        <div class="flex-1 flex items-center justify-center relative overflow-hidden pb-24" @click="onContentClick">
          <button class="absolute inset-y-0 right-0 w-1/3 z-[5]" @click.stop="prevItem" aria-label="prev"></button>
          <button class="absolute inset-y-0 left-0 w-1/3 z-[5]" @click.stop="nextItem" aria-label="next"></button>

          <template v-if="currentItem">
            <img v-if="currentItem.type === 'image' && itemSrc(currentItem)" :src="itemSrc(currentItem)" class="max-h-[72vh] max-w-[92vw] object-contain rounded-lg" />
            <video v-else-if="currentItem.type === 'video' && itemSrc(currentItem)" :src="itemSrc(currentItem)" class="max-h-[72vh] max-w-[92vw] rounded-lg" controls autoplay @ended="nextItem" @loadeddata="pauseTimer"></video>
            <div v-else-if="(currentItem.type === 'audio' || currentItem.type === 'voice') && itemSrc(currentItem)" class="bg-[var(--wa-elev)] rounded-2xl p-6 flex flex-col items-center gap-4">
              <div class="w-16 h-16 rounded-full bg-[#00a884] flex items-center justify-center">
                <svg class="w-8 h-8 text-[var(--wa-bg)]" fill="currentColor" viewBox="0 0 24 24"><path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z"/><path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z"/></svg>
              </div>
              <audio :src="itemSrc(currentItem)" controls autoplay @ended="nextItem" @play="pauseTimer"></audio>
            </div>
            <div v-else-if="currentItem.type === 'text' || (!itemSrc(currentItem) && currentItem.body)" class="max-w-lg px-8 py-10 rounded-3xl bg-gradient-to-br from-[#0b5e4b] via-[#075e54] to-[#128c7e] text-center">
              <p class="text-2xl leading-relaxed font-medium whitespace-pre-wrap">{{ currentItem.body }}</p>
            </div>
            <div v-else class="text-center text-[var(--wa-meta)]">
              <svg class="w-10 h-10 mx-auto mb-3 animate-spin" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"/><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"/></svg>
              <p class="text-sm">{{ $tl('جارٍ تحميل الحالة…') }}</p>
            </div>
            <p v-if="currentItem.body && currentItem.type !== 'text' && !['audio','voice'].includes(currentItem.type)" class="absolute bottom-6 inset-x-0 text-center text-white text-sm bg-black/40 backdrop-blur-sm py-2 px-4 mx-auto max-w-xl rounded-xl">{{ currentItem.body }}</p>
            <p v-if="currentItem.mentions?.length" class="absolute top-16 inset-x-0 text-center text-[11px] text-[var(--wa-text)]/70">📌 إشارة إلى {{ currentItem.mentions.length }} جهة</p>
          </template>
        </div>

        <!-- bottom action bar -->
        <div class="absolute bottom-0 inset-x-0 z-10 bg-gradient-to-t from-black/85 via-black/60 to-transparent pt-8 pb-4 px-4">
          <!-- quick reactions -->
          <div v-if="!currentIsMine" class="flex items-center justify-center gap-2 mb-2.5">
            <button
              v-for="em in REACT_EMOJIS"
              :key="em"
              @click.stop="reactTo(em)"
              class="w-10 h-10 rounded-full flex items-center justify-center text-xl transition-all hover:scale-125"
              :class="currentItem?.my_reaction === em ? 'bg-[#00a884]/30 scale-110 ring-1 ring-[#00a884]' : 'bg-white/10 hover:bg-white/20'"
            >{{ em }}</button>
          </div>

          <!-- mine: viewers + actions row -->
          <div v-if="currentIsMine" class="flex items-center justify-center gap-3 mb-1">
            <button @click.stop="openViewers" class="flex items-center gap-1.5 px-4 py-2 rounded-full bg-white/10 hover:bg-white/20 text-[var(--wa-text)] text-xs font-bold">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
              المشاهدون {{ viewersCount !== null ? '(' + viewersCount + ')' : '' }}
            </button>
            <button @click.stop="forwardPicker = true" class="flex items-center gap-1.5 px-4 py-2 rounded-full bg-white/10 hover:bg-white/20 text-[var(--wa-text)] text-xs font-bold">{{ $tl('↪ تمرير لمحادثة') }}</button>
            <button v-if="!currentItem?.deleted_at" @click.stop="deleteCurrentStatus" class="flex items-center gap-1.5 px-4 py-2 rounded-full bg-red-500/20 hover:bg-red-500/30 text-red-300 text-xs font-bold">{{ $tl('🗑 حذف') }}</button>
          </div>

          <!-- contacts: reply input -->
          <div v-else class="flex items-center gap-2 max-w-2xl mx-auto">
            <button @click.stop="forwardPicker = true" class="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-[var(--wa-text)] flex items-center justify-center shrink-0" :title="$tl('تمرير لمحادثة')">
              <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z"/></svg>
            </button>
            <input
              v-model="replyText"
              @keydown.enter="sendReply"
              @click.stop
              :placeholder="$tl('رد على الحالة…')"
              class="flex-1 rounded-full bg-white/10 border border-white/20 px-4 py-2.5 text-sm text-[var(--wa-text)] placeholder-white/50 focus:outline-none focus:border-[#00a884]"
              dir="auto"
            />
            <button
              @click.stop="sendReply"
              :disabled="!replyText.trim() || replySending"
              class="w-10 h-10 rounded-full bg-[#00a884] text-[var(--wa-bg)] flex items-center justify-center shrink-0 disabled:opacity-40"
            >
              <span v-if="replySending" class="wx-spinner w-4 h-4" style="border-top-color:#111b21;border-color:rgba(17,27,33,.3)"></span>
              <svg v-else class="w-5 h-5 -scale-x-100" fill="currentColor" viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════════ Viewers sheet ═══════════ -->
    <Teleport to="body">
      <div v-if="viewersSheet" class="fixed inset-0 z-[98] bg-black/60 flex items-end sm:items-center justify-center" @click.self="viewersSheet = false">
        <div class="w-full max-w-md bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[70vh]">
          <div class="px-4 py-3 border-b border-[var(--wa-hairline)] flex items-center justify-between">
            <h3 class="font-bold">المشاهدون ({{ viewersList.length }})</h3>
            <button @click="viewersSheet = false" class="text-[var(--wa-meta)] hover:text-[var(--wa-text)] p-1">✕</button>
          </div>
          <div class="flex-1 overflow-y-auto">
            <div v-if="viewersLoading" class="p-8 flex justify-center"><span class="wx-spinner w-6 h-6"></span></div>
            <p v-else-if="!viewersList.length" class="text-center text-xs text-[var(--wa-meta)] py-8">{{ $tl('لسه محدش شافها') }}</p>
            <div v-for="v in viewersList" :key="v.viewer_phone" class="flex items-center gap-3 px-4 py-2.5 border-b border-[rgb(var(--wa-hairline-rgb)/0.4)]">
              <div class="w-9 h-9 rounded-full bg-[var(--wa-hairline)] overflow-hidden flex items-center justify-center text-xs font-bold text-[var(--wa-text-sub)] shrink-0">
                <img v-if="v.avatar" :src="v.avatar" class="w-full h-full object-cover" />
                <span v-else>{{ (v.name || '?')[0] }}</span>
              </div>
              <div class="flex-1 min-w-0">
                <p class="text-sm font-bold truncate">{{ v.name }}</p>
                <p class="text-[11px] text-[var(--wa-meta)]">{{ relTime(v.viewed_at) }}</p>
              </div>
              <span v-if="v.reaction" class="text-lg" :title="$tl('تفاعل')">{{ v.reaction }}</span>
              <span v-if="v.liked_at" class="text-red-400" :title="$tl('أعجبته')">❤️</span>
            </div>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ═══════════ Forward picker ═══════════ -->
    <Teleport to="body">
      <div v-if="forwardPicker" class="fixed inset-0 z-[99] bg-black/60 flex items-center justify-center p-4" @click.self="forwardPicker = false">
        <div class="w-full max-w-md bg-[var(--wa-elev)] border border-[var(--wa-hairline)] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[75vh]">
          <div class="px-4 py-3 border-b border-[var(--wa-hairline)] flex items-center justify-between">
            <h3 class="font-bold">{{ $tl('تمرير الحالة إلى…') }}</h3>
            <button @click="forwardPicker = false" class="text-[var(--wa-meta)] hover:text-[var(--wa-text)] p-1">✕</button>
          </div>
          <div class="p-3">
            <input v-model="fwdQuery" :placeholder="$tl('دوّر في المحادثات…')" class="w-full rounded-lg bg-[var(--wa-bg)] border border-[var(--wa-hairline)] px-3 py-2 text-sm focus:outline-none focus:border-[#00a884]" />
          </div>
          <div class="flex-1 overflow-y-auto px-2 pb-3">
            <div v-if="fwdLoading" class="p-6 flex justify-center"><span class="wx-spinner w-6 h-6"></span></div>
            <button
              v-for="c in filteredFwdConvs"
              :key="c.id"
              @click="forwardTo(c)"
              :disabled="forwarding"
              class="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-[var(--wa-hairline)] text-right disabled:opacity-50"
            >
              <div class="w-9 h-9 rounded-full bg-[var(--wa-hairline)] flex items-center justify-center text-xs font-bold text-[var(--wa-text-sub)] shrink-0">{{ (c.contact_name || '؟').slice(0, 2) }}</div>
              <span class="flex-1 text-sm font-bold truncate">{{ c.contact_name || '+' + c.contact_phone }}</span>
              <span v-if="c.is_group" class="text-[10px] text-violet-300">{{ $tl('مجموعة') }}</span>
            </button>
            <p v-if="!fwdLoading && !filteredFwdConvs.length" class="text-center text-xs text-[var(--wa-meta)] py-6">{{ $tl('لا توجد محادثات مطابقة') }}</p>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, h, watch } from 'vue';
import MediaComposer from '@/components/crm/media/MediaComposer.vue';
import crm from '@/services/crm';
import { getEcho, crmChannelName } from '@/services/realtime';
import { dateLocale } from '@/i18n';

// ── constants ──────────────────────────────────────────────────────────
const BG_COLORS = [
  '#075E54', '#1BAA55', '#34B7F1', '#00A0F2', '#5856D6', '#7B61FF',
  '#9E1BC7', '#C9007A', '#E53935', '#F9670D', '#FAAD00', '#6D7175',
  'var(--wa-bg-deep)', '#4285F4', '#128C7E', '#8D6E63', '#546E7A', '#D81B60',
];
const FONTS = [
  { css: { fontWeight: '400' } },
  { css: { fontWeight: '700' } },
  { css: { fontFamily: 'monospace', fontWeight: '700' } },
  { css: { fontStyle: 'italic', fontWeight: '500' } },
  { css: { fontFamily: 'Georgia, serif', fontWeight: '700' } },
];
// engine font enum mirrors WhatsApp's extendedTextMessage font field.
const FONT_ENUM = [0, 6, 10, 1, 9];
const REACT_EMOJIS = ['❤️', '👍', '😂', '😮', '😢', '🙏'];

// ── ring component ─────────────────────────────────────────────────────
const StatusRing = (props) => {
  const segs = Math.max(1, Math.min(props.count || 1, 10));
  const color = props.seen ? 'var(--wa-meta)' : '#00a884';
  const stops = [];
  for (let i = 0; i < segs; i++) {
    const a = (360 / segs) * i + 2;
    const b = (360 / segs) * (i + 1) - 2;
    stops.push(`${color} ${a}deg ${b}deg`, `transparent ${b}deg ${b + 0.01}deg`);
  }
  const ring = { background: `conic-gradient(${stops.join(',')})` };
  return h('div', { class: 'relative w-14 h-14 rounded-full p-[3px] shrink-0', style: ring }, [
    h('div', { class: 'w-full h-full rounded-full overflow-hidden bg-[var(--wa-hairline)] border-[3px] border-[var(--wa-bg)] flex items-center justify-center text-lg font-bold text-[var(--wa-text-sub)]' }, [
      props.avatar ? h('img', { src: props.avatar, class: 'w-full h-full object-cover' }) : h('span', (props.name || '?')[0]),
    ]),
  ]);
};
StatusRing.props = ['count', 'avatar', 'name', 'seen'];

// ── list state ─────────────────────────────────────────────────────────
const loading = ref(false);
const loaded = ref(false);
const mine = ref([]);
const recent = ref([]);
const viewed = ref([]);
const muted = ref([]);
const mutedOpen = ref(false);
const serverPrivacy = ref({ mode: 'contacts', list: [] });
const ringMenu = ref(null);
const windowH = window.innerHeight;

// ── viewer state ───────────────────────────────────────────────────────
const viewer = ref({ group: null, idx: 0 });
const segProgress = ref(0);
const viewerMenuOpen = ref(false);
const replyText = ref('');
const replySending = ref(false);
const viewersSheet = ref(false);
const viewersList = ref([]);
const viewersCount = ref(null);
const viewersLoading = ref(false);
const forwardPicker = ref(false);
const fwdQuery = ref('');
const fwdConvs = ref([]);
const fwdLoading = ref(false);
const forwarding = ref(false);
let segTimer = null;
let segStart = 0;
let crmChannel = null;
let pollTimer = null;

// ── composer state ─────────────────────────────────────────────────────
const composer = ref({
  open: false, mode: 'text', text: '', caption: '', bgIdx: 0, fontIdx: 0,
  file: null, previewUrl: null, mentions: [], privacy: { mode: 'contacts', list: [] },
  posting: false, error: '',
});
const mediaEditorFile = ref(null);
const privacyModal = ref(false);
const mentionModal = ref(false);
const contactQuery = ref('');
const contactsPool = ref([]);
const recorder = ref({ recording: false });
const recSeconds = ref(0);
let mediaRecorder = null;
let recChunks = [];
let recTimer = null;

const privacyOptions = [
  { key: 'contacts', label: 'جهات اتصالي', hint: 'كل جهات الاتصال تشوف الحالة' },
  { key: 'except', label: 'جهات اتصالي ما عدا…', hint: 'الكل ما عدا اللي هتختارهم' },
  { key: 'only', label: 'مشاركة فقط مع…', hint: 'اللي هتختارهم بس اللي يشوفوها' },
];

// ── computed ───────────────────────────────────────────────────────────
const totalItems = computed(() => mine.value.length + recent.value.reduce((n, g) => n + g.count, 0) + viewed.value.reduce((n, g) => n + g.count, 0));
const totalContacts = computed(() => recent.value.length + viewed.value.length + (mine.value.length ? 1 : 0));
const mineDeletedCount = computed(() => mine.value.filter((i) => i.deleted_at).length);
const mineGroup = computed(() => mine.value.length ? {
  poster_phone: 'me', poster_name: 'حالاتي', poster_avatar: myAvatar.value,
  count: mine.value.length, latest_at: mine.value[0].posted_at, items: mine.value,
} : null);
const myAvatar = computed(() => mine.value[0]?.poster_avatar || null);
const currentItem = computed(() => viewer.value.group?.items?.[viewer.value.idx] || null);
const currentIsMine = computed(() => !!currentItem.value?.is_mine);
const isPosterMuted = computed(() => viewer.value.group && muted.value.some((g) => g.poster_phone === viewer.value.group.poster_phone));

const composerModeTitle = computed(() => ({
  text: 'حالة نصية', image: 'حالة صورة', video: 'حالة فيديو', voice: 'حالة صوتية',
}[composer.value.mode] || 'حالة جديدة'));

const composerValid = computed(() => {
  const c = composer.value;
  if (c.mode === 'text') return !!c.text.trim();
  return !!c.file;
});

const privacyLabel = computed(() => {
  const p = composer.value.privacy;
  if (p.mode === 'except') return `جهاتي ما عدا ${p.list.length}`;
  if (p.mode === 'only') return `فقط مع ${p.list.length}`;
  return 'جهات اتصالي';
});

const filteredContacts = computed(() => {
  const q = contactQuery.value.trim().toLowerCase();
  const pool = contactsPool.value;
  if (!q) return pool.slice(0, 100);
  return pool.filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q.replace(/\D/g, ''))).slice(0, 100);
});

const filteredFwdConvs = computed(() => {
  const q = fwdQuery.value.trim().toLowerCase();
  if (!q) return fwdConvs.value.slice(0, 80);
  return fwdConvs.value.filter((c) =>
    (c.contact_name || '').toLowerCase().includes(q) || (c.contact_phone || '').includes(q.replace(/\D/g, ''))
  ).slice(0, 80);
});

// ── helpers ────────────────────────────────────────────────────────────
const itemSrc = (it) => {
  if (!it) return null;
  if (it.media_url) return it.media_url;
  if (it.has_lazy_media) return `/api/crm/status-media/${it.id}?token=${encodeURIComponent(crm.getToken() || '')}`;
  return null;
};

const relTime = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  const diff = Date.now() - d.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'الآن';
  if (mins < 60) return `منذ ${mins} دقيقة`;
  const hrs = Math.floor(mins / 60);
  const isToday = d.toDateString() === new Date().toDateString();
  const hm = d.toLocaleTimeString(dateLocale(), { hour: 'numeric', minute: '2-digit' });
  if (isToday) return `اليوم ${hm}`;
  if (hrs < 24) return `أمس ${hm}`;
  return d.toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' }) + ' ' + hm;
};

const fontStyle = (idx) => FONTS[idx]?.css || {};

const mentionName = (phone) => {
  const c = contactsPool.value.find((x) => x.phone === phone);
  return c ? c.name : phone;
};

// ── data loading ───────────────────────────────────────────────────────
const load = async (manual = false) => {
  if (loading.value) return;
  loading.value = true;
  try {
    const res = await crm.client().get('/statuses');
    if (res.data?.success) {
      mine.value = res.data.mine || [];
      recent.value = res.data.recent || [];
      viewed.value = res.data.viewed || [];
      muted.value = res.data.muted || [];
      if (res.data.privacy) serverPrivacy.value = res.data.privacy;
      loaded.value = true;
      if (viewer.value.group && !viewer.value.group.__lazy) {
        const all = [...mine.value, ...recent.value.flatMap((g) => g.items || []), ...viewed.value.flatMap((g) => g.items || []), ...muted.value.flatMap((g) => g.items || [])];
        const ids = new Set(viewer.value.group.items.map((i) => i.id));
        const fresh = all.filter((i) => ids.has(i.id));
        if (fresh.length) {
          const curId = currentItem.value?.id;
          viewer.value.group = { ...viewer.value.group, items: fresh };
          viewer.value.idx = Math.max(0, fresh.findIndex((i) => i.id === curId));
        } else {
          closeViewer();
        }
      }
    }
  } catch (e) {
    console.error('statuses load failed', e);
  } finally {
    loading.value = false;
  }
};

const loadContactsPool = async () => {
  if (contactsPool.value.length) return;
  try {
    const res = await crm.getConversations({ per_page: 200, include_groups: false });
    contactsPool.value = (res.conversations || [])
      .filter((c) => !c.is_group && c.contact_phone)
      .map((c) => ({ name: c.contact_name || '+' + c.contact_phone, phone: String(c.contact_phone).replace(/\D/g, '') }))
      .filter((c) => c.phone);
  } catch {}
};

// ── mute / unmute ──────────────────────────────────────────────────────
const mutePoster = async (phone) => {
  try {
    await crm.client().post('/statuses/mute', { poster_phone: phone });
    load();
  } catch {}
};
const unmutePoster = async (phone) => {
  try {
    await crm.client().post('/statuses/unmute', { poster_phone: phone });
    load();
  } catch {}
};
const toggleMuteFromViewer = () => {
  viewerMenuOpen.value = false;
  const phone = viewer.value.group?.poster_phone;
  if (!phone || phone === 'me') return;
  if (isPosterMuted.value) unmutePoster(phone); else mutePoster(phone);
};

// ── composer ───────────────────────────────────────────────────────────
const openComposer = (mode) => {
  const c = composer.value;
  c.open = true;
  c.mode = mode === 'media' ? 'image' : mode;
  c.text = '';
  c.caption = '';
  c.file = null;
  c.previewUrl = null;
  c.mentions = [];
  c.privacy = JSON.parse(JSON.stringify(serverPrivacy.value || { mode: 'contacts', list: [] }));
  c.error = '';
  c.posting = false;
  recSeconds.value = 0;
  loadContactsPool();
};

const closeComposer = () => {
  if (recorder.value.recording) stopRecording(true);
  composer.value.open = false;
};

const onComposerFile = (ev) => {
  const f = ev.target.files?.[0];
  if (!f) return;
  ev.target.value = '';
  // Images/videos open the full editor (crop/draw/text/emoji/trim/HD) —
  // privacy + mentions ride its footer via the slot below.
  mediaEditorFile.value = f;
};

// Editor confirmed — post the status with caption + edit_spec baked in.
const submitMediaStatus = async ({ caption: cap, editSpec }) => {
  const f = mediaEditorFile.value;
  if (!f) return;
  const c = composer.value;
  c.posting = true;
  c.error = '';
  try {
    const fd = new FormData();
    fd.append('type', c.mode);
    fd.append('file', f);
    if (cap) fd.append('caption', cap);
    if (editSpec) fd.append('edit_spec', JSON.stringify(editSpec));
    fd.append('privacy[mode]', c.privacy.mode);
    (c.privacy.list || []).forEach((p, i) => fd.append(`privacy[list][${i}]`, p));
    c.mentions.forEach((m, i) => fd.append(`mentions[${i}]`, m));
    const res = await crm.client().post('/statuses', fd, { timeout: 180000 });
    if (res.data?.success) {
      mediaEditorFile.value = null;
      closeComposer();
      load();
    } else {
      c.error = res.data?.message || 'فشل نشر الحالة';
      mediaEditorFile.value = null;
    }
  } catch (e) {
    c.error = e?.response?.data?.message || 'فشل نشر الحالة — حاول تاني';
    mediaEditorFile.value = null;
  } finally {
    c.posting = false;
  }
};

// voice recording
const startRecording = async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recChunks = [];
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (e) => { if (e.data.size) recChunks.push(e.data); };
    mediaRecorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const mime = mediaRecorder.mimeType || 'audio/webm';
      const blob = new Blob(recChunks, { type: mime });
      if (blob.size > 500) {
        const ext = mime.includes('ogg') ? 'ogg' : 'webm';
        composer.value.file = new File([blob], `voice.${ext}`, { type: mime });
        if (composer.value.previewUrl) URL.revokeObjectURL(composer.value.previewUrl);
        composer.value.previewUrl = URL.createObjectURL(blob);
      }
    };
    mediaRecorder.start();
    recorder.value.recording = true;
    recSeconds.value = 0;
    recTimer = setInterval(() => { recSeconds.value++; }, 1000);
  } catch {
    composer.value.error = 'المتصفح رفض الميكروفون — تأكد من الإذن';
  }
};
const stopRecording = (discard = false) => {
  clearInterval(recTimer);
  recorder.value.recording = false;
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    if (discard) {
      mediaRecorder.onstop = () => mediaRecorder.stream?.getTracks?.().forEach?.((t) => t.stop());
    }
    mediaRecorder.stop();
  }
};

const togglePrivacyContact = (phone) => {
  const list = composer.value.privacy.list;
  const i = list.indexOf(phone);
  if (i >= 0) list.splice(i, 1); else list.push(phone);
};
const toggleMention = (phone) => {
  const list = composer.value.mentions;
  const i = list.indexOf(phone);
  if (i >= 0) list.splice(i, 1);
  else if (list.length < 5) list.push(phone);
};

const submitComposer = async () => {
  const c = composer.value;
  if (!composerValid.value || c.posting) return;
  c.posting = true;
  c.error = '';
  try {
    const fd = new FormData();
    fd.append('type', c.mode);
    if (c.mode === 'text') {
      fd.append('text', c.text.trim());
      fd.append('background_color', BG_COLORS[c.bgIdx]);
      fd.append('font', String(FONT_ENUM[c.fontIdx] ?? 0));
    } else {
      fd.append('file', c.file);
      if (c.caption.trim()) fd.append('caption', c.caption.trim());
    }
    fd.append('privacy[mode]', c.privacy.mode);
    (c.privacy.list || []).forEach((p, i) => fd.append(`privacy[list][${i}]`, p));
    c.mentions.forEach((m, i) => fd.append(`mentions[${i}]`, m));
    const res = await crm.client().post('/statuses', fd, { timeout: 120000 });
    if (res.data?.success) {
      closeComposer();
      load();
    } else {
      c.error = res.data?.message || 'فشل نشر الحالة';
    }
  } catch (e) {
    c.error = e?.response?.data?.message || 'فشل نشر الحالة — حاول تاني';
  } finally {
    c.posting = false;
  }
};

// ── viewer ─────────────────────────────────────────────────────────────
const markViewed = (it) => {
  if (!it || it.viewed_at || it.is_mine) return;
  it.viewed_at = new Date().toISOString();
  crm.client().post(`/statuses/${it.id}/view`).catch(() => {});
};

const startTimer = () => {
  clearInterval(segTimer);
  segProgress.value = 0;
  segStart = Date.now();
  const it = currentItem.value;
  if (!it || it.type === 'video' || it.type === 'audio' || it.type === 'voice') return;
  segTimer = setInterval(() => {
    segProgress.value = Math.min(100, ((Date.now() - segStart) / 6000) * 100);
    if (segProgress.value >= 100) nextItem();
  }, 100);
};
const pauseTimer = () => { clearInterval(segTimer); segProgress.value = 0; };

const openViewer = async (group) => {
  if (!group || !group.count) return;
  let g = group;
  if (!g.items?.length || g.items.length < g.count) {
    try {
      const params = g.poster_phone === 'me'
        ? { mine: 1 }
        : { poster_phone: g.poster_phone };
      const res = await crm.client().get('/statuses/items', { params });
      if (res.data?.success && res.data.items?.length) {
        g = { ...g, items: res.data.items, __lazy: true };
      }
    } catch {}
  }
  if (!g.items?.length) return;
  viewer.value = { group: g, idx: 0 };
  replyText.value = '';
  viewerMenuOpen.value = false;
  markViewed(currentItem.value);
  startTimer();
};
const closeViewer = () => {
  clearInterval(segTimer);
  viewer.value = { group: null, idx: 0 };
  segProgress.value = 0;
  viewersCount.value = null;
  load();
};
const nextItem = () => {
  if (!viewer.value.group) return;
  if (viewer.value.idx < viewer.value.group.items.length - 1) {
    viewer.value.idx++;
    markViewed(currentItem.value);
    startTimer();
  } else {
    closeViewer();
  }
};
const prevItem = () => {
  if (viewer.value.idx > 0) {
    viewer.value.idx--;
    markViewed(currentItem.value);
    startTimer();
  } else {
    startTimer();
  }
};
const onContentClick = () => {};

const copyText = () => {
  if (currentItem.value?.body) {
    navigator.clipboard?.writeText(currentItem.value.body).catch(() => {});
  }
  viewerMenuOpen.value = false;
};

// ── status actions ─────────────────────────────────────────────────────
const sendReply = async () => {
  const text = replyText.value.trim();
  if (!text || !currentItem.value || replySending.value) return;
  replySending.value = true;
  pauseTimer();
  try {
    const res = await crm.client().post(`/statuses/${currentItem.value.id}/reply`, { text });
    if (res.data?.success) {
      replyText.value = '';
    } else {
      alert(res.data?.message || 'فشل إرسال الرد');
    }
  } catch (e) {
    alert(e?.response?.data?.message || 'فشل إرسال الرد');
  } finally {
    replySending.value = false;
    startTimer();
  }
};

const reactTo = async (emoji) => {
  const it = currentItem.value;
  if (!it || it.is_mine) return;
  const next = it.my_reaction === emoji ? '' : emoji;
  it.my_reaction = next || null;
  pauseTimer();
  try {
    await crm.client().post(`/statuses/${it.id}/react`, { emoji: next });
  } catch {}
  startTimer();
};

const deleteCurrentStatus = async () => {
  const it = currentItem.value;
  if (!it || !it.is_mine) return;
  if (!confirm('تحذف الحالة دي عند كل الناس؟')) return;
  viewerMenuOpen.value = false;
  try {
    const res = await crm.client().delete(`/statuses/${it.id}`);
    if (res.data?.success) {
      it.deleted_at = new Date().toISOString();
      load();
    } else {
      alert(res.data?.message || 'الحذف فشل');
    }
  } catch (e) {
    alert(e?.response?.data?.message || 'الحذف فشل');
  }
};

const openViewers = async () => {
  const it = currentItem.value;
  if (!it || !it.is_mine) return;
  viewersSheet.value = true;
  viewersLoading.value = true;
  pauseTimer();
  try {
    const res = await crm.client().get(`/statuses/${it.id}/viewers`);
    viewersList.value = res.data?.viewers || [];
    viewersCount.value = res.data?.count ?? viewersList.value.length;
  } catch {
    viewersList.value = [];
  } finally {
    viewersLoading.value = false;
  }
};
watch(viewersSheet, (v) => { if (!v && viewer.value.group) startTimer(); });

// forward picker
const loadFwdConvs = async () => {
  if (fwdConvs.value.length) return;
  fwdLoading.value = true;
  try {
    const res = await crm.getConversations({ per_page: 150, include_groups: true });
    fwdConvs.value = res.conversations || [];
  } catch {} finally {
    fwdLoading.value = false;
  }
};
watch(forwardPicker, (v) => {
  if (v) { pauseTimer(); loadFwdConvs(); }
  else if (viewer.value.group) startTimer();
});

const forwardTo = async (conv) => {
  const it = currentItem.value;
  if (!it || forwarding.value) return;
  forwarding.value = true;
  try {
    const res = await crm.client().post(`/statuses/${it.id}/forward`, { conversation_id: conv.id });
    if (res.data?.success) {
      forwardPicker.value = false;
    } else {
      alert(res.data?.message || 'التمرير فشل');
    }
  } catch (e) {
    alert(e?.response?.data?.message || 'التمرير فشل');
  } finally {
    forwarding.value = false;
  }
};

// ── realtime ───────────────────────────────────────────────────────────
const handleRealtime = (ev) => {
  const type = ev?.type;
  const data = ev?.data || {};
  if (type === 'status.new' && data.status) {
    load();
    return;
  }
  if (type === 'status.deleted') {
    const all = [...mine.value, ...recent.value.flatMap((g) => g.items || []), ...viewed.value.flatMap((g) => g.items || [])];
    const it = all.find((i) => i.id === data.status_id);
    if (it) it.deleted_at = new Date().toISOString(); else load();
    return;
  }
  if (type === 'status.media') {
    const all = [...mine.value, ...recent.value.flatMap((g) => g.items || []), ...viewed.value.flatMap((g) => g.items || [])];
    const it = all.find((i) => i.id === data.status_id);
    if (it) it.media_url = data.media_url;
  }
};

const onKey = (e) => {
  if (composer.value.open) {
    if (e.key === 'Escape') closeComposer();
    return;
  }
  if (!viewer.value.group) return;
  if (e.key === 'Escape') closeViewer();
  else if (e.key === 'ArrowLeft') nextItem();
  else if (e.key === 'ArrowRight') prevItem();
};

onMounted(async () => {
  await load();
  const echo = getEcho();
  const channel = crmChannelName();
  if (echo && channel) {
    crmChannel = echo.private(channel).listen('.crm.event', handleRealtime);
  }
  pollTimer = setInterval(() => { if (!viewer.value.group && !composer.value.open) load(); }, 30000);
  window.addEventListener('keydown', onKey);
});

onUnmounted(() => {
  clearInterval(segTimer);
  clearInterval(pollTimer);
  clearInterval(recTimer);
  window.removeEventListener('keydown', onKey);
  if (crmChannel) {
    try { crmChannel.stopListening('.crm.event', handleRealtime); } catch {}
  }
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
