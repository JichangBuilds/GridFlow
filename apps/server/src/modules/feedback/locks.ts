import { Prisma } from '@prisma/client'

type QueryableTx = Pick<Prisma.TransactionClient, '$queryRaw'> | Record<string, unknown>

/**
 * 锁定客户反馈本父行，串行化同一看板下的 seqNo 分配（单条创建 / 批量创建 / 导入 / 公网提单），
 * 防止高并发写入撞 @@unique([boardId, seqNo]) 报 409。
 */
export async function lockFeedbackBoard(tx: QueryableTx, boardId: number): Promise<boolean> {
  if (typeof (tx as { $queryRaw?: unknown }).$queryRaw !== 'function') {
    return true
  }
  const rows = await (tx as Prisma.TransactionClient).$queryRaw<Array<{ id: number }>>`
    SELECT id FROM customer_feedback_boards WHERE id = ${boardId} FOR UPDATE`
  return rows.length > 0
}

/**
 * 按 ID 升序锁定反馈记录行，防死锁并消除批量转研发需求时的并发重复建单竞态。
 */
export async function lockFeedbackItems(tx: QueryableTx, ids: number[]): Promise<number[]> {
  const uniqueIds = [...new Set(ids)].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b)
  if (uniqueIds.length === 0) return []
  if (typeof (tx as { $queryRaw?: unknown }).$queryRaw !== 'function') {
    return uniqueIds
  }
  const rows = await (tx as Prisma.TransactionClient).$queryRaw<Array<{ id: number }>>`
    SELECT id FROM customer_feedback_items WHERE id IN (${Prisma.join(uniqueIds)})
    ORDER BY id FOR UPDATE`
  return rows.map((r) => r.id)
}
