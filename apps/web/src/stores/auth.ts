import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { UserDTO } from '@proj-manager/shared'
import { authApi } from '@/api'

export const useAuthStore = defineStore('auth', () => {
  const token = ref<string>(localStorage.getItem('pm_token') || '')
  const user = ref<UserDTO | null>(
    (() => {
      try {
        const raw = localStorage.getItem('pm_user')
        return raw ? (JSON.parse(raw) as UserDTO) : null
      } catch {
        return null
      }
    })()
  )

  const isAuthenticated = computed(() => Boolean(token.value))
  const isAdmin = computed(() => user.value?.role === 'ADMIN')

  async function login(username: string, password: string) {
    const res = await authApi.login({ username, password })
    token.value = res.token
    user.value = res.user
    localStorage.setItem('pm_token', res.token)
    localStorage.setItem('pm_user', JSON.stringify(res.user))
  }

  async function fetchMe() {
    if (!token.value) return
    const me = await authApi.me()
    user.value = me
    localStorage.setItem('pm_user', JSON.stringify(me))
  }

  function logout() {
    token.value = ''
    user.value = null
    localStorage.removeItem('pm_token')
    localStorage.removeItem('pm_user')
  }

  return { token, user, isAuthenticated, isAdmin, login, fetchMe, logout }
})
