# 固件平台回归验证（未发布）

本轮只提交 PR，不修改版本号、不打标签、不创建 Release。

## 已复现并修复

- CVI `systemInfo()` 调用不存在的 `jsapi()`，连无系统接口时也抛 `ReferenceError`。
- 固件 `global.getVersion` 存在但 `system` 对象也存在时，原代码把方法绑定到错误对象。
- CVI 将固件已解码的文本直接交给按字节处理的网络内核，中文和补充平面字符乱码。
- 固件 KV 将方法摘出后以 `this=null` 调用，需要接收者的 storage/system_kv/runtime 接口全部失败，并被误当成能力缺失。
- RK 的 UTF-8 编码器对落单 UTF-16 代理项输出不合法字节；统一替换为 U+FFFD。

## 针对性整理

RK 固件回退和 CVI 现在共同使用 `platform/fw-http.js` 的请求、响应归一化及 UTF-8 编码逻辑，避免两份实现逐渐分叉。移除 RK 的空 `client()` 死代码。不改原生插件、页面样式或门户协议。

## 可复现的离线验证

```sh
node test/firmware-runtime.test.mjs
node test/backend-fallback.test.mjs
node test/multi-device.test.mjs
```

新增测试把 CVI 平台文件复制到临时目录的 `services/net.js`，复现 CI 的覆盖构建布局，再测试真实入口；不直接 import 具有目标位置相对路径的源模板。

修复前新增测试初始 8 项中 7 项失败、仅 204 用例通过；修复后新增 11 项与既有 27 项全部通过。覆盖缺接口返回 null、方法接收者、中文及补充字符、落单代理项、HTTP 204、字节体/响应头/URL 保留、POST 仅派发一次、三种 KV 命名空间。

## 验证边界

这些测试使用固件接口 mock，能复现 JS 层错误，不代表所有真实固件均已验证。CI 构建验证五平台编译/打包，不等于校园网认证成功。没有真实 CVI/S/X5/A 系列设备时不得将其标记为真机通过；本 PR 不安装或覆盖用户现有版本。
