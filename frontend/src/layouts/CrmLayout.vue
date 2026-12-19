<template>
  <div class="h-screen w-screen flex bg-[var(--wa-bg-deep)] text-[var(--wa-text)] overflow-hidden font-sans">
    <!-- Sidebar -->
    <aside
      class="w-64 bg-[var(--wa-surface)] border-l border-[var(--wa-hairline)] flex flex-col shrink-0 transition-all duration-300 z-30 h-full max-md:fixed max-md:inset-y-0 max-md:right-0 md:relative md:translate-x-0"
      :class="[
        { 'max-md:translate-x-full': !mobileOpen, 'max-md:translate-x-0': mobileOpen },
        collapsed ? 'md:w-0 md:min-w-0 md:overflow-hidden md:border-l-0' : '',
      ]"
    >
      <!-- Brand Header -->
      <div class="p-4 border-b border-[var(--wa-hairline)] flex items-center justify-between bg-[var(--wa-surface-alt)]">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center shadow-lg shadow-emerald-500/20 text-white font-black text-lg">
            W
          </div>
          <div>
            <h2 class="font-bold text-[var(--wa-text)] text-base leading-tight">Wavixa CRM</h2>
            <p class="text-[11px] text-emerald-400 font-medium">{{ $tl('إدارة واتساب متعددة') }}</p>
          </div>
        </div>
        <div class="flex items-center gap-1">
          <button @click="collapsed = true" class="hidden md:block text-[var(--wa-text-sub)] hover:text-[var(--wa-text)] p-1" :title="$tl('إخفاء القائمة الجانبية')">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>
          </button>
          <button @click="mobileOpen = false" class="md:hidden text-[var(--wa-text-sub)] hover:text-[var(--wa-text)] p-1">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        </div>
      </div>

      <!-- Navigation Links -->
      <nav class="flex-1 p-3 space-y-1.5 overflow-y-auto">
        <!-- Platform Admin (admin role only) -->
        <template v-if="isAdmin">
          <router-link
            v-for="item in adminNav"
            :key="item.to"
            :to="item.to"
            class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
            :class="item.exact ? ($route.path === item.to ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]') : ($route.path.startsWith(item.to) ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]')"
          >
            <span v-html="item.icon" class="w-5 h-5 shrink-0 [&>svg]:w-5 [&>svg]:h-5"></span>
            <span>{{ $tl(item.label) }}</span>
          </router-link>
        </template>

        <!-- Dashboard (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/dashboard"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/dashboard' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6"/>
          </svg>
          <span>{{ $tl('الداشبورد') }}</span>
        </router-link>

        <!-- WhatsApp Chat (owner + agents; admin uses لوحة الأدمن) -->
        <router-link
          v-if="!isAdmin"
          to="/crm/chat"
          class="flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/chat' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <div class="flex items-center gap-3">
            <svg class="w-5 h-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
            </svg>
            <span>{{ $tl('محادثات الواتساب') }}</span>
          </div>
          <span v-if="unreadTotal > 0" class="px-2 py-0.5 rounded-full bg-[#25d366] text-[var(--wa-surface)] font-bold text-xs">
            {{ unreadTotal }}
          </span>
        </router-link>

        <!-- Starred messages (owner + agents) -->
        <router-link
          v-if="!isAdmin"
          to="/crm/starred"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/starred' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z"/></svg>
          <span>{{ $tl('المميزة بنجمة') }}</span>
        </router-link>

        <!-- Media library (owner + agents) -->
        <router-link
          v-if="!isAdmin"
          to="/crm/media-library"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/media-library' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
          <span>{{ $tl('مكتبة الوسائط') }}</span>
        </router-link>

        <!-- Scheduled messages (owner + agents) -->
        <router-link
          v-if="!isAdmin"
          to="/crm/scheduled"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/scheduled' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
          <span>{{ $tl('الرسائل المجدولة') }}</span>
        </router-link>

        <!-- Link Devices / Numbers (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/devices"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/devices' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z"/>
          </svg>
          <span>{{ $tl('ربط الأرقام (الأجهزة)') }}</span>
        </router-link>

        <!-- Customer Service Team (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/agents"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/agents' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"/>
          </svg>
          <span>{{ $tl('خدمة العملاء (الفريق)') }}</span>
        </router-link>

        <!-- Contacts / Address book (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/contacts"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/contacts' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"/>
          </svg>
          <span>{{ $tl('جهات الاتصال') }}</span>
        </router-link>

        <!-- Agent Performance (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/performance"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/performance' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/>
          </svg>
          <span>{{ $tl('تقييمات الموظفين') }}</span>
        </router-link>

        <!-- Daily report (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/daily-report"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/daily-report' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>
          </svg>
          <span>{{ $tl('تقرير اليوم') }}</span>
        </router-link>

        <!-- Team monitor (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/team-monitor"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/team-monitor' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"/>
          </svg>
          <span>{{ $tl('مراقبة الفريق') }}</span>
        </router-link>

        <!-- Waiting room (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/waiting-room"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/waiting-room' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/>
          </svg>
          <span>{{ $tl('صالة الانتظار') }}</span>
        </router-link>

        <!-- Manager alerts (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/alerts"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/alerts' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/>
          </svg>
          <span>{{ $tl('إشعارات المدير') }}</span>
        </router-link>

        <!-- Audit log (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/audit-log"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/audit-log' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>
          </svg>
          <span>{{ $tl('سجل التدقيق') }}</span>
        </router-link>

        <!-- Message origins / geo stats (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/locations"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/locations' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/>
          </svg>
          <span>{{ $tl('مصادر الرسائل') }}</span>
        </router-link>

        <!-- Auto Reply / WhatsApp chatbot (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/auto-reply"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/auto-reply' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z"/>
          </svg>
          <span>{{ $tl('الرد التلقائي') }}</span>
        </router-link>

        <!-- Seller bot — البياع (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/seller-bot"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/seller-bot' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/>
          </svg>
          <span>{{ $tl('البياع 🤖') }}</span>
        </router-link>

        <!-- API Keys — public API access bound to the account's devices (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/api-keys"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path === '/crm/api-keys' ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z"/>
          </svg>
          <span>API Keys</span>
        </router-link>

        <!-- CRM Plans & Pricing (Owner only) -->
        <router-link
          v-if="isOwner"
          to="/crm/pricing"
          class="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all group"
          :class="$route.path.includes('/crm/pricing') || $route.path.includes('/crm/plans') ? 'bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 font-bold' : 'text-[var(--wa-text-sub)] hover:bg-[var(--wa-surface-alt)] hover:text-[var(--wa-text)]'"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <div class="flex items-center justify-between flex-1">
            <span>{{ $tl('الباقات والاشتراك') }}</span>
            <span class="text-[10px] font-black px-1.5 py-0.2 rounded bg-[#00a884]/20 text-[#00a884]">{{ $tl('جديد') }}</span>
          </div>
        </router-link>
      </nav>

      <!-- Bottom User Section -->
      <div class="relative p-3 border-t border-[var(--wa-hairline)] bg-[var(--wa-surface)]">
        <div class="flex items-center gap-3 px-2 py-2">
          <div class="w-9 h-9 rounded-full bg-[var(--wa-surface-alt)] flex items-center justify-center font-bold text-sm text-[var(--wa-text)]">
            {{ userInitial }}
          </div>
          <div class="flex-1 min-w-0">
            <p class="text-sm font-semibold text-[var(--wa-text)] truncate">{{ user?.name || 'مستخدم CRM' }}</p>
            <p class="text-[11px] text-[var(--wa-text-sub)] truncate">
              {{ isAdmin ? 'أدمن المنصة' : (isOwner ? 'مسؤول النظام (Owner)' : 'وكيل خدمة العملاء') }}
            </p>
          </div>
          <button
            v-if="!isAdmin"
            @click="toggleSound"
            class="p-1.5 rounded-lg hover:bg-[var(--wa-surface-alt)] transition-colors"
            :class="soundEnabled ? 'text-[#00a884] hover:text-[#02906f]' : 'text-[var(--wa-text-sub)] hover:text-[var(--wa-text)]'"
            :title="soundEnabled ? 'كتم صوت الرسائل الجديدة' : 'تشغيل صوت الرسائل الجديدة'"
          >
            <svg v-if="soundEnabled" class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/>
            </svg>
            <svg v-else class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2"/>
            </svg>
          </button>
          <button
            @click="prefsOpen = !prefsOpen"
            class="p-1.5 rounded-lg hover:bg-[var(--wa-surface-alt)] transition-colors"
            :class="prefsOpen ? 'text-[#00a884]' : 'text-[var(--wa-text-sub)] hover:text-[var(--wa-text)]'"
            :title="$tl('تفضيلات العرض')"
          >
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"/>
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
            </svg>
          </button>
          <button
            @click="handleLogout"
            class="text-[var(--wa-text-sub)] hover:text-rose-400 p-1.5 rounded-lg hover:bg-[var(--wa-surface-alt)] transition-colors"
            :title="$tl('تسجيل الخروج')"
          >
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/>
            </svg>
          </button>
        </div>

        <!-- «تفضيلات العرض» — same model as the mobile profile sheet:
             dark mode + language, each system-following unless picked. -->
        <div v-if="prefsOpen" class="absolute bottom-full left-2 right-2 mb-2 rounded-2xl bg-[var(--wa-elev)] border border-[var(--wa-hairline)] shadow-2xl p-3 z-50">
          <div class="flex items-center justify-between mb-2">
            <p class="text-xs font-bold text-[var(--wa-text)]">{{ $tl('تفضيلات العرض') }}</p>
            <button @click="prefsOpen = false" class="text-[var(--wa-meta)] hover:text-[var(--wa-text)] p-0.5">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
            </button>
          </div>

          <p class="text-[11px] text-[var(--wa-meta)] mb-1">{{ $tl('الوضع الداكن') }}</p>
          <div class="grid grid-cols-3 gap-1 mb-3">
            <button
              v-for="opt in themeOpts"
              :key="opt.v"
              @click="pickTheme(opt.v)"
              class="py-1.5 rounded-lg text-[11px] font-bold transition-colors"
              :class="themePref === opt.v ? 'bg-[#00a884] text-white' : 'bg-[var(--wa-surface-alt)] text-[var(--wa-text-sub)] hover:text-[var(--wa-text)]'"
            >{{ opt.label }}</button>
          </div>

          <p class="text-[11px] text-[var(--wa-meta)] mb-1">{{ $tl('اللغة / Language') }}</p>
          <div class="grid grid-cols-3 gap-1">
            <button
              v-for="opt in langOpts"
              :key="opt.v"
              @click="pickLang(opt.v)"
              class="py-1.5 rounded-lg text-[11px] font-bold transition-colors"
              :class="langPref === opt.v ? 'bg-[#00a884] text-white' : 'bg-[var(--wa-surface-alt)] text-[var(--wa-text-sub)] hover:text-[var(--wa-text)]'"
            >{{ opt.label }}</button>
          </div>
        </div>
      </div>
    </aside>

    <!-- Mobile Backdrop -->
    <div
      v-if="mobileOpen"
      @click="mobileOpen = false"
      class="fixed inset-0 bg-black/60 backdrop-blur-sm z-20 md:hidden"
    ></div>

    <!-- Reopen handle — desktop only, floats where the sidebar was -->
    <button
      v-if="collapsed"
      @click="collapsed = false"
      class="hidden md:flex fixed top-4 right-4 z-40 w-9 h-9 items-center justify-center rounded-xl bg-[var(--wa-surface-alt)] border border-[var(--wa-hairline)] text-[var(--wa-text-sub)] hover:text-[var(--wa-text)] shadow-lg"
      :title="$tl('إظهار القائمة الجانبية')"
    >
      <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 19l-7-7 7-7m8 14l-7-7 7-7"/></svg>
    </button>

    <!-- Main Content Area -->
    <div class="flex-1 flex flex-col min-w-0 overflow-hidden">
      <!-- Mobile Top Bar -->
      <header class="md:hidden h-14 bg-[var(--wa-surface-alt)] border-b border-[var(--wa-hairline)] flex items-center justify-between px-4 shrink-0 z-10">
        <button @click="mobileOpen = true" class="text-[var(--wa-text-sub)] hover:text-[var(--wa-text)] p-1">
          <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16"/></svg>
        </button>
        <span class="font-bold text-[var(--wa-text)] text-sm">Wavixa CRM</span>
        <button @click="handleLogout" class="text-[var(--wa-meta)] hover:text-rose-400 p-1">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/></svg>
        </button>
      </header>

      <!-- Routed Page Container -->
      <main class="flex-1 overflow-hidden relative">
        <router-view />
      </main>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { useRouter } from 'vue-router';
import crm from '@/services/crm';
import { getEcho, crmChannelName } from '@/services/realtime';
import { initNotifySound, isSoundEnabled, setSoundEnabled, playIncomingMessage } from '@/services/notifySound';
import { getPref as getThemePref, setPref as setThemePref } from '@/services/themePrefs';
import { getLangPref, setLocale, tl, locale } from '@/i18n';

const router = useRouter();
const mobileOpen = ref(false);
const collapsed = ref(localStorage.getItem('crm_sidebar_collapsed') === '1');
watch(collapsed, (v) => localStorage.setItem('crm_sidebar_collapsed', v ? '1' : '0'));
const unreadTotal = ref(0);
const soundEnabled = ref(isSoundEnabled());

// «تفضيلات العرض» — display prefs popover, same choices as the mobile profile.
const prefsOpen = ref(false);
const themePref = ref(getThemePref());
const langPref = ref(getLangPref());
const themeOpts = computed(() => [
  { v: 'system', label: tl('حسب نظام الجهاز') },
  { v: 'light', label: tl('فاتح') },
  { v: 'dark', label: tl('داكن') },
]);
const langOpts = computed(() => [
  { v: 'system', label: tl('حسب نظام الجهاز') },
  { v: 'ar', label: 'العربية' },
  { v: 'en', label: 'English' },
]);
const pickTheme = (v) => {
  themePref.value = v;
  setThemePref(v);
};
const pickLang = (v) => {
  langPref.value = v;
  setLocale(v);
};
// touch locale so the options recompute on flips
void locale;

const user = computed(() => crm.getUser());
const isOwner = computed(() => crm.isOwner());
const isAdmin = computed(() => crm.isAdmin());

const svg = (p) => `<svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="${p}"/></svg>`;
const adminNav = [
  { to: '/crm/admin', label: 'لوحة الأدمن', exact: true, icon: svg('M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z') },
  { to: '/crm/admin/devices', label: 'الأجهزة', icon: svg('M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z') },
  { to: '/crm/admin/chats', label: 'المحادثات', icon: svg('M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z') },
  { to: '/crm/admin/agents', label: 'الموظفون', icon: svg('M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z') },
  { to: '/crm/admin/activity', label: 'سجلات النشاط', icon: svg('M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01') },
];

const userInitial = computed(() => {
  const name = user.value?.name || 'CRM';
  return name.trim().charAt(0).toUpperCase();
});

const handleLogout = () => {
  crm.logout();
  router.push('/crm/login');
};

const toggleSound = () => {
  soundEnabled.value = !soundEnabled.value;
  setSoundEnabled(soundEnabled.value);
  if (soundEnabled.value) playIncomingMessage();
};

// New-message ding. Primary path: realtime `message.new` push. Fallback: the
// 15s unread poll — but only when Echo is disconnected, so a pushed event and
// the poll don't ding twice for the same message.
let pollTimer = null;
let crmChannel = null;
const realtimeOk = ref(false);

const onCrmEvent = (evt) => {
  if (evt?.type === 'message.new' && evt.data?.message?.direction === 'incoming') {
    playIncomingMessage();
  }
};

const startMessageSoundListener = () => {
  const echo = getEcho();
  const channel = crmChannelName();
  if (!echo || !channel) return;
  crmChannel = echo.private(channel).listen('.crm.event', onCrmEvent);
  const conn = echo.connector?.pusher?.connection;
  if (conn) {
    realtimeOk.value = conn.state === 'connected';
    conn.bind('connected', () => (realtimeOk.value = true));
    conn.bind('disconnected', () => (realtimeOk.value = false));
  }
};

let unreadBaselineSet = false;
const pollUnread = async () => {
  try {
    const stats = await crm.getStats();
    if (stats.success) {
      const n = stats.stats?.unread_conversations || 0;
      // First poll only sets the baseline — otherwise opening the CRM with
      // existing unread chats would ding for old messages.
      if (unreadBaselineSet && !isAdmin.value && n > unreadTotal.value && !realtimeOk.value) playIncomingMessage();
      unreadTotal.value = n;
      unreadBaselineSet = true;
    }
  } catch {}
};

onMounted(() => {
  initNotifySound();
  if (!isAdmin.value) startMessageSoundListener();
  pollUnread();
  pollTimer = setInterval(pollUnread, 15000);
});

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer);
  if (crmChannel) {
    try { getEcho()?.leave(crmChannelName()); } catch {}
    crmChannel = null;
  }
});
</script>
