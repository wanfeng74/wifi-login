# Panabit Portal API

> 返回 [README](../README.md) · 文档索引 [docs/README.md](README.md)

内置 **Panabit 适配器**（`ui/src/services/portal-adapters/panabit.js`）实现以下协议，并作为新适配器的默认模板。
其他认证系统请按 [ADAPTER.md](../ADAPTER.md) 自行适配。

- 端点：`http://<portal服务器>[:端口]/api?<查询参数>`
- 响应：JSON；`code == 0` 表示成功；`code == 200` 表示 MAC 免认证已通过。
- 密码加密：AES-128-ECB / ZeroPadding，密钥 `Panabit@1024_key`（实现见 `ui/src/services/aes.js`）。

| route | action | 参数 | 说明 |
| --- | --- | --- | --- |
| portal | load_portal_conf | ip, vlan, mac, device | 加载配置/策略，建立会话 |
| webauth | user_login | auth_type, ip, mac, username, password(AES), remember_me | 账号密码登录；`code 3` 锁定（带 `left`），`2` 需改密，`255` 账密错误 |
| webauth | query_auth_stat | scene_str, ip, type | 认证状态/心跳；`data.stat != 0` 即已认证 |
| ucenter | user_offall | ip | 下线所有设备 |
| ucenter | load_user_list | ip | 在线设备列表（管理页展示） |
| ucenter | user_offone | addr | 单台下线（`addr` = 目标设备在线 IP） |

管理页的「本机」标记来自本次检测得到的本机 IP 或门户参数；设备管理入口只在适配器提供
`listDevices` 时显示。15 秒自动刷新设备列表。
