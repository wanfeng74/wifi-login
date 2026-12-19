<div align="center">

<img src="ui/icon.png" width="120" height="120" alt="WiFi 网络认证 应用图标">

# WiFi 网络认证

**有道词典笔上的 WiFi 认证助手**：检测连通性 → 自动识别门户 → 账号登录 → 在线设备管理。

[![Build](https://github.com/xiroic-x/wifi-login/actions/workflows/build.yml/badge.svg)](https://github.com/xiroic-x/wifi-login/actions/workflows/build.yml)
[![Release](https://img.shields.io/github/v/release/xiroic-x/wifi-login?sort=semver)](https://github.com/xiroic-x/wifi-login/releases)
[![License](https://img.shields.io/badge/license-MIT%20%2B%20GPLv3-blue)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-RK%20%7C%20ARMv7%20%7C%20CVI-informational)](#支持机型与产物)

[功能](#功能) · [机型与产物](#支持机型与产物) · [安装](#安装) · [使用](#使用) ·
[兼容性与降级](#兼容性与降级) · [开发与构建](#开发与构建) · [文档导航](#文档导航) · [常见问题](#常见问题)

</div>

> [!WARNING]
> **项目处于低维护状态。** 常规功能开发已暂停，当前主要处理缺陷修复、兼容性维护与经过验证的 PR；不再承诺固定的功能更新节奏或问题反馈响应时间。
>
> 现有源码与产物按当前状态保留。欢迎 [Fork 仓库](https://github.com/xiroic-x/wifi-login/fork) 自行编译、适配和继续维护。应用内与官网反馈页已停用，问题请通过 PR 或 Fork 跟进。

---

## 功能

- **认证框架 + 模块化适配器**：页面只负责检测、登录与展示；协议收在 `ui/src/services/portal-adapters/`。
  内置 **Panabit**（默认实现与演示模板）和 **H3C iMC Portal** 两个适配器，支持自动识别、手选与按 WiFi 记住上次成功的适配器。
- **连通性检测**：小米 / vivo / 华为三个 `generate_204` 端点并发探测；204 只作为证据，还需要用百度 / 腾讯等非探测源复核，避免被“探测源免认证”的门户误导。
- **Panabit 登录**：账号密码登录（AES-128-ECB/ZeroPadding）、密码错误 / 锁定 / 需改密等状态归一化；支持在线设备列表、本机标记、单台下线与全部下线。
- **H3C iMC Portal 登录**：支持 `pws?t=li` 登录、验证码图片、Cookie 会话、登录结果解析、`heartBeatCyc` 心跳保活与 `pws?t=lo` 下线；校园网常见错误码有本地中文映射。
- **记住账号/密码**：按当前 WiFi 名称隔离保存；固件 KV 为权威存储，文件为副本（RK 版）；保存后回读校验，界面只显示掩码。
- **功能检测页**：展示真实系统信息（SKU / 主机名 / PCBA / 词笔 OS / 内核 / 架构 / 板型 / SoC）、固件 API、运行时模块、原生库实际加载状态、五项自检与兼容性结论。
- **兼容性检测**：启动时真实调用存储、页面基类、原生库与网络，给出「兼容 / 兼容（降级）/ 不兼容」；判据是能力实测，不是机型白名单。
- **原生库动态加载与回退**：RK 版运行时加载自研 `panet`（`libjsapi_panet.so`），失败时自动回退固件 `$falcon.jsapi.http`，不会因为 `.so` 缺失而黑屏；瞬时网络失败只暂时切换固件通道，5 秒冷却后允许幂等请求重试原生并自动恢复。
- **数据清理与迁移**：清理页明确列出将删除与保留的内容；旧版 `/userdisk/xiro/` 下的账号/状态/日志在启动时一次性迁入 `$dataDir`，不覆盖新数据。
- **问题反馈页（默认停用）**：反馈页源码保留，但默认不编译、主页不显示入口；可通过构建开关 `WIFI_LOGIN_FEEDBACK=1` 恢复客户端页面。
- **自适应界面**：设计视口固定 960，运行时按屏幕等比缩放；兼容 960×266 横条屏与竖屏全面屏。
- **桌面图标**：manifest 的 `props.addDesktop` 覆盖 melon / x3s / plum / apollo / coco / almond 平台；图标使用 `ui/icon.png`。

## 支持机型与产物

按「架构 × libc × 设备库版本」分档；**位宽看固件用户态而不是 SoC**，同为 32 位 glibc 时 buildroot 与 Linaro 两档不可混用。一个档位一个包，按系列发布。

| 系列资产 | 平台 / 工具链 | 覆盖机型 | 真机状态 |
| --- | --- | --- | --- |
| `X-series.amr` | RK aarch64 glibc（`aarch64--glibc--stable-2018.11-1`） | G3 / K3 / P5 / X3S / X5 Pro / X6 Pro / X7 / X7P / space one / space X / 二代 / 三代 / Y05 / apollo pro | X6 Pro 已实测；其余待复测 |
| `S-series.amr` | ARMv7 glibc buildroot（`armv7-eabihf--glibc--stable-2018.11-1`） | S6 / S6P / S7 / Y18 | CI 可构建，待真机复测 |
| `X5-series.amr` | ARMv7 glibc Linaro（`arm-unknown-linux-gnueabihf`） | X5 / X6 | CI 可构建，待真机复测 |
| `A-series.amr` | ARMv7 uClibc（`armv7-eabihf--uclibc--bleeding-edge-2018.11-1`） | A6 / A6P / A7 / A7P / E6 / E6P / Y15 / Y15P | CI 可构建，待真机复测 |

- 平台参数、工具链地址、ABI 上限与原生库包内目录在 `.github/devices/cfg.json`；
- 系列到平台的映射在 `.github/devices/series.json`；
- 新增机型需要同时更新 `cfg.json`、`series.json` 与 workflow 手动触发的下拉选项（下拉写死在 workflow 中）。

另有纯固件 JSAPI 平台 `cvi`（不编译 `.so`，使用固件 `$falcon.jsapi.http` / `storage`）用于没有自带原生库的固件。它对应的是“能力档位”而不是具体系列，因此构建为 **CVI 中间产物，不随系列 Release 发布**；需要时从 Actions 产物下载或按 `docs/project.md` 本地构建。

### 包内原生库目录

每个原生平台包按架构放置自研库：

```text
ui/libs/
  arm64/libjsapi_panet.so   # RK aarch64 / 32 位系列包使用 libs/arm/
  arm/libjsapi_panet.so     # S / X5 / A 系列
```

这些目录名遵循小程序的架构目录规则（`libs/arm64`、`libs/arm`）；经过安装后，框架会把选中架构的 `.so` 解压为应用槽位下的 `libs/libjsapi_panet_<hash>.so`。CI 不提交预编译产物，构建前从 `native/panet` 与 `native/sdk` 源码交叉编译。

## 安装

从 [Releases](https://github.com/xiroic-x/wifi-login/releases) 下载与设备系列匹配的 `.amr`（不要把 X 系列包装到 32 位 S/X5/A 机型上）：

```sh
# 推送到设备临时目录
adb push X-series.amr /tmp/wifi-login.amr

# 安装（注意：覆盖安装不会重新提取 libs/*.so；如本次更新了原生库，先卸载再安装）
adb shell "miniapp_cli install /tmp/wifi-login.amr"

# 启动应用（不带页面参数；进入指定页面用裸页面名，不要加 --）
adb shell "miniapp_cli start 8001865309000001"
# 例：adb shell "miniapp_cli start 8001865309000001 diag"
```

> **先卸载再安装**：同一 appid 已安装时，框架只更新 JS 页面，不会重新解包原生库。需要更新 `.so` 时先 `miniapp_cli uninstall 8001865309000001` 再安装。
> **卸载会清空应用数据**（含记住的账号），卸载前请备份 `$dataDir`。覆盖更新 JS 时通常不需要卸载；只有原生库变化才需要。
> **启动参数**：`miniapp_cli start <appid> --diag` 会把 `--diag` 当成页面名（日志出现 `--diag.js.bin` 错误）；正确写法是 `miniapp_cli start 8001865309000001 diag`。屏幕休眠时框架只执行 `onLaunch`，先唤醒屏幕再启动/截图。

通过 SSH 操作词典笔时，把 `adb shell` 换成对应的 SSH 命令即可。运行日志位于 `$dataDir/wifi.log`，机器可读状态为 `$dataDir/status.json`。

## 数据位置与生命周期

所有业务数据只写入应用私有数据目录 `$dataDir`，不硬编码 `/userdata` 或 `/userdisk` 的具体挂载路径：

```text
$dataDir = <框架注入的应用数据目录>
# X6 Pro 实测为：
# /userdisk/miniapp/data/mini_app/pkg/8001865309000001/data

wifi.log              运行日志（超过上限自动轮转）
wifi_account.json     按 WiFi 保存的账号（RK 平台；CVI 走固件 KV）
status.json           最后一次检测结果（RK 平台）
account_rev.json      账号双写版本水位
```

- 覆盖安装保留 `data/`；卸载应用时随应用一起删除。需要保留数据请先备份 `$dataDir`。
- 不向 `/tmp` 或安装目录 `$workspace` 写入业务数据。
- 旧版曾使用 `/userdisk/xiro/`，应用启动时只**读取**该旧目录并迁移到 `$dataDir`，然后写入迁移标记；不会把新数据写回旧路径。
- 构建产物与开发临时文件不属于业务数据；安装包传输可用 `/tmp`，安装完成后自行清理。

## 使用

1. **检测**：打开应用自动检测；顶栏「重新检测」可手动重检。
2. **登录**：检测到需要认证后出现登录表单，填写账号密码并登录；「记住密码」默认开启。
3. **设备管理**：只有适配器提供 `listDevices`（如 Panabit）时才显示入口，可查看在线设备、单台或全部下线。
4. **功能检测**：顶栏「功能检测 / 检测」页查看真实系统信息、原生库与固件 API、兼容性判定和五项自检。
5. **数据清理**：系统设置「空间清理」进入清理页，确认后删除全部已保存账号。
6. **关于**：版本、仓库、QQ 群二维码。反馈页默认关闭。

## 连通性判定

1. **并发探测**：小米 / vivo / 华为三个端点同时请求；`204 + 空体` 只作为证据，出现 `3xx + Location`、被改写正文、非 204 响应等门户证据立即判 `portal`。
2. **非探测源复核**：拿到 204 后，用百度 / 腾讯等普通站点复核；任一复核成功才判 `free`，并记录 `confirm=` / `freeCount=`；复核被拦截判 `portal`，复核不通判 `offline`。

因此某些门户“只放行 generate_204”时不会误显示「无需登入」。

## 兼容性与降级

启动时真实调用以下能力并把结果写入日志与检测页：

| 检查项 | 方法 | 不通过的表现 |
| --- | --- | --- |
| 存储 | 写入一条标记并读回 | `unsupported`：账号无法保存 |
| 页面基类 | 探测 `$falcon.Page` | `degraded`：使用兜底实现 |
| 原生扩展 | 探测 `panet` 是否加载 | `degraded`：改用固件 JSAPI |
| 网络 | 实际请求探测端点 | `degraded`：通常只是未连上 WiFi |

**RK 通道策略**：`panet` 通过运行时动态 import 加载，失败会回退固件 `$falcon.jsapi.http`，界面不会黑屏。若一次原生请求失败或返回 200 空响应，且固件回退成功，会暂时将后续请求（含 POST）切到固件通道，避免登录 POST 卡在原生通道；这个状态不是永久锁死，**5 秒冷却后允许幂等请求重试原生**，原生返回有效响应即恢复，后续 POST 再走原生。带副作用的 POST 失败绝不重放到固件，已发出的请求不会重放。

**检测页**现在通过平台层的实际加载结果报告 `原生 panet=可用/无`，不再只检查 `$falcon.jsapi.panet` / 全局变量，避免动态加载场景误报「原生 panet=无」。

## 开发与构建

- 工程结构、构建矩阵、测试与发版流程见 [docs/project.md](docs/project.md)。
- 适配器契约与开发全流程见 [ADAPTER.md](ADAPTER.md)；AI 辅助适配见 [SKILL.md](SKILL.md)。

### 离线测试

需要 Node 18（CI 使用 18）；每个套件独立进程运行：

```sh
export PATH=/opt/node18/bin:$PATH
for f in test/*.test.mjs; do node "$f" || exit 1; done
```

当前包含：`backend-fallback`（27）、`firmware-runtime`（15）、`h3c-imc`（41）、`multi-device`（11）、`storage-consistency`（27）、`store-cvi`（4），共 125 项离线断言。测试不依赖真机，但真机行为仍需按需复核。

### CI 与发布

- `.github/workflows/build.yml`：push `main` / PR / 打 `v*` 标签或手动 `workflow_dispatch` 触发；先跑离线测试，再按矩阵构建各平台 AMR。
- 平台中间产物命名 `<平台>-amr-files-<run_number>`，保留 7 天；Release 阶段合并为四个系列资产（CVI 中间产物不发布）。
- 版本号唯一来源是 `ui/package.json`；`scripts/set-version.mjs` 同步 `ui/src/services/version.js`。正式版 `x.y.z`，测试版 `x.y.z.w`（或带后缀）自动标记 prerelease，不占 latest。
- 打 tag 推送后由 release job 创建/更新 Release，并从 `CHANGELOG.md` 对应版本段生成发布说明。

### 本地构建

```sh
pnpm install -C ./ui
pnpm -C ui build      # 调试包
pnpm -C ui package    # 生产包（aiot-cli -c -q -p，QuickJS 编译）
```

本地包不含原生 `.so`（由 CI 从源码交叉编译）；需要原生能力请使用 CI 产物。请使用 Node 16/18，Node ≥22 的旧 webpack 插件会报 `http_parser` 错误。

## 数据与安装规范

- 业务数据只写入 `$dataDir`；不写 `/tmp` 或安装目录。旧版 `/userdisk/xiro/` 仅作一次性只读迁移。
- appid 与包内原生库命名固定；原生模块 `panet` 对应 `libs/arm64/` 或 `libs/arm/` 下的 `libjsapi_panet.so`。
- 页面必须在 `ui/src/app.json` 注册；反馈页默认由 `configure.mjs` 移除，开关开启时才注册。
- 生产包使用 `aiot-cli -c -q -p`；版本单一来源 `ui/package.json`，同步生成 `version.js`。
- 安装后使用 `miniapp_cli start 8001865309000001` 启动；更新原生库前先卸载（先备份 `$dataDir`）。
- 界面文案不使用 emoji 或生僻符号；图标使用 PNG 资源。
- 启动页不主动 `finish()`；覆盖安装保留 `$dataDir`，卸载会随应用删除。

## 常见问题

**Q：界面显示不全 / 被裁切？**
设计视口固定 960，运行时按逻辑宽度缩放；在「功能检测」页核对逻辑/物理屏幕尺寸。

**Q：密码没保存住？**
保存会等待写入并回读校验，日志有 `已记住账号 … 回读校验=通过/失败`；RK 使用固件 KV 为权威、文件作副本；检查登录时「记住密码」开关与存储自检结果。

**Q：原生库没生效？**
覆盖安装不会重新解包 `libs/*.so`，更新原生库需先 `uninstall` 再 `install`（先备份 `$dataDir`）。检测页应显示 `原生 panet=可用`；若显示「无」但固件 `http` 可用，应用会回退到固件通道并保持可用。

**Q：启动后黑屏 / 页面打不开？**
先确认屏幕已点亮；检查是否使用了错误的 `miniapp_cli start <appid> --diag`（应为裸页面名 `diag`）。应用层面原生库缺失会走固件回退，不会静态加载导致整页黑屏。

**Q：明明没登入却显示「无需登入」？**
204 必须经非探测源复核；复核结果见日志 `status=free ... confirm=... freeCount=...`。

**Q：登录不上 / 一直提示需要认证？**
先看「功能检测」页的存储、网络自检与兼容性；再看 `$dataDir/wifi.log` 中的 `[检测]`、`[适配器]`、`[登录]`、`[心跳]` 标签。H3C 错误码表见 [docs/h3c-imc-portal.md](docs/h3c-imc-portal.md)。

**Q：怎么彻底清掉保存的账号？**
系统设置 → 空间清理 → 本应用，或打开应用「数据清理」页确认。

## 文档导航

完整索引见 **[docs/README.md](docs/README.md)**：

| 文档 | 内容 |
| --- | --- |
| [ADAPTER.md](ADAPTER.md) | 适配器接口契约与开发全流程 |
| [SKILL.md](SKILL.md) | 适配器开发 AI skill 提示 |
| [docs/project.md](docs/project.md) | 工程结构、构建矩阵、测试、发版 |
| [docs/external-api.md](docs/external-api.md) | 外部调用、页面入口、回调字段、日志标签 |
| [docs/panabit-api.md](docs/panabit-api.md) · [docs/h3c-imc-portal.md](docs/h3c-imc-portal.md) | 两种 Portal 协议 |
| [docs/cvi-jsapi-http.md](docs/cvi-jsapi-http.md) | CVI 固件 JSAPI 实测 |
| [docs/firmware-runtime-regressions.md](docs/firmware-runtime-regressions.md) | 运行时回归记录与验证边界 |
| [docs/feedback-api.md](docs/feedback-api.md) | 反馈接口历史契约（当前停用） |
| [CHANGELOG.md](CHANGELOG.md) | 逐版本变更 |
| [profiles/youdao-melonpro-wifi.md](profiles/youdao-melonpro-wifi.md) | X6 Pro 设备画像 |

## 致谢

感谢 [POSC](https://posc.net/) 提供的平台与开发支持，以及社区中提交机型信息、日志、测试反馈与 PR 的使用者 —— 兼容性判定、动态降级、自适应与两个门户适配器，都是被真实机型和真实网络逼出来的。

## 开源许可

**分层许可**（完整条款见 [LICENSE](LICENSE)）：

| 范围 | 许可 |
| --- | --- |
| `ui/src/services/portal-adapters/`（认证适配器模块） | **MIT** |
| `ui/src/services/platform/`（平台实现层） | **MIT** |
| 其余全部代码（默认） | **GNU GPLv3** |

第三方依赖与资源各有其自带许可，使用时请一并遵守；提交 PR 即表示同意所贡献内容以上述对应许可发布。

## 使用的项目与资料

- [lbdl0030/dictpen-rootfs](https://github.com/lbdl0030/dictpen-rootfs) —— 设备固件镜像与机型信息参考。
- 设备侧运行时（QuickJS + 厂商 JSAPI / 自研原生库）由设备固件提供，不属于本仓库依赖。
