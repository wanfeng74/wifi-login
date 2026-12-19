# 设备画像：X6 Pro（RK3562，melon_pro）

profile_id: youdao-rk3562-melonpro-wifi
model: 有道词典笔 X6 Pro（主机名 Melon_pro-3562；SKU OVERHEAD_X62_SKU_CHN_PLUS）
firmware: PenOS 4.3.5 / Buildroot 2021.11 / Linux 5.10.160 aarch64
pcba: RK3562_Melon_V0；板型 Rockchip RK3562 MELON LP4 V10 Board；主题 theme-melon
运行时: 框架 1.4.0 / api 1 / QuickJS 20200705
原生库: 包内 libs/arm64/libjsapi_panet.so（安装后槽位 libs/libjsapi_panet_<hash>.so）
屏幕: 逻辑 960×266，物理 800×480，横屏
数据目录: `$dataDir`（实测 /userdisk/miniapp/data/mini_app/pkg/8001865309000001/data）

## 安装与验证

```sh
# 通过 SSH（<设备IP>:2222，账号 root，密码见本机配置）或 adb 操作
adb push X-series.amr /tmp/wifi-login.amr
adb shell "miniapp_cli install /tmp/wifi-login.amr"
adb shell "miniapp_cli start 8001865309000001"
# 页面参数使用裸页面名：miniapp_cli start 8001865309000001 diag
```

- 更新原生库必须先 `miniapp_cli uninstall 8001865309000001` 再安装，卸载前备份 `$dataDir`；
- 日志：`$dataDir/wifi.log`；系统框架日志：`/data/applog/YD_PEN_APP.log`；
- appid：`8001865309000001`；原生库文件名 `libjsapi_panet.so`，模块名 `panet`。

## 实测要点

- 自研 `panet` 提供 HTTP（POST body / 自定义头）、文件读写/追加/删除/目录、`wifiSsid`、`systemInfo`、`apiVersion()`；
- 原生库缺失或请求失败时自动回退固件 `$falcon.jsapi.http`；瞬时失败冷却 5 秒后可重试原生并恢复；
- 检测页通过实际 `getPanet()` 报告原生库状态（`原生 panet=可用 ...`）；`原生 panet=无` 只应出现在纯固件平台；
- 亮度/息屏：屏幕休眠时 `capture` 可能得到约 1.6 KB 黑色图，先点亮屏幕再启动/截图；`miniapp_cli start <appid> --diag` 是错误的页面参数写法（会尝试加载 `--diag.js.bin`）；
- 真实系统信息由 `panet.systemInfo()` 读取设备文件；固件版本字段可能为空，显示 `-` 不代表启动失败；
- 该机 H3C iMC / Panabit 真机流程已多轮验证（具体网络取决于当前环境）。

## 证据来源

- 设备 `cat /proc/device-tree/compatible` → `rockchip,rk3562-melon-v10`（aarch64）；
- `/userdisk/denial/hardware.conf` → `DENIAL_PANEL_ORIENTATION=90`；
- 应用日志 `$dataDir/wifi.log` 中 SKU / 主机名 / PCBA / 内核 / 架构 / 板型 / SoC；
- `miniapp_cli --help` 与安装槽位 `slot_info.sh`（`_a` / `_b`）。
