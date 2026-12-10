import { computed } from 'vue'
import { useWorkspaceStore } from '@/stores/workspace'

/** 根据 projectId 快速解析项目标识色，统一复用避免跨页面重复构建 Map */
export function useProjectColor() {
  const workspace = useWorkspaceStore()

  const colorMap = computed(() => {
    const map = new Map<number, string>()
    for (const p of workspace.projects) {
      map.set(p.id, p.color)
    }
    return map
  })

  function projectColor(projectId: number | null | undefined) {
    if (!projectId) return '#64748b'
    return colorMap.value.get(projectId) || '#2563eb'
  }

  return { projectColor }
}
