# 更新日志

本文件记录各版本变更。发版说明由 CI 从本文件按版本号自动抽取，见 [Releases](../../releases)。

---

## [1.4.0] - 2026-11-27

### 修复

- **H3C iMC 真机协议对齐（按浏览器 HAR 实测）**：真正的登录页是
  `/portal/templatePage/<id>/login_custom.jsp?userip=…&userurl=…`，不是 `/portal/`
  （后者对本环境返回 200 空 body）。适配器现在：
  1. 从 `/portal/` 响应体 / 302 Location 中提取 templatePage 路径并取回真实登录页；
  2. 解析页面隐藏域（`customPageId`、`portalProxyIP/Port`、`pageType`、`pwdMode`、
     `appRootUrl`、`valcode_showonlypwderr` 等）作为登录表单配置；
  3. 登录前先 `POST /portal/pws?t=gvi&regCodeType=0` 取验证码，响应里 `vCode` 即答案、
     `coded` 作校验串，登录时提交 `valCode`/`valCodeD`；
  4. `pws` 请求补齐 `X-Requested-With: XMLHttpRequest`、`Accept: text/plain, */*; q=0.01`、
     `Accept-Language`、`Referer`（真实登录页）等 AJAX 头。
- **RK 网络层增加 `$falcon.jsapi.http` 回退**：panet 返回空 body（chunked/keep-alive/无 CL）
  或调用失败时，自动用固件 curl 通道重试一次，并在日志标注
  `panet 空响应/失败, 已回退 falcon.jsapi.http (curl)`。

## [1.3.9] - 2026-11-15

### 修复

- **原生层 chunked 解码兼容裸 `\n` 分帧**：旧实现只找 `\r\n`，遇到只用 `\n` 分帧的
  嵌入式 HTTP 服务会解码出空 body。真机日志正好是这种表现：
  `取门户页 status=200 len=0`（raw/enc 两种参数都空）、
  `登录返回 status=200 无法解码 text=`；而检测探测的静态 302 页能拿到 body。
  现在 dechunk 同时兼容 `\r\n` 与 `\n` 块尾。**需配合新编译的 `libjsapi_panet.so`**
  （本版 RK 包已内置 CI 构建的新 `.so`）。
- 原样参数模式下，非 ASCII 值（如中文账号）仍然百分号编码，避免 URL 带中文被服务器 400。

## [1.3.8] - 2026-11-15

### 修复

- **门户页 / 登录参数改为「原样优先、编码回退」**：NAS 跳转页里的
  `userurl=http://…` 是原样的，浏览器也照原样请求；部分 iMC 收到 URL 编码后的
  `userurl`（`%3A%2F%2F`）会返回 **200 空页/空响应**（真机实测：`取门户页 len=0`、
  `登录返回 status=200 无法解码 text=`）。现在先按原样拼查询/表单参数，空响应再回退编码版。
- 登录响应 `200` 但 body 为空时，自动用原样参数重试一次。
- 日志增加 `变体=raw/enc` 记录，便于判断目标服务器接受哪种参数形态。

## [1.3.7] - 2026-11-15

### 修复

- **中文账号导致登录 POST 被服务器 400 拒绝**：真机日志显示
  `登录 POST … user=孙颖 … → 登录返回 status=400 无法解码 text=`（HTTP 层非法请求，body 为空）。
  原因是把中文账号原样写进了 `Cookie: hello1=孙颖; …`，HTTP 头只允许可见 ASCII。
  现在 Cookie 里的账号做百分号编码（与浏览器行为一致），并对所有请求头值统一转 ASCII。
- 门户页/登录请求补浏览器 `User-Agent` 与 `Accept` 头（少数 iMC 部署缺 UA 会返回空页）。

## [1.3.6] - 2026-11-15

### 修复

- **H3C 登录 POST 补标准表单请求头**：`Content-Type: application/x-www-form-urlencoded` 与
  `Accept`。iMC 缺少该头时会把 POST 当非法请求、返回 HTML 错误页，界面表现为
  「认证响应解析失败 (服务器返回格式与预期不符)」。
- **登录响应解析增强**：支持原始 JSON、前后缀夹 JSON（JSONP/调试文本）、百分号编码 JSON、
  URL-safe base64；仍无法解析时从 `errorPage.jsp` 的 `errorinfo` 参数或
  `<span id="id_errorinfo">` 提取具体原因并直接显示给用户。
- 登录返回无法解码时，日志打印响应前 200 字符，便于真机排障。

## [1.3.5] - 2026-11-15

### 变更

- **还原输入层为原来的系统输入法逻辑**（`global.startTextEdit` 状态机），移除 1.3.1 引入的
  `<input>` 组件兜底层（CVI 上实测不可用，且增加页面复杂度）；`ime.js` 去掉
  `isSystemImeAvailable()`，`index.vue` 删除输入层 UI 与相关样式。
- 保留 1.3.0～1.3.4 的其它修复：CVI `$falcon.jsapi.http` 网络层、门户页为空兜底、
  认证服务器行可点击修改、KV 原生调用超时兜底等。

## [1.3.4] - 2026-11-15

### 修复

- **H3C iMC 真实校园网取门户页为空**：真机日志显示校园网检测正常
  （`status=portal`，`serverBase=http://10.65.169.253:8080`），但 `取门户页
  status=200 len=0`，导致适配器误判"认证页内容异常"并卡在「需要认证（未识别服务器）」。
  原因是 iMC 可能用 **chunked / 无 Content-Length** 返回页面，而笔上旧版
  `libjsapi_panet.so` 只按 `Content-Length` 读 body，读到空体。
  现加两级兜底：
  1. `/portal/` 为空时依次试 `index_default.jsp` / `login.jsp` / `default.jsp` / `portal.jsp`
     （带相同查询参数，通常带固定长度）；
  2. 仍为空也**放行登录表单**（登录参数走 query 双写、页面配置用默认值），
     日志标注「门户页为空」，不再把用户卡死。
- 说明：新版 `native/panet/panet.cpp` 已支持 chunked 解码，CI 合并构建出的新 `.so`
  会从根上解决（本地无 aarch64 工具链，本地包仍带旧 `.so`）。

## [1.3.3] - 2026-11-15

### 新增

- **「认证服务器」行可直接点击修改**：自动识别到的服务器不对（例如连到了电脑上的 mock
  测试服务器 `192.168.3.18`）或想换服务器时，点该行即可编辑地址，改完点右侧「确 定」
  生效。原来只有「未识别服务器」状态才显示独立「服务器」输入行，自动识别成功时无处可改。

## [1.3.2] - 2026-11-15

### 修复

- **手动填服务器后点「确定」没反应**：`applyManualServer` 在未选认证类型时只弹类型选择、
  **没有保存刚输入的地址**；用户选完类型后又因 `serverBase` 为空被要求重新输入。
  现在先规范化并保存地址（`http://` 前缀自动补全、`https` 明确拒绝），再让用户选类型；
  选完类型直接用该地址连接。`startPortalConf`/`pickAdapter` 的异步异常也会写日志，
  不再静默失败。
- **CVI 上输入层不出现**：`isSystemImeAvailable()` 判定与实际结果不一致时（系统 IME
  "看起来可用"但 `startTextEdit` 静默失败），`openIme` 既没弹键盘也没走兜底层。
  现改为：尝试系统 IME，**2.5 秒内无结果即强制切到 `<input>` 输入层**；打开输入层时
  消息栏提示「请在输入框中输入，完成后点确定」并写日志（`[输入]` 行），便于真机排障。

## [1.3.1] - 2026-11-15

### 修复

- **CVI 机型无法输入**：CVI 固件没有 `global` 模块，`ime.js` 的
  `Global.startTextEdit` 系统输入法不可用，点「服务器 / 账号 / 密码」没有任何反应。
  现新增 `<input>` 组件输入兜底层（框架自带软键盘，不依赖 `global` 模块），
  系统 IME 不可用时自动切换；`ime.js` 新增 `isSystemImeAvailable()` 供上层判断。
- 手动服务器地址在 CVI 上仍填 `IP[:端口]`（如 `10.65.169.253:8080`），确认后走
  H3C iMC 适配器请求 `/portal/` 登录页。

## [1.3.0] - 2026-11-13

### 新增

- **CVI 机型真机适配**（固件 1.6.3 / api=1）：重写
  `ui/src/services/platform/net-cvi.js`，改用固件原生 `$falcon.jsapi.http.request`
  （唯一可用形态 `{url, method, timeout, headers:['K: v']}`），并把返回翻译成统一形态：
  - 成功 `{ result: '<响应体字符串>' }` → `{ statusCode: 200, body }`；
  - 204 空响应 `{ error:3, result:{ errorMessage:'…resCode:204' } }` → `{ statusCode:204, body:空 }`；
  - 其它 `error` → 请求失败；
  这样 `detect.js` 的门户判定与 H3C 适配器**无需为 CVI 开特例**。
- 新增 [docs/cvi-jsapi-http.md](docs/cvi-jsapi-http.md)：CVI 固件 JSAPI 实测记录
  （模块清单、`require is not defined`、`http.request` 各形态结果、返回结构、限制与复现方法）。

### 变更

- `detect.js` 门户页解析新增 `portalProxyIP`/`portalProxyPort` 兜底：CVI 固件不返回
  HTTP 响应头（拿不到 Location），H3C iMC 门户页把认证服务器写在脚本变量里，
  从页面文本解析出 `serverBase` 供适配器继续走标准流程。
- `store-core.js` 原生 KV 调用加 1.5s 超时与多形态尝试（`getItem`/`getStorage` 等），
  避免固件 Promise 挂起拖住启动/检测；取不到时按内存缓存降级。
- README 平台表 CVI 状态改为「已实测」，并更新能力对照与实测结论。
- 版本号升至 1.3.0（`ui/package.json` 与 `ui/src/services/version.js` 同步）。

### 待真机复核

- CVI 上 `http.request` 的 **POST body** 字段固件文档未定义，本版同时传 `body`/`data`，
  并保留 H3C 登录的 query 双写兜底；真实校园网（H3C iMC）需复核一次 POST 是否被接受。
- 真实门户页的 `portalProxyIP` 解析建议在目标校园网复测（本地已用 mock 页覆盖）。

## [1.2.0] - 2026-11-13

### 新增

- **H3C iMC Portal 认证适配器** (`ui/src/services/portal-adapters/h3c-imc.js`)：
  适配以 `/portal/?userip=…&userurl=…` 形态跳转的 H3C iMC 门户（如校园网网页认证）。
  - 自动识别：按跳转参数 `userip`/`userurl`、`/portal/` 路径、门户附加参数与 H3C/iMC 字样加权评分；
    参数按 **key** 判定，不会把 Panabit 的 `wlanuserip=` 误判为 H3C。
  - 登录：`POST {serverBase}/portal/pws?t=li`，密码 `base64` 后再 URL 编码；
    参数同时放 query 与 body（兼容未更新的旧版 `libjsapi_panet.so`）；
    响应按 `base64 → percent-decode → JSON` 解码，`errorNumber=1` 成功，已在线（`7`+设备拒绝）归一化为已认证。
  - 心跳与下线参数同样 query+body 双写，旧版 `.so` 也能送达 `serialNo`/`userDevPort`（2026-11-13 真机模拟验证）。
  - 心跳保活：登录成功后按 `heartBeatCyc` 节流发送 `page/doHeartBeat.jsp`（框架 30s 周期驱动）；
    新增适配器能力位 `keepAlive`，已认证后仍持续心跳，避免服务器侧会话过期被踢
    （仅在应用主页前台期间发送；切后台暂停，回前台自动恢复；连续失败 3 次才停止）。
  - 下线：`pws?t=lo`；iMC 门户页无在线设备列表接口，故不实现设备管理（入口自动隐藏）。
  - 失败文案：630xx 业务码本地映射为中文（密码错/黑名单/MAC 绑定失败/时段限制等），不依赖 GBK 响应原文。
  - 协议取证与真机排障实验见 [docs/h3c-imc-portal.md](docs/h3c-imc-portal.md)。
- **传输层支持 POST 表单 body 与自定义请求头**（`native/panet/panet.cpp` + `ui/src/services/net.js`）：
  `request(url, method, timeout, body, headerText)`；带 CRLF 头注入过滤、body ≤64KB、
  Host/Content-Length/Connection 由原生层统一管理。旧调用方式完全兼容。
- **探测识别扩展**：`detect.js` 的门户特征识别与跳转 URL 提取补充 `userurl=/userip=/basip=`、
  `pws?t=li`、`portal/pws`（带 `[?&]` 位置约束，降低误判）。

### 变更

- 适配器接口新增**可选**能力位 `keepAlive`（`registry.js` 注释与 ADAPTER.md 同步）：
  为 `true` 时框架在「已认证」状态继续调用 `queryStat` 保活；H3C iMC 为 `true`，Panabit 不设置（行为不变）。
- 主页本机 IP 显示兼容 iMC 的 `userip`/`clientip` 参数（原仅 `wlanuserip`）。
- 响应头归一化保留原始头行，多个 `Set-Cookie` 不再互相覆盖（适配器自管 Cookie 会话）。
- 版本号升至 1.2.0（`ui/package.json` 与 `ui/src/services/version.js` 同步）。

### 重要：安装方式

- 本版 RK 包依赖**新版** `libjsapi_panet.so` 才能发送 POST 表单与 Referer/Cookie 头。
  覆盖安装同一 appid **不会**重新解包 `libs/*.so`，请先执行
  `miniapp_cli uninstall 8001865309000001` 再安装（会清空应用数据，含记住的账号）。
- 若暂时只有旧 `.so`：适配器会把登录参数同时放在 query 串里，仍可能完成认证（待真网验证）；
  失败时日志 `[H3C]` 行能看到请求/返回码，便于判断是否因缺 body/头导致。

### 待真机/真网验证

- 目标校园网（SSID `<校园网SSID>`，门户 `http://10.65.x.x:8080/portal/`）的 iMC 版本参数、
  `portalProxyIP`/`portalProxyPort` 页面提取结果、Referer/Cookie 必需性、心跳判据等；
  逐项观测方法与 curl 判定脚本见 docs/h3c-imc-portal.md 第 7 节。
- CVI 平台的 `$jsapi/http` 是否接受 `{headers,data}` 尚未真机验证（RK 版为基准）。

### 文档

- 新增 [docs/h3c-imc-portal.md](docs/h3c-imc-portal.md)：协议取证（来源/证据等级/返回码表/心跳/下线/
  不确定清单/真机 curl 实验）。
- README 与 ADAPTER.md 补充 H3C iMC 适配器、`keepAlive` 契约与 POST/头能力说明。

## [1.1.3] - 2026-11-01

### 修复

- **不再误报「无需登入」**: 部分网关会对连网检测端点免认证放行(探测源能通、通用网络不通), 旧版本
  据此显示「无需登入」并隐藏登录表单, 用户实际仍上不了网。现在 204 只算证据, 必须再用非探测源
  站点复核通过才报「无需登入」; 复核被拦截判需要认证, 复核不通则如实提示「无网络连接」并给出原因。
- **门户证据优先**: 任一探测源被拦截即判需要认证, 不再按「谁先返回」决定结果(判定不再被响应时序左右)。
- **异常响应不再当作已连通**: 无有效状态码、非 204 的空包体等一律不计入「已连通」。
- **不再卡在「正在检测…」**: 复核请求增加硬超时兜底, 请求挂起也会给出结论。
- **认证服务器按网络隔离**: 换到其它网络时不再沿用上一个网络记住的门户服务器, 避免在无关网络上
  出现「已通过认证 / 设备管理 / 下线」等内容。
- **设备管理入口更严谨**: 即使服务器挂在同一网络名下, 也必须确认它在当前网络真的可用, 否则不显示
  设备管理/下线, 也不会自动跳入管理页。
- **网络名称读不到时不再串网**: 读取不到当前网络名称时, 账号与认证服务器不会再写进其它网络的槽位;
  原生模块增加多种方式读取当前网络名称, 降低读不到的概率。
- **外部调用登录也会正确归档凭据**: 被其它小程序直接拉起登录时, 会先取当前网络名称再保存账号。

### 变更

- 主页「连通性测试」行、运行日志与 status.json 增加复核依据 (confirm / freeCount), 排查时能直接
  看出「无需登入」是经哪个站点复核得到的。
- 版本号升至 1.1.3 (ui/package.json 与 ui/src/services/version.js 同步)。

### 文档

- README 重构: 徽章、真机截图、连通性判定说明(为什么会显示「无需登入」)、常见问题、开发与测试。
- docs/external-api.md 与 README 的示例地址改用通用占位, 避免读者误当成真实部署地址。
- 本文件改为按 Keep a Changelog 维护, 未发布内容统一归档到「未发布」段落。

## [1.1.2] - 2026-09-19

### 新增

- **CVI (CVITEK / RISC-V C906) 机型适配**: 服务层新增平台实现层
  (`ui/src/services/platform/`), CVI 平台使用固件原生 `$jsapi/http` (网络请求) 与
  `$jsapi/system_kv` (账号存储) 模块替代自研 panet 原生库, 页面/UI/适配器代码完全复用;
  依据官方引擎库 [yocop/iot_miniapp_sdk](https://gitee.com/yocop/iot_miniapp_sdk) 分析实现,
  **尚无 CVI 真机验证**
- **Release 产物按平台区分**: `...-rk.amr` (RK3562 / X6PRO) 与 `...-cvi.amr`
  (CVITEK / RISC-V 机型), CI 一次构建同时产出两个平台

### 变更

- 检测状态写盘与日志页改为经平台服务层调用 (页面不再直接依赖 panet), 多平台复用的必要重构;
  RK 版功能与行为不变

### 已知限制 (CVI 版)

- 无文件 JS 模块: 运行日志为内存缓冲 (应用内可看, 重启清空), 不写 status.json
- 无"当前连接 SSID"查询接口: 记忆密码回退"最近使用"槽位 (按 WiFi 隔离的粒度降低)
- 详见 README「设备兼容性与平台」

---

## [1.1.1] - 2026-09-19

### 修复

- **检测命中门户后不出现登录表单 (issue #1)**: 检测回调内误用 `this` 调用
  `afterPortal` (回调内 `this` 不是 Vue 实例), 抛出的异常被静默吞掉, 导致界面
  卡在"正在检测…"且日志无 `[适配器]`/`[配置]` 行; 现改用实例引用, 并给
  `afterPortal` 增加异常兜底 (出错时提示手动选择认证类型或输入服务器地址)
- **检测在网络请求挂起时永久卡住**: `net.js` 请求层增加 JS 超时兜底 (原生
  request 挂起也能返回失败, 检测/登录/列表/心跳全部受益); `detect.js` 增加
  全局兜底判决与 abort 轮询 (取消后立即结束); 单源超时 5s → 3.5s
- **网络直连时进设备管理页误报"该认证类型不支持设备管理"**: 回填 adapterId
  (该 WiFi 记住的适配器 / 第一个注册的)
- **点击主页状态区会触发重新检测**: 状态区 (屏幕中部大片区域) 此前绑定了点击重检,
  容易误触; 现仅顶栏「重新检测」按钮触发检测 (切后台回来与从设备管理页返回的
  自动重检保持不变)

### 验证

- 本地模拟 (注入桩): 检测挂起/部分挂起/abort/超时兜底 7 场景 + 原有 5 套测试全过
- 真机模拟认证网络 (DNS + 302 劫持 + mock Panabit 服务端) 跑通全链路:
  检测 → 劫持解析 → 自动识别适配器 → 登录表单 → 登录成功 → 复查放行 → 自动进设备管理页

---

## [1.1.0] - 2026-09-13

### 新增

- **认证框架化**: 本体只提供通用框架 (连通性检测、认证页类型自动识别、适配器注册表、UI、
  账号存储、日志), 认证协议由**可插拔适配器模块**实现 (`ui/src/services/portal-adapters/`),
  内置 Panabit 适配器作为默认适配器与演示模板
- **认证页类型自动识别**: 检测到被强制门户拦截后, 各适配器按页面特征 (跳转 URL 参数 /
  页面标题 / 内容 / 响应头) 评分取最高; 识别不出回退该 WiFi 上次成功登录所用的适配器,
  再不行界面「认证类型」选择行由用户手动选择 (选完可手动输入服务器地址);
  登录成功按 WiFi 记住所用适配器, 下次同 WiFi 优先复用
- **适配器能力化**: 设备管理入口按适配器能力显示 (提供 `listDevices` 才显示);
  外部调用支持 `adapter=<id>` 强制指定适配器
- **适配器开发指南**: 仓库根目录 `ADAPTER.md` (接口契约 + 全流程) 与配套 `SKILL.md`
  (前端代码来源询问 / 设备加密能力探查 / 阻塞情形告知 / 问题主动报告)

### 优化

- **界面美化**: 四页统一设计语言 (状态色点、分隔线、消息色条、顶栏对齐、Wi 徽标、
  日志按 tag 着色、版本徽章), 配色改为纯黑主题
- **渲染/解码性能**: 日志页内容未变跳过整列表重渲染; 管理页设备列表对比更新并以
  在线 IP 作列表 key (下线单台不整列重渲); base64 解码预建查找表 (每字符 O(1))

---

## [1.0.0] - 2026-09-12

首个正式版。运行在有道词典笔（960×266 横条屏）上的
Panabit 网页认证登录工具，用于替代笔上打不开的认证网页。

### 软件功能

**连通性检测**

- 使用小米 / vivo / 华为三个国内探测源，**并发竞速**：同时发起，首个给出确定结论的
  直接采纳（正常网络下约 35ms 出结果，而非逐个串行等待）；单源失败不判决，全部失败才判无网络
- 被强制门户劫持时，解析出跳转页面（支持 302 Location、meta refresh、location.href、
  带 `wlanuserip` / `paip` 参数的链接），展示 Portal 服务器地址与跳转 URL
- 网络直连正常时提示"无需登入"，已认证则自动进入设备管理页

**登录与凭据**

- Panabit `webauth/user_login` 账号密码登录，密码经 AES-128-ECB/ZeroPadding 加密
  （密钥 `Panabit@1024_key`，与网页端 `pa_aes_encode` 一致）
- **记住密码按 WiFi 隔离**：每个 WiFi 各存各的账号，换网络不会串用上一个网络的密码
  （存储结构 `{ accounts: { "<ssid>": {...} } }`，WiFi 名称由原生 `panet.wifiSsid()` 读取）
- **密码不显明文**：已记住的密码只显示圆点掩码；新输入的密码明文显示 3 秒便于核对
- 账号 / 密码通过 `global.startTextEdit` 唤起系统级"有道输入法"输入

**设备管理**

- 在线设备列表（`ucenter/load_user_list`）：设备名 / 在线 IP / MAC / 在线时长，自动标记「本机」
- 单设备下线（`ucenter/user_offone`）：每台设备一个下线按钮 + 自绘确认弹层
- 全部下线（`ucenter/user_offall`）：下线后自动返回主页重新检测
- 列表 15 秒自动刷新

**会话与稳定性**

- 会话保活：认证页停留期间 30 秒心跳，避免 token 过期；会话过期类失败自动刷新重试一次
  （密码错误 / 锁定 / 需改密不重试）
- 前后台切换不冲突：每次重检会取消上一次在途探测，迟到结果不再覆盖新状态；
  输入法面板引起的 onHide/onShow 被识别并抑制，不会冲掉登录表单
- 服务器不可达时行为收敛：管理页拿不到数据会自动退回主页，并进入 3 分钟冷却，
  不会在主页与管理页之间反复跳转
- 运行日志写入 `/userdisk/xiro/wifi.log`（自动建目录、超过 512KB 轮转），
  应用内「日志页」可直接查看最近 120 行
- 支持手动指定认证服务器（探测失败或无响应时）

**外部调用接口**

- 其他小程序可通过 `navTo('falcon://8001865309000001/index', {...})` 调用：
  `action=login|log|check`、预填 `server` / `username` / `password`、`auto=1` 自动提交
- `action=check` 的检测结果经事件回传给调用方，callback 名可指定

### 安装

```sh
adb push 8001865309000001.1_0_0.amr /data/local/tmp/
adb shell miniapp_cli install /data/local/tmp/8001865309000001.1_0_0.amr
adb shell miniapp_cli start 8001865309000001
```

### 设备兼容性

- **仅在有道词典笔 X6PRO 上完成真机验证**，其他机型未做适配测试
- 其他机型如遇到问题，欢迎提交 Issues（附机型、固件版本与 `wifi.log`）或提交 PR
- PR 合并前提：不得影响 X6PRO 上已验证的现有功能；
  机型差异请用能力探测做分支处理，不要直接改掉通用逻辑

### 已知限制

- 认证服务器不可达时管理页不可用，此时主页会提示并停止自动进入（3 分钟冷却）
- 设备 IP 无法从固件查询（jsapi 无 `nm` 模块），Portal 参数以服务器下发的跳转参数为准
- 服务端 GB2312 中文无法转 UTF-8（固件无 `misc` 模块），错误信息用错误码本地映射代替

[1.0.0]: https://github.com/soarnext/wifi-login/releases/tag/v1.0.0
