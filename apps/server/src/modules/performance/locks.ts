import { Prisma, type PerformanceCycleStatus } from '@prisma/client'

export interface LockedPerformanceCycle {
  id: number
  status: PerformanceCycleStatus
  scoreMax: number
  selfReviewEnabled: boolean
}

type CycleLockTx = Prisma.TransactionClient | Record<string, unknown>

/**
 * 在事务内锁定考核周期父行（SELECT ... FOR UPDATE）：
 * 1. 所有周期内写操作统一先锁周期行再做状态校验（FINALIZED / selfReviewEnabled / selfReviewStatus），
 *    消除事务外校验与定稿/提交自评之间的 TOCTOU 竞态；
 * 2. recomputeCycleStats 串行化同周期排名与 A/B/C 定级重算，杜绝多人并发打分互相覆盖 rankNo / finalGrade；
 * 3. 单一锁序（cycle -> child rows）避免死锁。
 */
export async function lockPerformanceCycle(
  tx: CycleLockTx,
  cycleId: number
): Promise<LockedPerformanceCycle | null> {
  if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === 'function') {
    const rows = await (tx as Prisma.TransactionClient).$queryRaw<
      Array<{
        id: number
        status: PerformanceCycleStatus
        scoreMax: number
        selfReviewEnabled: number | boolean
      }>
    >`
      SELECT id, status, score_max AS scoreMax, self_review_enabled AS selfReviewEnabled
      FROM performance_cycles
      WHERE id = ${cycleId}
      FOR UPDATE`
    const row = rows[0]
    if (!row) return null
    return {
      id: Number(row.id),
      status: row.status,
      scoreMax: Number(row.scoreMax),
      selfReviewEnabled: Boolean(row.selfReviewEnabled)
    }
  }

  const fallbackTx = tx as {
    performanceCycle?: {
      findUnique?: (args: {
        where: { id: number }
        select: { id: true; status: true; scoreMax: true; selfReviewEnabled: true }
      }) => Promise<LockedPerformanceCycle | null>
    }
  }
  if (typeof fallbackTx.performanceCycle?.findUnique === 'function') {
    return fallbackTx.performanceCycle.findUnique({
      where: { id: cycleId },
      select: { id: true, status: true, scoreMax: true, selfReviewEnabled: true }
    })
  }
  return null
}
