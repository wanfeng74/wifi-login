# 工程结构与构建

> 返回 [README](../README.md) · 文档索引 [docs/README.md](README.md)

## 工程结构

```text
.github/
  workflows/build.yml          # 离线测试 → 五平台矩阵构建 → 标签/手动发布
  devices/cfg.json             # 平台 → 工具链、ABI 上限、原生库目录、构建 runner
  devices/series.json          # 系列 → 平台 / 发布资产名
  ISSUE_TEMPLATE/              # Bug 与适配器需求模板
ADAPTER.md                     # 适配器接口契约与开发全流程
SKILL.md                       # 配套 AI skill：分析认证页 → 产出适配器
CHANGELOG.md                   # 逐版本变更（发版说明按版本抽取）
README.md                      # 功能、安装、使用、规范对照
docs/                          # 详细文档（索引见 docs/README.md）
native/
  panet/panet.cpp              # 自研 panet 原生模块：HTTP、文件、系统信息、wifiSsid、apiVersion
  panet/CMakeLists.txt         # 交叉编译配置
  panet/panet.map              # 仅导出 custom_init_jsapis 的版本脚本
  sdk/include/                 # 板端 JSAPI SDK 头文件
profiles/youdao-melonpro-wifi.md  # X6 Pro 设备画像与实测结论
screenshots/                   # README 截图与二维码
scripts/
  build-panet-universal.sh     # 源码 → libjsapi_panet.so（ABI/导出符号/GLIBC 上限检查）
  expand-series.py             # 平台中间产物 → 系列发布资产
  set-version.mjs              # 版本号单一入口（同步 package.json 与 version.js）
test/                          # 离线测试（每套件独立进程）
ui/
  app.json → src/app.json      # 小程序页面注册（configure.mjs 按反馈开关更新）
  build.config.json            # 构建开关（默认 feedback=false）
  libs/                        # 原生库暂存目录（不提交 .so）
  node_modules/                # 依赖（不提交）
  package.json                 # version / appid 唯一来源
  pnpm-lock.yaml
  scripts/configure.mjs        # 生成 app.json 特性开关、同步 version.js
  src/app.js                   # App 入口：视口、基类、兼容性/系统信息探测
  src/app.json                 # 页面注册 + props（桌面入口/清理声明）
  src/base-page.js             # 页面基类：token/timer 释放、迁移/版本更新提示
  src/pages/
    index/                     # 主页：状态、登录表单、适配类型、设备管理入口
    management/                # 在线设备列表 / 单台 / 全部下线
    diag/                      # 功能检测：系统、API、自检、兼容性
    cleanUpPage/cleanUp.vue    # 数据清理（页名 cleanUp，与系统入口一致）
    migrated/                  # 迁移完成 / 版本更新提示
    about/                     # 版本、简介、二维码
    feedback/                  # 反馈页源码（默认不编译）
  src/services/
    net.js / net-core.js       # 网络适配层 + 超时/响应归一化（共享内核）
    store.js / store-core.js   # 账号存储、槽位、迁移、双写水位
    detect.js / server-probe.js # 连通性检测 / 认证服务器可用性
    probe.js / compat.js       # 能力探测报告 / 兼容性判定
    diagnostics.js             # 自检依赖与报告落盘
    device-identity.js         # 运行期机型识别（product → board → 原始值）
    aes.js / ime.js            # AES-128-ECB / 系统输入法封装
    logger.js / version.js     # 日志 / 版本（由 configure.mjs 生成）
    viewport.js                # 尺寸与视口工具
    features.js                # 功能开关（由 configure.mjs 生成）
    feedback.js / qq-qr.js     # 反馈客户端（默认不编译入口）/ 二维码
    platform/                  # 平台实现层（MIT）
      panet-native.js          # 自研 panet 运行时动态加载 + 失败缓存/重试
      fw-http.js               # 固件 http 公共归一化（RK 回退与 CVI 共用）
      fw-store.js              # 固件 KV 命名空间封装
      net-cvi.js / store-cvi.js / logger-cvi.js  # CI 对纯固件平台的覆盖实现
    portal-adapters/           # 认证适配器（MIT）
      adapter-api.js  registry.js  panabit.js  h3c-imc.js
  src/pages/…                  # 各页面 .vue
```

**分层原则**：页面只消费稳定服务接口；认证协议差异在 `portal-adapters/`；平台差异在 `platform/`；
`net-core` / `store-core` 承载超时、归一化、槽位、迁移与双写逻辑。

## 平台与产物

| 产物 | 平台 key | 架构 / 工具链 | 网络实现 | 备注 |
| --- | --- | --- | --- | --- |
| `X-series.amr` | `rk` | aarch64 glibc | 自研 `panet`，回退固件 http | X 系列；真机 X6 Pro 已测 |
| `S-series.amr` | `s6p` | armv7 glibc (buildroot) | 自研 `panet` | S 系列；CI 构建，待真机复测 |
| `X5-series.amr` | `x5` | armv7 glibc (Linaro) | 自研 `panet` | X5 系列；CI 构建，待真机复测 |
| `A-series.amr` | `a6p` | armv7 uClibc | 自研 `panet` | A 系列；CI 构建，待真机复测 |
| `firmware-jsapi` | `cvi` | 无 `.so` | 固件 `$falcon.jsapi.http` / storage | 纯固件档位，不随 Release 发布 |

发布资产按系列合并（`.github/devices/series.json` + `scripts/expand-series.py`）；`cvi` 是能力兜底档位，
不属于任何具体系列，因此不发布系列包，但每次 CI 仍会构建并上传中间产物，便于排障与后续并入。

平台实现差异都在 `ui/src/services/platform/`：

- **RK / 原生平台**：`services/net.js` 动态加载 `panet`；加载/请求失败且固件回退成功后暂时进入
  `_fwOnly`，5 秒冷却后允许幂等请求重试原生，原生有效响应即恢复；POST 失败不重放。
- **CVI / 纯固件平台**：CI 用 `platform/net-cvi.js`、`store-cvi.js`、`logger-cvi.js` 覆盖同名服务文件，
  并删除 `ui/libs` 下的 `.so`；请求、响应归一化与 UTF-8 处理复用 `platform/fw-http.js`。

## 构建（CI）

`.github/workflows/build.yml`：

1. **Offline tests**：Node 18 运行 `test/*.test.mjs`（当前 6 套件、125 项）；
2. **setup**：读 `cfg.json` 生成本次矩阵（手动触发可只选一个平台）；
3. **build**：每个平台独立 job
   - 下载对应工具链（URL 在 `cfg.json`，不提交到仓库）；
   - 用 `scripts/build-panet-universal.sh` 从源码编译 `ui/libs/<lib_dir>/libjsapi_panet.so`；
   - 校验 ELF 架构、导出符号、GLIBC / GLIBCXX 上限；
   - CVI 平台覆盖服务文件并删除 `.so`；
   - `pnpm -C ui package` 打包并上传 `<平台>-amr-files-<run_number>`（保留 7 天）；
4. **release**（仅 tag 且非 PR，或手动 `workflow_dispatch` 时 `release=true`）：
   - 下载全部平台产物，`expand-series.py` 按系列生成发布资产；
   - 从 `CHANGELOG.md` 按版本抽取说明，创建/更新 GitHub Release；
   - 3 段正式版标记 latest；4 段或带后缀标记 prerelease。

构建参数与目录约定：

| 字段（`cfg.json`） | 含义 |
| --- | --- |
| `name` / `artifact` | job 名称 / 平台中间产物后缀 |
| `native` | 是否编译自研 `.so` |
| `lib_dir` | 原生库在包内的目录：`arm64` 或 `arm` |
| `toolchain_url` / `toolchain_dir` / `toolchain_gxx` | 交叉工具链来源与编译器路径 |
| `abi_glibc` / `abi_glibcxx` | 允许引用的最高符号版本 |
| `asset` / `tier` / `devices` | 发布资产名 / 展示档位 / 覆盖机型 |
| `runner` | 个别需要较新宿主 glibc 的工具链用更新的 runner |

**原生库包内目录**：RK 输出到 `ui/libs/arm64/`，ARMv7 三个平台输出到 `ui/libs/arm/`；
通用架构目录用于覆盖同一系列内多个机型。安装后框架按 ABI 解压到应用槽位 `libs/`。

## 测试

需要 Node 18；每个 `.test.mjs` 在独立进程中运行：

```sh
export PATH=/opt/node18/bin:$PATH
for f in test/*.test.mjs; do node "$f" || exit 1; done
```

| 套件 | 覆盖 |
| --- | --- |
| `backend-fallback.test.mjs`（27） | 固件返回形态归一化、动态加载失败、回退不重放、`_fwOnly` 冷却恢复、检测报告 panet |
| `firmware-runtime.test.mjs`（15） | CVI systemInfo/版本、UTF-8 与代理项、KV 接收者、`fw-http` 公共逻辑 |
| `h3c-imc.test.mjs`（41） | H3C 识别评分、登录参数/编码、Cookie 会话、错误码、心跳/下线、验证码 |
| `multi-device.test.mjs`（11） | 平台矩阵、机型识别、构建配置 |
| `storage-consistency.test.mjs`（27） | 双写权威、失败路径、删除语义、版本水位、迁移 |
| `store-cvi.test.mjs`（4） | CVI 存储水位、超时与失败处理 |

> 离线测试使用 mock，不等于真机已验证；新增原生能力变更后需要在对应平台真机复核。

## 版本与发版

- 版本唯一来源：`ui/package.json` 的 `version`（`appid` 也在其中）。
- `scripts/set-version.mjs [x.y.z|x.y.z.w]` 更新 `ui/package.json` 与 `ui/src/services/version.js`；无参数时只同步。
- 正式版为 3 段 `x.y.z`；测试版在上一正式版基础上加第四段（如 `1.1.6 → 1.1.6.1`）或带后缀，CI 自动判定 prerelease。
- 发布流程：
  1. 更新功能/修复与 `CHANGELOG.md` 对应版本段；
  2. 运行离线测试；
  3. 推 tag（或在 `workflow_dispatch` 使用 `release=true`，并确保 `package.json` 版本正确）；
  4. 确认 Release 资产与 prerelease / latest 状态。

## 反馈构建开关

`ui/build.config.json` 默认 `feedback: false`。`configure.mjs` 会：

- 从 `app.json` 删除 `feedback` 页面注册；
- 生成 `features.js` 的 `FEEDBACK_ENABLED=false`，主页不显示反馈入口；
- `WIFI_LOGIN_FEEDBACK=1`（或配置为 true）时恢复页面注册与入口。

反馈页与服务接口属于历史功能，当前不参与发布；接口契约见 [feedback-api.md](feedback-api.md)。

## 本地构建注意

- 使用 **Node 16/18**：`aiot-vue-cli` 的旧 webpack 插件在 Node ≥22 会报 `No such module: http_parser`。
- 本地默认不包含原生 `.so`；需要原生能力时使用 CI 产物，或自行准备交叉工具链执行 `scripts/build-panet-universal.sh`。
- 生产构建必须使用 `aiot-cli -c -q -p`（`-q` 编译字节码）；`build:dev` 只用于调试。
- 图片资源放 `ui/assets/`（或页面内联 data URI）；界面文字不使用 emoji / 生僻箭头。
- 页面必须在 `ui/src/app.json` 注册，否则不会被打包。

```sh
pnpm install -C ./ui
pnpm -C ui build      # 调试包
pnpm -C ui package    # 生产包（QuickJS 字节码）
```
