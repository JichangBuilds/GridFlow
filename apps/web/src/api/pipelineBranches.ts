import type { YunxiaoPipelineSourceDTO } from '@proj-manager/shared'
import { yunxiaoApi } from './index'

function repositoryAddress(repo: string) {
  // Normalize HTTPS, ssh:// and Git's user@host:path forms to the same host and path.
  const address = repo.trim().replace(/^([^/@:]+@[^/:]+):/, 'ssh://$1/')
  const url = address.includes('://') ? new URL(address) : undefined
  const path = decodeURIComponent(url?.pathname ?? address).replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
  return { host: url?.hostname.toLowerCase(), path }
}

async function findRepository(repo: string, sourceType: string) {
  if (/^\d+$/.test(repo)) return repo
  const source = repositoryAddress(repo)
  const codeup = /^(codeup|aliyungit)$/i.test(sourceType) || source.host === 'codeup.aliyun.com'
  const name = source.path.split('/').pop()
  if (!name) throw new Error('代码源缺少仓库路径')

  // Match the complete clone address so repositories in different groups may share a name.
  for (let page = 1; ; page++) {
    const result = await yunxiaoApi.listRepos({ search: name, page, perPage: 100 })
    const match = result.items.find(candidate => {
      const urls = [candidate.httpUrlToRepo, candidate.sshUrlToRepo, candidate.webUrl]
      return urls.some(value => {
        if (!value) return false
        const address = repositoryAddress(value)
        return address.path === source.path && (!source.host || address.host === source.host)
      }) || (codeup && candidate.pathWithNamespace === source.path)
    })
    if (match) return match.id
    if (result.items.length < 100 || page * 100 >= result.total) break
  }
  // Codeup also accepts a URL-encoded full repository path (including the organization).
  if (codeup) return source.path
  throw new Error('当前账号在云效 Codeup 中找不到此代码源对应的仓库')
}

export async function listPipelineBranches(source: Pick<YunxiaoPipelineSourceDTO, 'type' | 'repo'>) {
  if (!source.repo) throw new Error('代码源缺少仓库地址')
  const repository = await findRepository(source.repo, source.type)
  const names = new Set<string>()
  let defaultBranch = ''
  for (let page = 1; ; page++) {
    const branches = await yunxiaoApi.listBranches(repository, { page, perPage: 100 })
    const previousCount = names.size
    for (const branch of branches) {
      if (!branch.name) continue
      names.add(branch.name)
      if (branch.defaultBranch) defaultBranch = branch.name
    }
    if (branches.length < 100 || names.size === previousCount) break
  }
  return { names: [...names], defaultBranch }
}
