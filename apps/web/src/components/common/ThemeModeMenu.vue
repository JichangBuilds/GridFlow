<script setup lang="ts">
import { computed, ref } from 'vue'
import { useUiPreferences, type ThemeMode } from '@/composables/useUiPreferences'
import NavIcon, { type NavIconName } from '@/components/layout/NavIcon.vue'

withDefaults(
  defineProps<{
    placement?: 'bottom-end' | 'bottom-start' | 'top-end'
    buttonClass?: string
    showLabel?: boolean
  }>(),
  {
    placement: 'bottom-end',
    buttonClass: '',
    showLabel: false
  }
)

const { themeMode, resolvedTheme, setThemeMode } = useUiPreferences()
const open = ref(false)

interface ThemeOption {
  value: ThemeMode
  label: string
  hint: string
  icon: NavIconName
}

const options: ThemeOption[] = [
  { value: 'light', label: '浅色', hint: '云雾白日间外观', icon: 'sun' },
  { value: 'dark', label: '深色', hint: '全站同源深色外观', icon: 'moon' },
  { value: 'system', label: '跟随系统', hint: '自动匹配操作系统外观', icon: 'monitor' }
]

const currentIcon = computed<NavIconName>(() => {
  if (themeMode.value === 'system') return 'monitor'
  return themeMode.value === 'dark' ? 'moon' : 'sun'
})

const currentLabel = computed(() => {
  if (themeMode.value === 'dark') return '深色'
  if (themeMode.value === 'system') return '跟随系统'
  return '浅色'
})

const tooltipText = computed(() => {
  if (themeMode.value === 'system') {
    return `界面外观：跟随系统（当前为${resolvedTheme.value === 'dark' ? '深色' : '浅色'}）`
  }
  return `界面外观：${themeMode.value === 'dark' ? '深色模式' : '浅色模式'} · 点击切换`
})

function handleSelect(mode: ThemeMode) {
  setThemeMode(mode)
  open.value = false
}
</script>

<template>
  <el-popover
    v-model:visible="open"
    :placement="placement"
    :width="186"
    :offset="8"
    :show-arrow="false"
    popper-class="pm-theme-popover"
    trigger="click"
  >
    <template #reference>
      <button
        type="button"
        class="pm-theme-trigger"
        :class="[
          showLabel ? 'is-pill' : 'pm-topbar-ghost-btn',
          { 'is-active': open },
          buttonClass
        ]"
        :title="tooltipText"
        :aria-label="tooltipText"
        :aria-expanded="open"
      >
        <NavIcon :name="currentIcon" :size="showLabel ? 14 : 15" />
        <span v-if="showLabel" class="pm-theme-trigger-label">{{ currentLabel }}</span>
      </button>
    </template>

    <div class="pm-theme-menu" role="radiogroup" aria-label="界面外观切换">
      <div class="pm-theme-menu-head">界面外观</div>
      <button
        v-for="opt in options"
        :key="opt.value"
        type="button"
        role="radio"
        class="pm-theme-option"
        :class="{ 'is-active': themeMode === opt.value }"
        :aria-checked="themeMode === opt.value"
        @click="handleSelect(opt.value)"
      >
        <span class="pm-theme-option-ico">
          <NavIcon :name="opt.icon" :size="14" />
        </span>
        <span class="pm-theme-option-text">
          <span class="pm-theme-option-label">{{ opt.label }}</span>
          <span class="pm-theme-option-hint">
            {{
              opt.value === 'system'
                ? `当前：${resolvedTheme === 'dark' ? '深色' : '浅色'}`
                : opt.hint
            }}
          </span>
        </span>
        <NavIcon v-if="themeMode === opt.value" name="check" :size="13" class="pm-theme-option-check" />
      </button>
    </div>
  </el-popover>
</template>

<style scoped>
.pm-theme-trigger.is-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 130ms var(--ease-out-expo),
    border-color 130ms var(--ease-out-expo),
    color 130ms var(--ease-out-expo);
}

.pm-theme-trigger.is-pill:hover,
.pm-theme-trigger.is-pill.is-active {
  background: var(--surface-hover);
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.pm-theme-trigger-label {
  line-height: 1;
}

.pm-theme-menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pm-theme-menu-head {
  padding: 4px 8px 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  border-bottom: 1px solid var(--border-subtle);
  margin-bottom: 2px;
}

.pm-theme-option {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 120ms var(--ease-out-expo),
    color 120ms var(--ease-out-expo);
}

.pm-theme-option:hover {
  background: var(--surface-hover);
}

.pm-theme-option.is-active {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.pm-theme-option-ico {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: var(--surface-hover);
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.pm-theme-option.is-active .pm-theme-option-ico {
  background: var(--brand-soft);
  color: var(--brand-primary);
}

.pm-theme-option-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.pm-theme-option-label {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.25;
}

.pm-theme-option-hint {
  font-size: 10.5px;
  color: var(--text-muted);
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pm-theme-option-check {
  color: var(--brand-primary);
  flex-shrink: 0;
}
</style>
