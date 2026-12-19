<template>
  <div class="h-full overflow-y-auto p-4 md:p-8 space-y-6">
    <!-- Header -->
    <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
      <div>
        <h1 class="text-2xl md:text-3xl font-black text-[var(--wa-text)]">{{ $tl('فريق خدمة العملاء') }}</h1>
        <p class="text-[var(--wa-meta)] text-sm mt-1">{{ $tl('أضف أعضاء فريقك وحدد الأجهزة وأرقام الواتساب المتاحة لكل عضو للرد على العملاء') }}</p>
      </div>

      <button
        @click="openAddModal"
        class="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm shadow-lg shadow-emerald-600/20 transition-all self-start sm:self-auto"
      >
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z"/></svg>
        <span>{{ $tl('إضافة عضو جديد للفريق') }}</span>
      </button>
    </div>

    <!-- Info Banner -->
    <div class="p-4 rounded-2xl bg-[rgb(var(--wa-surface-rgb)/0.8)] border border-[rgb(var(--wa-hairline-rgb)/0.8)] flex items-start gap-3">
      <div class="w-9 h-9 rounded-xl bg-indigo-500/10 text-indigo-400 flex items-center justify-center shrink-0 mt-0.5">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
      </div>
      <div class="text-xs text-[var(--wa-text-sub)] space-y-1">
        <p class="font-bold text-[var(--wa-text)] text-sm">{{ $tl('كيف يسجل أعضاء الفريق دخولهم؟') }}</p>
        <p>{{ $tl('يسجل الموظف دخوله مباشرة من نفس صفحة تسجيل الدخول') }} <span class="text-emerald-400 font-mono font-bold" dir="ltr">/crm</span> {{ $tl('بالبريد وكلمة المرور التي تحددها له هنا. وسيفتح له نظام الشات مباشرة بالأجهزة المخصصة له.') }}</p>
      </div>
    </div>

    <!-- Groups Section -->
    <div class="space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="text-lg font-bold text-[var(--wa-text)]">{{ $tl('المجموعات') }}</h2>
        <button
          @click="openGroupModal()"
          class="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[var(--wa-surface)] hover:bg-[var(--wa-surface-alt)] border border-[var(--wa-hairline)] text-[var(--wa-text)] font-bold text-xs transition-all"
        >
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
          <span>{{ $tl('مجموعة جديدة') }}</span>
        </button>
      </div>

      <div v-if="groups.length === 0" class="p-5 rounded-2xl bg-[rgb(var(--wa-surface-rgb)/0.4)] border border-dashed border-[var(--wa-hairline)] text-sm text-[var(--wa-meta)]">
        {{ $tl('مفيش مجموعات لسه — أنشئ مجموعة (مثلاً "محل المهندسين") وعيّن لها أجهزة، وبعدها ضيف الموظفين ليها من نموذج الموظف. كل موظفين المجموعة بيشوفوا نفس الشاتات.') }}
      </div>

      <div v-else class="bg-[rgb(var(--wa-surface-rgb)/0.8)] border border-[rgb(var(--wa-hairline-rgb)/0.8)] rounded-2xl overflow-hidden">
        <div class="overflow-x-auto">
          <table class="w-full text-sm min-w-[640px]">
            <thead>
              <tr class="border-b border-[rgb(var(--wa-hairline-rgb)/0.8)] text-[var(--wa-meta)] text-[11px]">
                <th class="text-right font-bold px-5 py-3.5">{{ $tl('المجموعة') }}</th>
                <th class="text-center font-bold px-4 py-3.5">{{ $tl('الموظفين') }}</th>
                <th class="text-right font-bold px-4 py-3.5">{{ $tl('الأجهزة') }}</th>
                <th class="text-center font-bold px-4 py-3.5">{{ $tl('إجراءات') }}</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="g in groups" :key="g.id">
                <tr
                  @click="toggleGroupDetails(g.id)"
                  class="border-b border-[rgb(var(--wa-hairline-rgb)/0.6)] hover:bg-[rgb(var(--wa-surface-alt-rgb)/0.3)] cursor-pointer transition-colors"
                  :class="{ 'bg-[rgb(var(--wa-surface-alt-rgb)/0.2)]': expandedGroupId === g.id }"
                >
                  <!-- Group -->
                  <td class="px-5 py-3.5">
                    <div class="flex items-center gap-3">
                      <svg
                        class="w-4 h-4 text-[var(--wa-meta)] transition-transform shrink-0"
                        :class="{ '-rotate-90 text-emerald-400': expandedGroupId === g.id }"
                        fill="none" stroke="currentColor" viewBox="0 0 24 24"
                      ><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7"/></svg>
                      <div class="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center shrink-0">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
                      </div>
                      <span class="font-bold text-[var(--wa-text)] whitespace-nowrap">{{ g.name }}</span>
                    </div>
                  </td>

                  <!-- Members count -->
                  <td class="px-4 py-3.5 text-center">
                    <span class="px-2.5 py-1 rounded-full bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 text-[11px] font-bold whitespace-nowrap">
                      {{ g.agents_count }} موظف
                    </span>
                  </td>

                  <!-- Devices -->
                  <td class="px-4 py-3.5">
                    <div class="flex flex-wrap gap-1 max-w-[260px]">
                      <template v-if="!g.session_ids || g.session_ids.length === 0">
                        <span class="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[11px] font-bold">{{ $tl('كل الأجهزة') }}</span>
                      </template>
                      <template v-else>
                        <span
                          v-for="sid in g.session_ids.slice(0, 3)"
                          :key="sid"
                          class="px-2 py-0.5 rounded-md bg-[var(--wa-surface-alt)] text-[var(--wa-text)] text-[11px] font-bold whitespace-nowrap"
                        >
                          {{ getDeviceName(sid) }}
                        </span>
                        <span v-if="g.session_ids.length > 3" class="text-[var(--wa-meta)] text-[11px] font-bold">
                          +{{ g.session_ids.length - 3 }}
                        </span>
                      </template>
                    </div>
                  </td>

                  <!-- Actions -->
                  <td class="px-4 py-3.5">
                    <div class="flex items-center justify-center gap-1.5">
                      <button
                        @click.stop="openGroupModal(g)"
                        class="px-2.5 py-1.5 rounded-lg bg-[var(--wa-surface-alt)] hover:bg-[var(--wa-hairline)] text-[var(--wa-text)] text-[11px] font-bold transition-colors whitespace-nowrap"
                      >
                        {{ $tl('تعديل') }}
                      </button>
                      <button
                        @click.stop="removeGroup(g.id)"
                        class="text-rose-400 hover:text-rose-300 p-1.5 rounded-lg hover:bg-rose-500/10 transition-colors"
                        :title="$tl('حذف المجموعة')"
                      >
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                      </button>
                    </div>
                  </td>
                </tr>

                <!-- Expanded: group members & devices -->
                <tr v-if="expandedGroupId === g.id" class="border-b border-[rgb(var(--wa-hairline-rgb)/0.6)] bg-[rgb(var(--wa-bg-rgb)/0.4)]">
                  <td colspan="4" class="px-5 py-4">
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <!-- Members -->
                      <div class="rounded-2xl bg-[rgb(var(--wa-surface-rgb)/0.6)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] p-3">
                        <p class="text-[11px] font-bold text-[var(--wa-meta)] mb-2">موظفين المجموعة ({{ groupMembers(g.id).length }})</p>
                        <div v-if="groupMembers(g.id).length === 0" class="text-xs text-[var(--wa-meta)] py-3 text-center">
                          {{ $tl('مفيش موظفين في المجموعة دي لسه — عيّنهم من نموذج الموظف.') }}
                        </div>
                        <div v-else class="space-y-1.5">
                          <div
                            v-for="m in groupMembers(g.id)"
                            :key="m.id"
                            class="flex items-center justify-between gap-2 p-2 rounded-xl bg-[rgb(var(--wa-bg-rgb)/0.5)] border border-[var(--wa-hairline)]"
                          >
                            <div class="flex items-center gap-2 min-w-0">
                              <div class="w-7 h-7 rounded-lg bg-gradient-to-tr from-indigo-600 to-sky-500 text-white font-bold flex items-center justify-center text-[10px] shrink-0">
                                {{ m.name ? m.name.trim().charAt(0) : 'A' }}
                              </div>
                              <div class="min-w-0">
                                <p class="text-xs font-bold text-[var(--wa-text)] truncate">{{ m.name }}</p>
                                <p class="text-[10px] text-[var(--wa-meta)] font-mono truncate" dir="ltr">{{ m.email }}</p>
                              </div>
                            </div>
                            <div class="flex items-center gap-1.5 shrink-0">
                              <span
                                class="px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap"
                                :class="m.status === 'active' ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' : 'bg-rose-500/10 text-rose-400 border border-rose-500/20'"
                              >
                                {{ m.status === 'active' ? 'نشط' : 'معطل' }}
                              </span>
                              <button
                                @click.stop="openAgentConversations(m)"
                                class="px-2 py-1 rounded-lg bg-sky-600/15 text-sky-300 hover:bg-sky-600/30 text-[10px] font-bold transition-colors"
                                :title="$tl('عرض المحادثات المفتوحة')"
                              >
                                {{ $tl('المحادثات') }}
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>

                      <!-- Devices -->
                      <div class="rounded-2xl bg-[rgb(var(--wa-surface-rgb)/0.6)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] p-3">
                        <p class="text-[11px] font-bold text-[var(--wa-meta)] mb-2">{{ $tl('أجهزة المجموعة') }}</p>
                        <div v-if="!g.session_ids || g.session_ids.length === 0" class="flex items-center gap-2 py-2">
                          <span class="px-2.5 py-1 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-xs font-bold">{{ $tl('كل الأجهزة') }}</span>
                          <span class="text-[10px] text-[var(--wa-meta)]">{{ $tl('أعضاء المجموعة بيشوفوا شاتات كل الأجهزة') }}</span>
                        </div>
                        <div v-else class="flex flex-wrap gap-1.5">
                          <span
                            v-for="sid in g.session_ids"
                            :key="sid"
                            class="px-2.5 py-1 rounded-md bg-[var(--wa-surface-alt)] text-[var(--wa-text)] text-xs font-bold"
                          >
                            {{ getDeviceName(sid) }}
                          </span>
                        </div>
                      </div>
                    </div>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- Agents Table / Grid -->
    <div v-if="loading" class="p-12 text-center text-[var(--wa-meta)] text-sm">
      {{ $tl('جاري تحميل فريق العمل...') }}
    </div>

    <div v-else-if="agents.length === 0" class="p-12 text-center bg-[rgb(var(--wa-surface-rgb)/0.4)] rounded-3xl border border-dashed border-[var(--wa-hairline)]">
      <div class="w-16 h-16 rounded-2xl bg-indigo-500/10 text-indigo-400 flex items-center justify-center mx-auto mb-4">
        <svg class="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
      </div>
      <h3 class="text-lg font-bold text-[var(--wa-text)]">{{ $tl('لم تقم بإضافة أي أعضاء بعد') }}</h3>
      <p class="text-sm text-[var(--wa-meta)] max-w-sm mx-auto mt-1">{{ $tl('أضف موظفي خدمة العملاء للبدء في إدارة وتوزيع المحادثات والرد السريع على العملاء') }}</p>
      <button
        @click="openAddModal"
        class="mt-5 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm shadow-lg shadow-emerald-600/20 transition-all"
      >
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
        <span>{{ $tl('إضافة أول موظف الآن') }}</span>
      </button>
    </div>

    <div v-else class="bg-[rgb(var(--wa-surface-rgb)/0.8)] border border-[rgb(var(--wa-hairline-rgb)/0.8)] rounded-2xl overflow-hidden">
      <div class="overflow-x-auto">
        <table class="w-full text-sm min-w-[980px]">
          <thead>
            <tr class="border-b border-[rgb(var(--wa-hairline-rgb)/0.8)] text-[var(--wa-meta)] text-[11px]">
              <th class="text-right font-bold px-5 py-3.5">{{ $tl('الموظف') }}</th>
              <th class="text-right font-bold px-4 py-3.5">{{ $tl('البريد الإلكتروني') }}</th>
              <th class="text-right font-bold px-4 py-3.5">{{ $tl('المجموعة') }}</th>
              <th class="text-right font-bold px-4 py-3.5">{{ $tl('الأجهزة المصرح بها') }}</th>
              <th class="text-center font-bold px-4 py-3.5">{{ $tl('المحادثات المفتوحة') }}</th>
              <th class="text-center font-bold px-4 py-3.5">{{ $tl('الحالة') }}</th>
              <th class="text-right font-bold px-4 py-3.5">{{ $tl('تاريخ الإضافة') }}</th>
              <th class="text-center font-bold px-4 py-3.5">{{ $tl('إجراءات') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="a in agents"
              :key="a.id"
              @click="openAgentConversations(a)"
              class="border-b border-[rgb(var(--wa-hairline-rgb)/0.6)] last:border-0 hover:bg-[rgb(var(--wa-surface-alt-rgb)/0.3)] cursor-pointer transition-colors"
            >
              <!-- Employee -->
              <td class="px-5 py-3.5">
                <div class="flex items-center gap-3">
                  <div class="w-9 h-9 rounded-xl bg-gradient-to-tr from-indigo-600 to-sky-500 text-white font-bold flex items-center justify-center text-xs shrink-0 shadow-md">
                    {{ a.name ? a.name.trim().charAt(0) : 'A' }}
                  </div>
                  <span class="font-bold text-[var(--wa-text)] whitespace-nowrap">{{ a.name }}</span>
                </div>
              </td>

              <!-- Email -->
              <td class="px-4 py-3.5">
                <span class="text-xs text-[var(--wa-meta)] font-mono" dir="ltr">{{ a.email }}</span>
              </td>

              <!-- Group -->
              <td class="px-4 py-3.5">
                <span v-if="a.group_name" class="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[11px] font-bold whitespace-nowrap">
                  {{ a.group_name }}
                </span>
                <span v-else class="text-[var(--wa-meta)] text-xs">—</span>
              </td>

              <!-- Devices -->
              <td class="px-4 py-3.5">
                <div class="flex flex-wrap gap-1 max-w-[220px]">
                  <template v-if="a.group_name">
                    <span class="px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 text-[11px] font-bold">{{ $tl('أجهزة المجموعة') }}</span>
                  </template>
                  <template v-else-if="!a.assigned_sessions || a.assigned_sessions.length === 0">
                    <span class="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[11px] font-bold">{{ $tl('كل الأجهزة') }}</span>
                  </template>
                  <template v-else>
                    <span
                      v-for="sid in a.assigned_sessions.slice(0, 3)"
                      :key="sid"
                      class="px-2 py-0.5 rounded-md bg-[var(--wa-surface-alt)] text-[var(--wa-text)] text-[11px] font-bold whitespace-nowrap"
                    >
                      {{ getDeviceName(sid) }}
                    </span>
                    <span v-if="a.assigned_sessions.length > 3" class="text-[var(--wa-meta)] text-[11px] font-bold">
                      +{{ a.assigned_sessions.length - 3 }}
                    </span>
                  </template>
                </div>
              </td>

              <!-- Open chats -->
              <td class="px-4 py-3.5 text-center">
                <button
                  @click.stop="openAgentConversations(a)"
                  class="px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors"
                  :class="(a.active_chats ?? 0) > 0 ? 'bg-sky-500/10 text-sky-300 border border-sky-500/20 hover:bg-sky-500/20' : 'bg-[rgb(var(--wa-surface-alt-rgb)/0.6)] text-[var(--wa-meta)] border border-[var(--wa-hairline)]'"
                  :title="$tl('عرض المحادثات المفتوحة')"
                >
                  {{ a.active_chats ?? 0 }}/{{ a.max_active_chats || 5 }}
                </button>
              </td>

              <!-- Status -->
              <td class="px-4 py-3.5 text-center">
                <span
                  class="px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap"
                  :class="a.status === 'active' ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' : 'bg-rose-500/10 text-rose-400 border border-rose-500/20'"
                >
                  {{ a.status === 'active' ? 'نشط' : 'معطل' }}
                </span>
              </td>

              <!-- Created at -->
              <td class="px-4 py-3.5">
                <span class="text-[11px] text-[var(--wa-meta)] whitespace-nowrap" dir="ltr">{{ formatDate(a.created_at) }}</span>
              </td>

              <!-- Actions -->
              <td class="px-4 py-3.5">
                <div class="flex items-center justify-center gap-1.5">
                  <button
                    @click.stop="openAgentConversations(a)"
                    class="px-2.5 py-1.5 rounded-lg bg-sky-600/15 text-sky-300 hover:bg-sky-600/30 text-[11px] font-bold transition-colors whitespace-nowrap"
                    :title="$tl('عرض المحادثات المفتوحة')"
                  >
                    {{ $tl('المحادثات') }}
                  </button>
                  <button
                    @click.stop="releaseAll(a)"
                    :disabled="!(a.active_chats > 0) || releasingAgentId === a.id"
                    class="px-2.5 py-1.5 rounded-lg bg-amber-600/15 text-amber-300 hover:bg-amber-600/30 text-[11px] font-bold transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                    :title="$tl('فصل كل المحادثات وإرجاعها للمتاحة')"
                  >
                    {{ $tl('فصل الكل') }}
                  </button>
                  <button
                    @click.stop="openEditModal(a)"
                    class="px-2.5 py-1.5 rounded-lg bg-[var(--wa-surface-alt)] hover:bg-[var(--wa-hairline)] text-[var(--wa-text)] text-[11px] font-bold transition-colors whitespace-nowrap"
                  >
                    {{ $tl('تعديل') }}
                  </button>
                  <button
                    @click.stop="deleteAgent(a.id)"
                    class="text-rose-400 hover:text-rose-300 p-1.5 rounded-lg hover:bg-rose-500/10 transition-colors"
                    :title="$tl('حذف الموظف')"
                  >
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Modal: Agent's open conversations -->
    <div
      v-if="showChatsModal"
      class="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4"
    >
      <div class="bg-[var(--wa-bg)] border border-[rgb(var(--wa-hairline-rgb)/0.8)] rounded-3xl w-full max-w-lg p-6 shadow-2xl relative text-right flex flex-col max-h-[85vh]">
        <button
          @click="showChatsModal = false"
          class="absolute top-5 left-5 text-[var(--wa-meta)] hover:text-[var(--wa-text)] p-1 rounded-lg hover:bg-[var(--wa-surface)]"
        >
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
        </button>

        <h2 class="text-xl font-bold text-[var(--wa-text)] mb-1">المحادثات المفتوحة — {{ selectedAgent?.name }}</h2>
        <p class="text-xs text-[var(--wa-meta)] mb-4">{{ $tl('المحادثات اللي الموظف ده ماسكها دلوقتي — تقدر تفصل أي محادثة أو الكل مرة واحدة فترجع للمتاحة لأي موظف تاني') }}</p>

        <div class="flex items-center justify-between gap-3 mb-4">
          <span class="text-xs font-bold text-[var(--wa-text-sub)]">
            {{ agentConvs.length }} محادثة مفتوحة
          </span>
          <button
            v-if="agentConvs.length > 0"
            @click="releaseAll(selectedAgent)"
            :disabled="releasingAll"
            class="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-600/20 text-amber-300 hover:bg-amber-600/40 border border-amber-500/30 text-xs font-bold transition-all disabled:opacity-50"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/></svg>
            <span>{{ releasingAll ? 'جاري الفصل...' : 'فصل كل المحادثات' }}</span>
          </button>
        </div>

        <div v-if="loadingConvs" class="p-10 text-center text-[var(--wa-meta)] text-sm">
          {{ $tl('جاري تحميل المحادثات...') }}
        </div>

        <div v-else-if="agentConvs.length === 0" class="p-10 text-center bg-[rgb(var(--wa-surface-rgb)/0.4)] rounded-2xl border border-dashed border-[var(--wa-hairline)] text-sm text-[var(--wa-meta)]">
          {{ $tl('مفيش محادثات مفتوحة مع الموظف ده حالياً') }}
        </div>

        <div v-else class="space-y-2 overflow-y-auto pl-1">
          <div
            v-for="c in agentConvs"
            :key="c.id"
            class="flex items-center gap-3 p-3 rounded-2xl bg-[rgb(var(--wa-surface-rgb)/0.7)] border border-[rgb(var(--wa-hairline-rgb)/0.6)]"
          >
            <div class="w-10 h-10 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-500 text-white font-bold flex items-center justify-center text-sm shrink-0 overflow-hidden">
              <img v-if="c.contact_avatar" :src="c.contact_avatar" class="w-full h-full object-cover" alt="" />
              <span v-else>{{ (c.contact_name || c.contact_phone || '؟').trim().charAt(0) }}</span>
            </div>
            <div class="min-w-0 flex-1">
              <p class="text-sm font-bold text-[var(--wa-text)] truncate">
                {{ c.contact_name || c.contact_username || c.contact_phone || c.contact_jid }}
              </p>
              <p class="text-[11px] text-[var(--wa-meta)] truncate" dir="ltr">
                {{ c.contact_phone || c.contact_jid }}
                <span v-if="c.session" class="text-[var(--wa-meta)]">· {{ c.session.device_name }}</span>
              </p>
              <p class="text-[10px] text-[var(--wa-meta)] mt-0.5 truncate">{{ c.last_message || '—' }}</p>
            </div>
            <div class="flex flex-col items-end gap-1.5 shrink-0">
              <span v-if="c.unread_count > 0" class="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 text-[10px] font-bold">
                {{ c.unread_count }} جديد
              </span>
              <span class="text-[10px] text-[var(--wa-meta)]" dir="ltr">{{ formatTime(c.last_message_at) }}</span>
              <div class="flex items-center gap-1">
                <button
                  @click="openInChat(c)"
                  class="px-2.5 py-1 rounded-lg bg-sky-600/15 text-sky-300 hover:bg-sky-600/30 text-[10px] font-bold transition-colors"
                  :title="$tl('فتح المحادثة في الشات')"
                >
                  {{ $tl('فتح') }}
                </button>
                <button
                  @click="releaseConversation(c)"
                  :disabled="releasingConvId === c.id"
                  class="px-2.5 py-1 rounded-lg bg-amber-600/15 text-amber-300 hover:bg-amber-600/30 text-[10px] font-bold transition-colors disabled:opacity-50"
                >
                  {{ releasingConvId === c.id ? 'جاري الفصل...' : 'فصل' }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Modal: Add / Edit Agent -->
    <div
      v-if="showModal"
      class="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4"
    >
      <div class="bg-[var(--wa-bg)] border border-[rgb(var(--wa-hairline-rgb)/0.8)] rounded-3xl w-full max-w-md p-6 shadow-2xl relative text-right">
        <!-- Close Button -->
        <button
          @click="showModal = false"
          class="absolute top-5 left-5 text-[var(--wa-meta)] hover:text-[var(--wa-text)] p-1 rounded-lg hover:bg-[var(--wa-surface)]"
        >
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
        </button>

        <h2 class="text-xl font-bold text-[var(--wa-text)] mb-1">{{ isEditing ? 'تعديل بيانات الموظف' : 'إضافة عضو جديد لفريق خدمة العملاء' }}</h2>
        <p class="text-xs text-[var(--wa-meta)] mb-5">{{ $tl('أدخل بيانات تسجيل الدخول والأجهزة المصرح بها') }}</p>

        <form @submit.prevent="saveAgent" class="space-y-4">
          <!-- Name -->
          <div>
            <label class="block text-xs font-semibold text-[var(--wa-text-sub)] mb-1.5">{{ $tl('اسم الموظف') }}</label>
            <input
              v-model="form.name"
              type="text"
              required
              :placeholder="$tl('مثال: أحمد محمد')"
              class="w-full bg-[var(--wa-surface)] border border-[var(--wa-hairline)] rounded-xl px-4 py-2.5 text-sm text-[var(--wa-text)] focus:outline-none focus:border-emerald-500"
            />
          </div>

          <!-- Email -->
          <div>
            <label class="block text-xs font-semibold text-[var(--wa-text-sub)] mb-1.5">{{ $tl('البريد الإلكتروني لتسجيل الدخول') }}</label>
            <input
              v-model="form.email"
              type="email"
              required
              placeholder="agent@company.com"
              dir="ltr"
              class="w-full bg-[var(--wa-surface)] border border-[var(--wa-hairline)] rounded-xl px-4 py-2.5 text-sm text-[var(--wa-text)] focus:outline-none focus:border-emerald-500 font-mono"
            />
          </div>

          <!-- Password -->
          <div>
            <label class="block text-xs font-semibold text-[var(--wa-text-sub)] mb-1.5">
              {{ $tl('كلمة المرور') }}
              <span v-if="isEditing" class="text-[var(--wa-meta)] font-normal">{{ $tl('(اتركه فارغاً للإبقاء على الحالية)') }}</span>
            </label>
            <input
              v-model="form.password"
              :required="!isEditing"
              type="text"
              :placeholder="$tl('كلمة مرور الدخول')"
              dir="ltr"
              class="w-full bg-[var(--wa-surface)] border border-[var(--wa-hairline)] rounded-xl px-4 py-2.5 text-sm text-[var(--wa-text)] focus:outline-none focus:border-emerald-500 font-mono"
            />
          </div>

          <!-- Group select -->
          <div v-if="groups.length > 0">
            <label class="block text-xs font-semibold text-[var(--wa-text-sub)] mb-1.5">{{ $tl('المجموعة') }}</label>
            <select
              v-model="form.group_id"
              class="w-full bg-[var(--wa-surface)] border border-[var(--wa-hairline)] rounded-xl px-4 py-2.5 text-sm text-[var(--wa-text)] focus:outline-none focus:border-emerald-500"
            >
              <option :value="null">{{ $tl('بدون مجموعة — خدمة العملاء') }}</option>
              <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.name }}</option>
            </select>
            <p v-if="form.group_id" class="text-[10px] text-emerald-400 mt-1">
              الأجهزة هتتبع مجموعة "{{ groupName(form.group_id) }}" — الموظف هيتعامل على أجهزتها كلها.
            </p>
          </div>

          <!-- Assigned Devices (Multi-select) -->
          <div v-if="!form.group_id">
            <label class="block text-xs font-semibold text-[var(--wa-text-sub)] mb-1.5">{{ $tl('الأجهزة وأرقام الواتساب المخصصة') }}</label>
            <p class="text-[11px] text-[var(--wa-meta)] mb-2">{{ $tl('اختر الأجهزة التي يستطيع هذا الموظف استقبال رسائلها والرد عليها:') }}</p>
            <div class="grid grid-cols-2 gap-2 max-h-36 overflow-y-auto p-1 bg-[rgb(var(--wa-bg-deep-rgb)/0.4)] rounded-xl border border-[var(--wa-hairline)]">
              <label
                v-for="d in devices"
                :key="d.id"
                class="flex items-center gap-2 p-2 rounded-lg bg-[rgb(var(--wa-surface-rgb)/0.8)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] cursor-pointer hover:border-emerald-500/50 transition-colors"
                :class="{ 'border-emerald-500 bg-emerald-500/10': form.assigned_sessions.includes(d.id) }"
              >
                <input
                  type="checkbox"
                  :value="d.id"
                  v-model="form.assigned_sessions"
                  class="rounded bg-[var(--wa-bg)] border-[var(--wa-hairline)] text-emerald-500 focus:ring-0"
                />
                <span class="text-xs font-bold text-[var(--wa-text)]">{{ d.device_name }}</span>
              </label>
            </div>
            <span class="text-[10px] text-[var(--wa-meta)] block mt-1">
              {{ $tl('إذا لم تختر أي جهاز، سيتمكن الموظف من الوصول لكل الأجهزة تلقائياً.') }}
            </span>
          </div>

          <!-- Max open chats -->
          <div class="flex items-center justify-between p-3 rounded-xl bg-[rgb(var(--wa-surface-rgb)/0.6)] border border-[var(--wa-hairline)]">
            <div>
              <span class="text-xs font-semibold text-[var(--wa-text-sub)] block">{{ $tl('حد المحادثات المفتوحة') }}</span>
              <span class="text-[10px] text-[var(--wa-meta)]">{{ $tl('أكتر عدد شاتات يشتغل عليها الموظف في نفس الوقت — فاضي = الافتراضي (5)') }}</span>
            </div>
            <input
              v-model="form.max_active_chats"
              type="number"
              min="1"
              max="500"
              placeholder="5"
              class="w-20 bg-[var(--wa-bg)] border border-[var(--wa-hairline)] rounded-lg px-3 py-1.5 text-sm text-[var(--wa-text)] text-center focus:outline-none focus:border-emerald-500"
            />
          </div>

          <!-- Status toggle (Edit mode) -->
          <div v-if="isEditing" class="flex items-center justify-between p-3 rounded-xl bg-[rgb(var(--wa-surface-rgb)/0.6)] border border-[var(--wa-hairline)]">
            <span class="text-xs font-semibold text-[var(--wa-text-sub)]">{{ $tl('حالة الحساب') }}</span>
            <select v-model="form.status" class="bg-[var(--wa-bg)] border border-[var(--wa-hairline)] rounded-lg px-3 py-1 text-xs text-[var(--wa-text)]">
              <option value="active">{{ $tl('نشط (مسموح بالدخول)') }}</option>
              <option value="inactive">{{ $tl('معطل') }}</option>
            </select>
          </div>

          <!-- Submit Button -->
          <button
            type="submit"
            :disabled="saving"
            class="w-full py-3 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm rounded-xl transition-all shadow-lg shadow-emerald-600/30 flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <svg v-if="saving" class="animate-spin h-5 w-5 text-[var(--wa-text)]" fill="none" viewBox="0 0 24 24">
              <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
              <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            <span>{{ saving ? 'جاري الحفظ...' : (isEditing ? 'حفظ التعديلات' : 'إضافة الموظف') }}</span>
          </button>
        </form>
      </div>
    </div>

    <!-- Modal: Add / Edit Group -->
    <div
      v-if="showGroupModal"
      class="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4"
    >
      <div class="bg-[var(--wa-bg)] border border-[rgb(var(--wa-hairline-rgb)/0.8)] rounded-3xl w-full max-w-md p-6 shadow-2xl relative text-right">
        <button
          @click="showGroupModal = false"
          class="absolute top-5 left-5 text-[var(--wa-meta)] hover:text-[var(--wa-text)] p-1 rounded-lg hover:bg-[var(--wa-surface)]"
        >
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
        </button>

        <h2 class="text-xl font-bold text-[var(--wa-text)] mb-1">{{ isEditingGroup ? 'تعديل المجموعة' : 'مجموعة جديدة' }}</h2>
        <p class="text-xs text-[var(--wa-meta)] mb-5">{{ $tl('اسم المجموعة والأجهزة اللي بيشوفها أعضاؤها') }}</p>

        <form @submit.prevent="saveGroup" class="space-y-4">
          <div>
            <label class="block text-xs font-semibold text-[var(--wa-text-sub)] mb-1.5">{{ $tl('اسم المجموعة') }}</label>
            <input
              v-model="groupForm.name"
              type="text"
              required
              :placeholder="$tl('مثال: محل المهندسين')"
              class="w-full bg-[var(--wa-surface)] border border-[var(--wa-hairline)] rounded-xl px-4 py-2.5 text-sm text-[var(--wa-text)] focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label class="block text-xs font-semibold text-[var(--wa-text-sub)] mb-1.5">{{ $tl('أجهزة المجموعة') }}</label>
            <p class="text-[11px] text-[var(--wa-meta)] mb-2">{{ $tl('كل موظف في المجموعة دي بيشوف شاتات الأجهزة دي بس:') }}</p>
            <div class="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto p-1 bg-[rgb(var(--wa-bg-deep-rgb)/0.4)] rounded-xl border border-[var(--wa-hairline)]">
              <label
                v-for="d in devices"
                :key="d.id"
                class="flex items-center gap-2 p-2 rounded-lg bg-[rgb(var(--wa-surface-rgb)/0.8)] border border-[rgb(var(--wa-hairline-rgb)/0.6)] cursor-pointer hover:border-emerald-500/50 transition-colors"
                :class="{ 'border-emerald-500 bg-emerald-500/10': groupForm.session_ids.includes(d.id) }"
              >
                <input
                  type="checkbox"
                  :value="d.id"
                  v-model="groupForm.session_ids"
                  class="rounded bg-[var(--wa-bg)] border-[var(--wa-hairline)] text-emerald-500 focus:ring-0"
                />
                <span class="text-xs font-bold text-[var(--wa-text)]">{{ d.device_name }}</span>
              </label>
            </div>
            <span class="text-[10px] text-[var(--wa-meta)] block mt-1">
              {{ $tl('لو مفيش جهاز متعلّم، أعضاء المجموعة هيشوفوا كل الأجهزة.') }}
            </span>
          </div>

          <button
            type="submit"
            :disabled="savingGroup"
            class="w-full py-3 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm rounded-xl transition-all shadow-lg shadow-emerald-600/30 flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <svg v-if="savingGroup" class="animate-spin h-5 w-5 text-[var(--wa-text)]" fill="none" viewBox="0 0 24 24">
              <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
              <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            <span>{{ savingGroup ? 'جاري الحفظ...' : (isEditingGroup ? 'حفظ التعديلات' : 'إنشاء المجموعة') }}</span>
          </button>
        </form>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import crm from '@/services/crm';
import { dateLocale } from '@/i18n';

const router = useRouter();

const agents = ref([]);
const devices = ref([]);
const groups = ref([]);
const loading = ref(true);
const showModal = ref(false);
const isEditing = ref(false);
const editingId = ref(null);
const saving = ref(false);

const showGroupModal = ref(false);
const isEditingGroup = ref(false);
const editingGroupId = ref(null);
const savingGroup = ref(false);

const form = ref({
  name: '',
  email: '',
  password: '',
  assigned_sessions: [],
  group_id: null,
  status: 'active',
  max_active_chats: null,
});

const groupForm = ref({
  name: '',
  session_ids: [],
});

const loadData = async () => {
  try {
    loading.value = true;
    const [agRes, devRes, grRes] = await Promise.all([
      crm.getAgents(),
      crm.getDevices(),
      crm.getGroups().catch(() => ({ success: false })),
    ]);
    if (agRes.success) agents.value = agRes.agents || [];
    if (devRes.success) devices.value = devRes.devices || [];
    if (grRes.success) groups.value = grRes.groups || [];
  } catch {} finally {
    loading.value = false;
  }
};

const getDeviceName = (sessionId) => {
  const dev = devices.value.find((d) => d.id === sessionId);
  return dev ? dev.device_name : `ج${sessionId}`;
};

const groupName = (id) => groups.value.find((g) => g.id === id)?.name || '';

// ---- Expandable group details ---------------------------------------------
const expandedGroupId = ref(null);
const toggleGroupDetails = (id) => {
  expandedGroupId.value = expandedGroupId.value === id ? null : id;
};
const groupMembers = (id) => agents.value.filter((a) => a.group_id === id);

// ---- Agent open conversations drawer -------------------------------------
const showChatsModal = ref(false);
const selectedAgent = ref(null);
const agentConvs = ref([]);
const loadingConvs = ref(false);
const releasingAll = ref(false);
const releasingAgentId = ref(null);
const releasingConvId = ref(null);

const formatDate = (v) => {
  if (!v) return '—';
  try {
    return new Date(v).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return v;
  }
};

const formatTime = (v) => {
  if (!v) return '';
  try {
    return new Date(v).toLocaleString('ar-EG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
};

const openAgentConversations = async (a) => {
  selectedAgent.value = a;
  showChatsModal.value = true;
  loadingConvs.value = true;
  agentConvs.value = [];
  try {
    const res = await crm.getAgentConversations(a.id);
    if (res.success) agentConvs.value = res.conversations || [];
  } catch {
    alert('فشل تحميل محادثات الموظف');
  } finally {
    loadingConvs.value = false;
  }
};

// Release one held chat back to the shared queue (assign with no agent).
const releaseConversation = async (c) => {
  releasingConvId.value = c.id;
  try {
    const res = await crm.assignConversation(c.id, null);
    if (res.success !== false) {
      agentConvs.value = agentConvs.value.filter((x) => x.id !== c.id);
      const agent = agents.value.find((x) => x.id === selectedAgent.value?.id);
      if (agent) agent.active_chats = agentConvs.value.length;
    }
  } catch (err) {
    alert(err.response?.data?.message || 'فشل فصل المحادثة');
  } finally {
    releasingConvId.value = null;
  }
};

// Jump straight into the chat thread — the chat page re-opens the
// conversation from the ?id= deep link on mount.
const openInChat = (c) => {
  showChatsModal.value = false;
  router.push({ name: 'CrmChat', query: { id: c.id } });
};

// Release every chat the agent holds — they all go back to the available pool.
const releaseAll = async (a) => {
  if (!a) return;
  if (!confirm(`فصل كل المحادثات المفتوحة اللي ${a.name} ماسكها؟ هترجع تظهر في المحادثات المتاحة لأي موظف.`)) return;
  releasingAll.value = true;
  releasingAgentId.value = a.id;
  try {
    const res = await crm.releaseAgentConversations(a.id);
    if (res.success) {
      if (selectedAgent.value?.id === a.id) agentConvs.value = [];
      const agent = agents.value.find((x) => x.id === a.id);
      if (agent) agent.active_chats = 0;
    } else {
      alert(res.message || 'فشل فصل المحادثات');
    }
  } catch (err) {
    alert(err.response?.data?.message || 'فشل فصل المحادثات');
  } finally {
    releasingAll.value = false;
    releasingAgentId.value = null;
  }
};

// Turn a 422 response into something the user can act on — the generic
// "Validation error" message hides which field actually failed.
const apiErrorMessage = (err, fallback) => {
  const errors = err.response?.data?.errors;
  if (!errors) return err.response?.data?.message || fallback;
  return Object.entries(errors)
    .flatMap(([field, msgs]) =>
      msgs.map((m) => {
        if (field === 'email' && /already been taken/i.test(m)) {
          return 'البريد الإلكتروني مسجل بالفعل — استخدم بريداً مختلفاً للموظف';
        }
        return m;
      })
    )
    .join('\n');
};

const openGroupModal = (g = null) => {
  isEditingGroup.value = Boolean(g);
  editingGroupId.value = g?.id ?? null;
  groupForm.value = {
    name: g?.name || '',
    session_ids: [...(g?.session_ids || [])],
  };
  showGroupModal.value = true;
};

const saveGroup = async () => {
  savingGroup.value = true;
  try {
    const payload = { name: groupForm.value.name, session_ids: groupForm.value.session_ids };
    const res = isEditingGroup.value
      ? await crm.updateGroup(editingGroupId.value, payload)
      : await crm.createGroup(payload);
    if (res.success) {
      showGroupModal.value = false;
      await loadData();
    }
  } catch (err) {
    alert(apiErrorMessage(err, 'حدث خطأ أثناء حفظ المجموعة'));
  } finally {
    savingGroup.value = false;
  }
};

const removeGroup = async (id) => {
  if (!confirm('حذف المجموعة؟ أعضاؤها هيرجعوا للوضع الافتراضي (خدمة العملاء / كل الأجهزة).')) return;
  try {
    await crm.deleteGroup(id);
    await loadData();
  } catch {
    alert('فشل حذف المجموعة');
  }
};

const openAddModal = () => {
  isEditing.value = false;
  editingId.value = null;
  form.value = {
    name: '',
    email: '',
    password: '',
    assigned_sessions: [],
    group_id: null,
    status: 'active',
    max_active_chats: null,
  };
  showModal.value = true;
};

const openEditModal = (a) => {
  isEditing.value = true;
  editingId.value = a.id;
  form.value = {
    name: a.name,
    email: a.email,
    password: '',
    assigned_sessions: a.assigned_sessions || [],
    group_id: a.group_id ?? null,
    status: a.status || 'active',
    max_active_chats: a.max_active_chats ?? null,
  };
  showModal.value = true;
};

const saveAgent = async () => {
  saving.value = true;
  try {
    if (isEditing.value) {
      const payload = { ...form.value };
      if (!payload.password) delete payload.password;
      const res = await crm.updateAgent(editingId.value, payload);
      if (res.success) {
        showModal.value = false;
        await loadData();
      }
    } else {
      const res = await crm.createAgent(form.value);
      if (res.success) {
        showModal.value = false;
        await loadData();
      }
    }
  } catch (err) {
    alert(apiErrorMessage(err, 'حدث خطأ أثناء حفظ بيانات الموظف'));
  } finally {
    saving.value = false;
  }
};

const deleteAgent = async (id) => {
  if (!confirm('هل أنت متأكد من حذف هذا الموظف؟ لن يتمكن من تسجيل الدخول بعد الآن.')) return;
  try {
    await crm.deleteAgent(id);
    await loadData();
  } catch {
    alert('فشل حذف الموظف');
  }
};

onMounted(() => {
  loadData();
});
</script>
