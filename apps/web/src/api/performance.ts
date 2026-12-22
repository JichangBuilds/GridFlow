import { apiClient } from './client'
import type {
  PerformanceCycleDetailDTO,
  PerformanceCycleListItemDTO,
  PerformanceCyclePatchDTO,
  PerformanceCyclePreviewDTO,
  PerformanceGrade,
  PerformanceSelfPatchDTO,
  PerformanceSelfResponseDTO,
  PerformanceTrendsDTO
} from '@proj-manager/shared'

export type SelfReviewActionType = 'return' | 'skip' | 'reopen_self'

export const performanceApi = {
  // =====================================================================
  // 员工个人视角与自评接口
  // =====================================================================

  async getMy(): Promise<PerformanceSelfResponseDTO> {
    const { data } = await apiClient.get('/performance/my')
    return data
  },

  async updateMyTaskScore(
    taskScoreId: number,
    payload: {
      selfScore?: number | null
      selfComment?: string | null
    }
  ): Promise<PerformanceSelfPatchDTO> {
    const { data } = await apiClient.patch(`/performance/my/task-scores/${taskScoreId}`, payload)
    return data.patch
  },

  async batchUpdateMyTaskScores(
    cycleId: number,
    ids: number[],
    payload: {
      selfScore?: number | null
      selfComment?: string | null
    }
  ): Promise<{ patch: PerformanceSelfPatchDTO; updatedCount: number }> {
    const { data } = await apiClient.post(
      `/performance/my/cycles/${cycleId}/task-scores/batch-update`,
      { ids, data: payload }
    )
    return data
  },

  async updateMySummary(
    cycleId: number,
    selfSummary: string | null
  ): Promise<PerformanceSelfPatchDTO> {
    const { data } = await apiClient.patch(`/performance/my/cycles/${cycleId}/summary`, {
      selfSummary
    })
    return data.patch
  },

  async submitMySelfReview(
    cycleId: number
  ): Promise<PerformanceSelfResponseDTO & { message: string }> {
    const { data } = await apiClient.post(`/performance/my/cycles/${cycleId}/submit`)
    return data
  },

  // =====================================================================
  // 管理端考核配置、复评、定级与归档接口
  // =====================================================================

  async preview(params: {
    month?: string
    sprintIds?: number[]
    cycleId?: number
  }): Promise<PerformanceCyclePreviewDTO> {
    const query: Record<string, string> = {}
    if (params.month) query.month = params.month
    if (params.sprintIds !== undefined) {
      query.sprintIds = params.sprintIds.join(',')
    }
    if (params.cycleId) {
      query.cycleId = String(params.cycleId)
    }
    const { data } = await apiClient.get('/performance/preview', { params: query })
    return data
  },

  async listCycles(): Promise<PerformanceCycleListItemDTO[]> {
    const { data } = await apiClient.get('/performance/cycles')
    return data.items
  },

  async getCycle(id: number): Promise<PerformanceCycleDetailDTO> {
    const { data } = await apiClient.get(`/performance/cycles/${id}`)
    return data.cycle
  },

  async getTrends(): Promise<PerformanceTrendsDTO> {
    const { data } = await apiClient.get('/performance/trends')
    return data
  },

  async createCycle(payload: {
    month: string
    title?: string
    sprintIds: number[]
    memberUserIds: number[]
    selfReviewEnabled?: boolean
    selfReviewDeadline?: string | null
    selfWeight?: number
    allowSelfView?: boolean
    remark?: string | null
  }): Promise<PerformanceCycleDetailDTO> {
    const { data } = await apiClient.post('/performance/cycles', payload)
    return data.cycle
  },

  async updateCycle(
    id: number,
    payload: {
      title?: string
      sprintIds?: number[]
      memberUserIds?: number[]
      selfReviewEnabled?: boolean
      selfReviewDeadline?: string | null
      selfWeight?: number
      allowSelfView?: boolean
      remark?: string | null
    }
  ): Promise<PerformanceCycleDetailDTO> {
    const { data } = await apiClient.patch(`/performance/cycles/${id}`, payload)
    return data.cycle
  },

  async syncCycle(id: number): Promise<{
    cycle: PerformanceCycleDetailDTO
    syncSummary: { addedTasks: number; updatedTasks: number; removedTasks: number }
  }> {
    const { data } = await apiClient.post(`/performance/cycles/${id}/sync`)
    return data
  },

  async fillReference(
    cycleId: number,
    memberReviewId?: number
  ): Promise<{ patch: PerformanceCyclePatchDTO; filledCount: number }> {
    const { data } = await apiClient.post(`/performance/cycles/${cycleId}/fill-reference`, {
      ...(memberReviewId ? { memberReviewId } : {})
    })
    return data
  },

  async updateTaskScore(
    taskScoreId: number,
    payload: {
      managerScore?: number | null
      score?: number | null
      comment?: string | null
      isExcluded?: boolean
      excludeReason?: string | null
    }
  ): Promise<PerformanceCyclePatchDTO> {
    const { data } = await apiClient.patch(`/performance/task-scores/${taskScoreId}`, payload)
    return data.patch
  },

  async batchUpdateTaskScores(
    cycleId: number,
    ids: number[],
    payload: {
      managerScore?: number | null
      score?: number | null
      comment?: string | null
    }
  ): Promise<{ patch: PerformanceCyclePatchDTO; updatedCount: number }> {
    const { data } = await apiClient.post(
      `/performance/cycles/${cycleId}/task-scores/batch-update`,
      { ids, data: payload }
    )
    return data
  },

  async batchAdoptSelfScores(
    cycleId: number,
    ids: number[]
  ): Promise<{
    patch: PerformanceCyclePatchDTO
    adoptedCount: number
    skippedNoSelfCount: number
  }> {
    const { data } = await apiClient.post(
      `/performance/cycles/${cycleId}/task-scores/batch-adopt-self`,
      { ids }
    )
    return data
  },

  async selfReviewAction(
    memberReviewId: number,
    action: SelfReviewActionType
  ): Promise<{ patch: PerformanceCyclePatchDTO; message: string }> {
    const { data } = await apiClient.post(
      `/performance/member-reviews/${memberReviewId}/self-review-action`,
      { action }
    )
    return data
  },

  async updateMemberReview(
    memberReviewId: number,
    payload: {
      finalGrade?: PerformanceGrade
      behaviorComment?: string | null
    }
  ): Promise<PerformanceCyclePatchDTO> {
    const { data } = await apiClient.patch(`/performance/member-reviews/${memberReviewId}`, payload)
    return data.patch
  },

  async finalizeCycle(id: number): Promise<{ cycle: PerformanceCycleDetailDTO; message: string }> {
    const { data } = await apiClient.post(`/performance/cycles/${id}/finalize`)
    return data
  },

  async reopenCycle(
    id: number,
    reason: string
  ): Promise<{ cycle: PerformanceCycleDetailDTO; message: string }> {
    const { data } = await apiClient.post(`/performance/cycles/${id}/reopen`, { reason })
    return data
  },

  async deleteCycle(id: number): Promise<{ message: string }> {
    const { data } = await apiClient.delete(`/performance/cycles/${id}`)
    return data
  },

  async exportExcel(id: number, month: string): Promise<void> {
    const res = await apiClient.get(`/performance/cycles/${id}/export`, {
      responseType: 'blob'
    })
    const blob = new Blob([res.data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${month}-研发绩效考核汇总.xlsx`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  },

  async getMemberMarkdown(
    cycleId: number,
    memberReviewId: number
  ): Promise<{ markdown: string; userName: string; month: string }> {
    const { data } = await apiClient.get(
      `/performance/cycles/${cycleId}/members/${memberReviewId}/markdown`
    )
    return data
  }
}
