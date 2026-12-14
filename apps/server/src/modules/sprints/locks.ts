import { Prisma, type Sprint } from '@prisma/client'

/** 锁定迭代后再读最新归属和状态，避免预览到提交期间发生的变化被覆盖。 */
export function lockSprints(tx: Prisma.TransactionClient, ids: number[]) {
  return tx.$queryRaw<Pick<Sprint, 'id' | 'name' | 'status'>[]>`
    SELECT id, name, status FROM sprints WHERE id IN (${Prisma.join(ids)})
    ORDER BY id FOR UPDATE`
}
