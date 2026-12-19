# 反馈接口历史契约（当前停用）

> 返回 [README](../README.md) · 文档索引 [docs/README.md](README.md)

> **状态：默认停用。** 客户端反馈页与主页入口在当前版本不编译（`ui/build.config.json` 中 `feedback=false`）；
> 主页不显示反馈按钮。反馈页源码保留在 `ui/src/pages/feedback/feedback.vue` 供 Fork 参考，可用
> `WIFI_LOGIN_FEEDBACK=1` 构建开关恢复页面注册与入口。
>
> 官网前端（`site/`）、反馈服务（`server/`）、采集脚本（`site/clients/`）与相关 AI skill 不在本仓库目录中；
> 下述接口是历史设计契约，仅作为需要自建反馈服务的参考，不表示当前仓库包含对应服务端实现。

## 1. 历史接口概览

- 服务监听默认 `http://127.0.0.1:8787`（`PORT` 可覆盖），端点前缀 `/api/v1`。
- 反馈工单模型（节选）：`id`、`status`（open/triaged/fixed/wontfix/duplicate）、`createdAt`、`source`
  （pen/cli/web/api/curl）、`summary`、`description`、`steps`、`contact`、`app`、`device`、`network`、
  `status0`、`logs[]`、`attachments[]`、`tags[]`、`notes[]`、`meta`。
- `id` 规则：`FB-<yyyyMMdd>-<6 位 base36 大写>`。
- 服务端提交时应对密码类字段（`password=` / `pwd=` / `pass=`）做自动脱敏，并返回 `masked` 数量。
- 日志正文、工单 JSON 与索引保存在服务端数据目录（历史实现为 `server/data/`）。

## 2. 写入端点

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/v1/feedback` | 标准 JSON 提交；`summary` 必填；body ≤ 1 MiB |
| GET | `/api/v1/feedback/quick` | 单请求一键反馈；内容放在查询串，整行 ≤ 12000 字节 |
| POST | `/api/v1/feedback/:id/append` | 分片续传（客户端需要请求体时） |
| POST | `/api/v1/feedback/:id/comment` | 补充信息 / 维护者备注 |
| POST | `/api/v1/feedback/:id/status` | 维护者修改状态（需 `ADMIN_TOKEN`） |
| DELETE | `/api/v1/feedback/:id` | 删除工单（需 `ADMIN_TOKEN`） |

`quick` 端点历史参数：`s`（摘要，必填）、`d`（描述）、`c`（联系）、`v/a/b`（版本/appid/构建）、
`m/fw/sn`（机型/固件/序列号）、`ssid/ip/gw/need/adp/portal/probe`（网络）、`st`（status.json）、
`log`（日志块）、`seq/id/token/finish`（续传）、`src`、`tags`。首次提交返回 `201` 及 `upload` 分片信息。

## 3. 读取端点

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/ai/tickets` | Markdown/JSON 工单列表（`limit/status/q/platform`） |
| GET | `/api/v1/ai/ticket/:id` | 单条完整 Markdown（含设备、网络、日志、备注、排查提示） |
| GET | `/api/v1/feedback/:id` | 结构化 JSON |
| GET | `/api/v1/feedback/:id.md` | 单条 Markdown 别名 |
| GET | `/api/v1/feedback/:id.issue.md` | 可直接粘贴到 GitHub Issue 的正文 |
| GET | `/api/v1/stats` | 数量统计 |
| GET | `/healthz` | 健康检查 |

## 4. 错误约定

错误返回 `{"ok":false,"error":"<code>","message":"<人话>"}`：`400 bad_request/missing_summary`、
`403 bad_token`、`404 not_found`、`409 seq_gap/too_many_chunks`、`410 draft_expired`、
`413 url_too_long/payload_too_large`、`429 rate_limited`、`503 admin_disabled`。

## 5. 客户端现状

应用内 `ui/src/services/feedback.js` 仍保留客户端代码（默认随页面一起不编译入口），其能力包括采集版本、
设备/网络摘要、日志尾部并提交到 `FEEDBACK_SITE` 配置的地址。由于服务已停用，当前不提供公开反馈受理入口。

需要恢复完整反馈能力时，请 Fork 后自行部署服务端并配置 `FEEDBACK_SITE` / 构建开关；
注意日志与设备信息中的隐私字段需自行脱敏。
