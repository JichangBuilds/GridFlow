import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { ProjectDTO, SprintDTO, UserDTO } from '@proj-manager/shared'
import { projectApi, sprintApi, userApi } from '@/api'

export const useWorkspaceStore = defineStore('workspace', () => {
  const projects = ref<ProjectDTO[]>([])
  const users = ref<UserDTO[]>([])
  const sprints = ref<SprintDTO[]>([])
  const modulesByProject = ref<Record<number, string[]>>({})
  const loaded = ref(false)

  const activeSprint = computed(
    () => sprints.value.find((s) => s.status === 'ACTIVE') ?? sprints.value[0] ?? null
  )

  let inFlightRefresh: Promise<void> | null = null

  async function refreshAll() {
    if (inFlightRefresh) return inFlightRefresh
    inFlightRefresh = (async () => {
      const [p, u, s, m] = await Promise.all([
        projectApi.list(false),
        userApi.list(false),
        sprintApi.list(),
        projectApi.listModules()
      ])
      projects.value = p
      users.value = u
      sprints.value = s
      modulesByProject.value = m
      loaded.value = true
    })().finally(() => {
      inFlightRefresh = null
    })
    return inFlightRefresh
  }

  async function refreshSprints() {
    sprints.value = await sprintApi.list()
  }

  async function refreshProjects() {
    const [p, m] = await Promise.all([projectApi.list(false), projectApi.listModules()])
    projects.value = p
    modulesByProject.value = m
  }

  async function refreshUsers() {
    users.value = await userApi.list(false)
  }

  function registerModuleSuggestion(projectId: number, moduleName: string) {
    const trimmed = moduleName.trim()
    if (!trimmed) return
    const list = modulesByProject.value[projectId] || []
    if (!list.includes(trimmed)) {
      modulesByProject.value[projectId] = [...list, trimmed].sort()
    }
  }

  return {
    projects,
    users,
    sprints,
    modulesByProject,
    loaded,
    activeSprint,
    refreshAll,
    refreshSprints,
    refreshProjects,
    refreshUsers,
    registerModuleSuggestion
  }
})
