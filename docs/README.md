# 文档索引

> 返回 [README](../README.md)

本目录是 wifi-login 的维护与集成文档。按读者分组：

## 使用者

| 文档 | 内容 |
| --- | --- |
| [README](../README.md) | 功能、支持机型、安装、使用、常见问题 |
| [CHANGELOG](../CHANGELOG.md) | 逐版本变更 |

## 适配器开发者

| 文档 | 内容 |
| --- | --- |
| [ADAPTER](../ADAPTER.md) | 适配器接口契约、抓取认证页、分析与注册全流程 |
| [SKILL](../SKILL.md) | 配套 AI skill：从认证页分析到产出适配器 |
| [panabit-api](panabit-api.md) | Panabit Portal 协议（端点 / 参数 / 返回码 / 密码加密） |
| [h3c-imc-portal](h3c-imc-portal.md) | H3C iMC Portal 协议、实现与排障 |

## 平台与运行时维护者

| 文档 | 内容 |
| --- | --- |
| [project](project.md) | 工程结构、平台矩阵、CI 构建、离线测试、发版 |
| [cvi-jsapi-http](cvi-jsapi-http.md) | CVI / 纯固件 JSAPI 实测与平台层实现 |
| [firmware-runtime-regressions](firmware-runtime-regressions.md) | 固件运行时回归记录与验证边界 |

## 集成与排障

| 文档 | 内容 |
| --- | --- |
| [external-api](external-api.md) | 外部调用、页面入口、回调字段、数据与日志位置、日志标签 |
| [feedback-api](feedback-api.md) | 反馈接口历史契约（客户端反馈页当前默认停用） |

## 按问题找文档

| 我想… | 看这里 |
| --- | --- |
| 装到设备上 / 从设置进清理页 | [README](../README.md)「安装」「使用」 |
| 为什么装完原生库没生效 / 怎么更新 | [README](../README.md)「安装」、[project](project.md)「平台与产物」 |
| 原生库包内目录为什么是 `libs/arm64` / `libs/arm` | [project](project.md)「构建」 |
| 新认证系统（校园网 / 企业门户） | [ADAPTER](../ADAPTER.md)、[panabit-api](panabit-api.md)、[h3c-imc-portal](h3c-imc-portal.md) |
| 排障：为什么显示「无需登入」/ 登不上 / 检测页显示降级 | [README](../README.md)「连通性判定」「兼容性与降级」+ [external-api](external-api.md) 日志标签 |
| 32 位 / CVI 机型网络与存储怎么走 | [cvi-jsapi-http](cvi-jsapi-http.md) |
| 改代码 / 加页面 / 发版 | [project](project.md) |
| 从别的小程序拉起本应用 | [external-api](external-api.md) |
| 离线测试怎么跑、包含哪些套件 | [project](project.md)「测试」 |
| 反馈页为什么不见了 / 能否恢复 | [feedback-api](feedback-api.md)、[project](project.md)「反馈构建开关」 |
