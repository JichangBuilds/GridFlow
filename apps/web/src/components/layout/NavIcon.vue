<script setup lang="ts">
export type NavIconName =
  | 'home'
  | 'project'
  | 'feedback'
  | 'sprint'
  | 'backlog'
  | 'sprint-manage'
  | 'requirements'
  | 'analytics'
  | 'performance'
  | 'devops'
  | 'code'
  | 'deploy'
  | 'app-release'
  | 'assets'
  | 'server'
  | 'service'
  | 'database'
  | 'miniprogram'
  | 'domain'
  | 'cloud-key'
  | 'help'
  | 'doc'
  | 'changelog'
  | 'site'
  | 'demo'
  | 'system'
  | 'projects'
  | 'users'
  | 'roles'
  | 'yunxiao'
  | 'model'
  | 'storage'
  | 'logs'
  | 'profile'
  | 'sidebar-panel'
  | 'search'
  | 'bell'
  | 'sun'
  | 'moon'
  | 'monitor'
  | 'check'
  | 'chevron-down'
  | 'chevron-right'
  | 'external'
  | 'more'
  | 'check-circle'
  | 'copy'
  | 'logout'
  | 'chevrons-ud'
  | 'help-circle'

withDefaults(
  defineProps<{
    name: NavIconName
    size?: number
    strokeWidth?: number
  }>(),
  {
    size: 16,
    strokeWidth: 1.75
  }
)
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="pm-nav-svg"
    aria-hidden="true"
  >
    <template v-if="name === 'home'">
      <path d="m3 9.5 9-7 9 7V20a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path d="M9 22V12h6v10" />
    </template>

    <template v-else-if="name === 'project'">
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </template>

    <template v-else-if="name === 'feedback'">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      <path d="M8 9h8" />
      <path d="M8 13h5" />
    </template>

    <template v-else-if="name === 'sprint'">
      <rect x="3" y="4" width="18" height="17" rx="2" />
      <path d="M16 2v4" />
      <path d="M8 2v4" />
      <path d="M3 10h18" />
      <path d="M8 14h3" />
      <path d="M14 14h2" />
    </template>

    <template v-else-if="name === 'backlog'">
      <path d="m12 2 9 4.5-9 4.5-9-4.5Z" />
      <path d="m3 12 9 4.5 9-4.5" />
      <path d="m3 17.5 9 4.5 9-4.5" />
    </template>

    <template v-else-if="name === 'sprint-manage'">
      <path d="M12 3v3" />
      <path d="M12 18v3" />
      <path d="M4 8h16" />
      <path d="M4 16h16" />
      <circle cx="9" cy="8" r="2" fill="currentColor" stroke="none" />
      <circle cx="15" cy="16" r="2" fill="currentColor" stroke="none" />
    </template>

    <template v-else-if="name === 'requirements'">
      <path d="M8 6h13" />
      <path d="M8 12h13" />
      <path d="M8 18h13" />
      <path d="M3 6h.01" />
      <path d="M3 12h.01" />
      <path d="M3 18h.01" />
    </template>

    <template v-else-if="name === 'analytics'">
      <path d="M3 3v18h18" />
      <path d="M7 16v-4" />
      <path d="M12 16V9" />
      <path d="M17 16v-7" />
    </template>

    <template v-else-if="name === 'performance'">
      <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
      <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
      <path d="M4 22h16" />
      <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
      <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
      <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
    </template>

    <template v-else-if="name === 'devops'">
      <path d="M12 2 3 7v10l9 5 9-5V7Z" />
      <path d="m3 7 9 5 9-5" />
      <path d="M12 22V12" />
    </template>

    <template v-else-if="name === 'code'">
      <path d="m16 18 6-6-6-6" />
      <path d="m8 6-6 6 6 6" />
      <path d="m14.5 4-5 16" />
    </template>

    <template v-else-if="name === 'deploy'">
      <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" />
      <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" />
      <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0" />
      <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
    </template>

    <template v-else-if="name === 'app-release'">
      <rect x="5" y="2" width="14" height="20" rx="2.5" />
      <path d="M12 18h.01" />
      <path d="M12 7v6" />
      <path d="m9.5 9.5 2.5-2.5 2.5 2.5" />
    </template>

    <template v-else-if="name === 'assets'">
      <ellipse cx="12" cy="5" rx="8" ry="3" />
      <path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
      <path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
    </template>

    <template v-else-if="name === 'server'">
      <rect x="2" y="3" width="20" height="7.5" rx="2" />
      <rect x="2" y="13.5" width="20" height="7.5" rx="2" />
      <path d="M6 6.75h.01" />
      <path d="M6 17.25h.01" />
    </template>

    <template v-else-if="name === 'service'">
      <circle cx="12" cy="5" r="2.5" />
      <circle cx="5" cy="19" r="2.5" />
      <circle cx="19" cy="19" r="2.5" />
      <path d="M12 7.5V12m0 0-5.5 4.8M12 12l5.5 4.8" />
    </template>

    <template v-else-if="name === 'database'">
      <ellipse cx="12" cy="5" rx="7.5" ry="2.8" />
      <path d="M4.5 5v14c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8V5" />
      <path d="M4.5 10c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8" />
      <path d="M4.5 14.8c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8" />
    </template>

    <template v-else-if="name === 'miniprogram'">
      <rect x="6" y="2" width="12" height="20" rx="2.5" />
      <path d="M10 18h4" />
    </template>

    <template v-else-if="name === 'domain'">
      <circle cx="12" cy="12" r="9" />
      <path d="M3.6 9h16.8" />
      <path d="M3.6 15h16.8" />
      <path d="M12 3a13 13 0 0 0 0 18" />
      <path d="M12 3a13 13 0 0 1 0 18" />
    </template>

    <template v-else-if="name === 'cloud-key'">
      <circle cx="8" cy="15" r="4" />
      <path d="m10.85 12.15 7.65-7.65" />
      <path d="m16 7 2.5 2.5" />
      <path d="m19 4 2 2" />
    </template>

    <template v-else-if="name === 'help'">
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    </template>

    <template v-else-if="name === 'doc'">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M8 13h8" />
      <path d="M8 17h5" />
    </template>

    <template v-else-if="name === 'changelog'">
      <path d="M12 8v4l3 2" />
      <circle cx="12" cy="12" r="9" />
    </template>

    <template v-else-if="name === 'site'">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18" />
      <path d="M8 14h8" />
    </template>

    <template v-else-if="name === 'demo'">
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8" />
      <path d="M12 17v4" />
      <path d="m10 8 5 2.5-5 2.5z" />
    </template>

    <template v-else-if="name === 'system'">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </template>

    <template v-else-if="name === 'projects'">
      <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
    </template>

    <template v-else-if="name === 'users'">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="3.5" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a3.5 3.5 0 0 1 0 6.75" />
    </template>

    <template v-else-if="name === 'roles'">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <path d="m9 12 2 2 4-4" />
    </template>

    <template v-else-if="name === 'yunxiao'">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </template>

    <template v-else-if="name === 'model'">
      <path d="M10 3 8.2 9.2 2 11l6.2 1.8L10 19l1.8-6.2L18 11l-6.2-1.8L10 3Z" />
      <path d="M19 2v5m-2.5-2.5h5M19 15v6m-3-3h6" />
    </template>

    <template v-else-if="name === 'storage'">
      <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
    </template>

    <template v-else-if="name === 'logs'">
      <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
      <rect x="9" y="3" width="6" height="4" rx="1" />
      <path d="M9 12h6" />
      <path d="M9 16h4" />
    </template>

    <template v-else-if="name === 'profile'">
      <circle cx="12" cy="8" r="4" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </template>

    <template v-else-if="name === 'sidebar-panel'">
      <rect x="3" y="3" width="18" height="18" rx="2.5" />
      <path d="M9 3v18" />
    </template>

    <template v-else-if="name === 'search'">
      <circle cx="11" cy="11" r="7.5" />
      <path d="m20.5 20.5-4.35-4.35" />
    </template>

    <template v-else-if="name === 'bell'">
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </template>

    <template v-else-if="name === 'sun'">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </template>

    <template v-else-if="name === 'moon'">
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </template>

    <template v-else-if="name === 'monitor'">
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8" />
      <path d="M12 17v4" />
    </template>

    <template v-else-if="name === 'check'">
      <path d="M20 6 9 17l-5-5" />
    </template>

    <template v-else-if="name === 'chevron-down'">
      <path d="m6 9 6 6 6-6" />
    </template>

    <template v-else-if="name === 'chevron-right'">
      <path d="m9 6 6 6-6 6" />
    </template>

    <template v-else-if="name === 'external'">
      <path d="M7 17 17 7" />
      <path d="M8 7h9v9" />
    </template>

    <template v-else-if="name === 'more'">
      <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </template>

    <template v-else-if="name === 'check-circle'">
      <circle cx="12" cy="12" r="9" />
      <path d="m9 12 2 2 4-4" />
    </template>

    <template v-else-if="name === 'copy'">
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </template>

    <template v-else-if="name === 'logout'">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="m16 17 5-5-5-5" />
      <path d="M21 12H9" />
    </template>

    <template v-else-if="name === 'chevrons-ud'">
      <path d="m7 15 5 5 5-5" />
      <path d="m7 9 5-5 5 5" />
    </template>

    <template v-else-if="name === 'help-circle'">
      <circle cx="12" cy="12" r="9" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </template>
  </svg>
</template>

<style scoped>
.pm-nav-svg {
  display: block;
  flex-shrink: 0;
}
</style>
