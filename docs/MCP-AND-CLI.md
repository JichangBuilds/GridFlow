# GridFlow MCP + CLI 使用说明

> 能力源只有一处：GridFlow 的 REST API。MCP 与 CLI 都是它的薄壳，因此校验、权限、操作审计、状态语义与网页端完全一致。

## 1. 先拿一个 API 令牌

网页：**系统管理 → 基础管理 → API 令牌 → 新建令牌**
- 明文只显示一次，关闭后不可再查看
- 可选有效期（留空为长期）
- 吊销立即生效；「最近使用」可用于判断令牌是否还在被用

命令行等价物：

```bash
curl -sX POST http://127.0.0.1:3001/api/api-tokens \
  -H "Authorization: Bearer <你的登录 JWT>" \
  -H 'Content-Type: application/json' \
  -d '{"name":"pi 客户端","expiresInDays":90}'
```

令牌形如 `gf_<48位hex>`，所有请求带 `Authorization: Bearer gf_...`。

## 2. MCP 端点

```
POST http://100.96.247.26:8096/api/mcp        # 或 http://127.0.0.1:3001/api/mcp
Authorization: Bearer gf_xxx
Content-Type: application/json
```

协议：Streamable HTTP + JSON-RPC 2.0，支持 `initialize` / `tools/list` / `tools/call`。

### 工具面（6 个域，42 个 action）

| 工具 | actions |
|---|---|
| `projects` | list, modules, create, update, delete |
| `sprints` | list, create, update, delete, carry_over_preview, carry_over, carry_over_records |
| `work_items` | list, create, update, update_status, delete, logs, batch_create, batch_update, batch_delete, reorder |
| `assets` | summary, servers, server_detail, services, redis_map, mini_programs, cloud_accounts, domains, domain_records, audit_logs |
| `system` | me, analytics_overview, login_logs, operation_logs, users |
| `yunxiao` | config, repos, pipeline_groups, pipelines |

调用形态（`params` 直接透传给对应 REST，路径里的 `:id` 从 `params` 取）：

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call",
 "params":{"name":"work_items","arguments":{"action":"list","params":{"onlyMine":true,"sprintId":"scheduled"}}}}
```

### 接到 pi / Claude Code

`~/.pi/agent/mcp.json` 里加一段（**改这个文件会影响本机所有 agent run，改前确认**）：

```json
{
  "mcpServers": {
    "gridflow": {
      "url": "http://100.96.247.26:8096/api/mcp",
      "headers": { "Authorization": "Bearer gf_xxx" }
    }
  }
}
```

## 3. CLI（`gfl`）

```bash
gfl help                                # 帮助
gfl mine                                # 我当前迭代未完成的任务（最常用）
gfl status 12 待上线                     # 回填状态（支持中文状态名）
gfl add --desc "登录加验证码" --project 1 --sprint 1 --type REQ --priority P1
gfl logs 12                             # 变更轨迹
gfl work_items list --onlyMine true --pageSize 20
gfl sprints list
gfl assets servers
gfl system me --json
```

- 安装：
  ```bash
  install -m 755 tools/cli/gfl.mjs ~/.local/bin/gfl
  ```
- 命名说明：命令名取 `gfl`（Grid**F**low 的短写）。不用 `gf`：它是 GoFrame 官方 CLI 的命令名，团队里写 GoFrame 的机器必然撞名；也不用 `gridflow` 全名——太长，日常敲不划算。
- 令牌：默认读 `~/.gridflow/mcp-token.txt`，可用 `GF_TOKEN` 覆盖
- 地址：默认 `http://127.0.0.1:3001`，失败自动回落 `http://100.96.247.26:8096`，`GF_BASE` 可覆盖
- 输出：默认中文表格（状态/类型显示中文标签），`--json` 输出原始 JSON 便于管道

## 4. 已验证 / 未实现

**已实测通过**：initialize、tools/list、system.me、work_items.create / list(onlyMine) / update / update_status / logs / delete、非法状态 400、令牌吊销后 401。

**尚未实现**（下一步）：
- 版本（releases）实体与「版本 ↔ 功能」查询（目前 `releaseVersion` 只是工作项上的字符串字段，没有界面入口）
- 统计卡片对自定义状态的分桶（自定义状态计入完成率，但不出现在固定 KPI 卡里）
- CLI 分页/管道友好输出（当前一次最多返回默认页大小）
