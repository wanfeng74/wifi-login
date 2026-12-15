<template>
  <div class="wrapper">
    <div class="headbar">
      <text class="title">关于</text>
      <div class="headbtns">
        <div class="hbtn" @click="goBack">
          <text class="hbtn-text">返回</text>
        </div>
      </div>
    </div>
    <scroller class="aboutscroll">
      <div class="titlerow">
        <text class="appname">WiFi 网络认证</text>
        <div class="verbadge"><text class="verbadge-text">v{{ version }}</text></div>
        <div class="about-testbadge" v-if="isPrerelease"><text class="about-testbadge-text">测试版</text></div>
      </div>
      <text class="about-row">appid: {{ appid }}</text>

      <text class="about-section">简介</text>
      <text class="about-row">· WiFi 认证上网框架 + 模块化认证适配器（自动识别认证页类型）</text>
      <text class="about-row">· 连通性测试 / 账号密码登录 / 在线设备管理</text>
      <text class="about-row">· 内置 Panabit 与 H3C iMC 适配器，更多认证系统见 ADAPTER.md</text>

      <text class="about-section">项目状态</text>
      <text class="about-row">· 由于学业压力，本项目自 1.1.6 起暂停开发，不再承诺持续维护或持续适配新固件</text>
      <text class="about-row">· 1.2.x 由社区 fork 维护：H3C iMC 登录移植、RK/CVI 固件 HTTP 修复（见 CHANGELOG）</text>
      <text class="about-row">· 现有源码按现状保留，欢迎 Fork 后自行编译并发起更新</text>
      <text class="about-row">· 仓库会酌情受理部分 PR，不保证全部接受或固定回复时间</text>
      <text class="about-row">· 若项目对你有帮助，欢迎 Star 仓库</text>
      <text class="about-row">· 反馈页已停止受理问题反馈</text>

      <text class="about-section">开源</text>
      <text class="about-row about-coderow" @click="openQr('gh')">https://github.com/xiroic-x/wifi-login</text>
      <text class="about-row">· 许可：框架 GPLv3 / 适配器与平台层 MIT（分层许可）</text>

      <text class="about-section">用户群</text>
      <div class="qqrow" @click="openQr('qq')">
        <div class="qqbadge"><text class="qqbadge-text">QQ</text></div>
        <div class="qqtexts">
          <text class="qqnum">QQ 群：1132515689</text>
          <text class="qqhint">点此查看二维码，用手机 QQ 扫码加入</text>
        </div>
        <div class="qraction"><text class="qraction-text">二维码</text></div>
      </div>

      <text class="about-section">作者</text>
      <text class="about-row">· Xiro · 来自 vibe coding 制作</text>

      <text class="about-section">设备兼容性</text>
      <text class="about-row">· 已实测机型见 README 的「支持机型与产物」</text>
      <text class="about-row">· 反馈页已停止受理问题反馈；如需继续维护，请 Fork 仓库并发起更新或 PR</text>
    </scroller>

    <div class="statusbar">
      <text class="statusinfo">github.com/xiroic-x/wifi-login  |  QQ 群 1132515689</text>
    </div>

    <!-- 二维码弹层：点击遮罩关闭 -->
    <div class="qrmask" v-if="qrKind" @click="qrKind = ''">
      <div class="qrcard" @click="noop" :style="qrCardStyle">
        <text class="qrtitle">{{ qrTitle }}</text>
        <image class="qrimg" v-if="qrImageSize >= 40" :src="qrSrc" :style="qrImageStyle"></image>
        <text class="qrnum">{{ qrSub }}</text>
        <text class="qrtip">{{ qrTip }}</text>
        <div class="qrdone" @click="qrKind = ''">
          <text class="qrdone-text">关闭</text>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { APP_VERSION, APP_ID } from '../../services/version.js'
import { QQ_QR_IMAGE, GH_QR_IMAGE } from '../../services/qq-qr.js'
import { viewportMixin, fitPanelWidth } from '../../services/viewport.js'

const REPO_URL = 'https://github.com/xiroic-x/wifi-login'
const QQ_GROUP = '1132515689'
const QQ_JOIN_URL = 'https://qm.qq.com/q/84cy1FHwX0'

export default {
  name: 'about',
  mixins: [viewportMixin],
  data() {
    return {
      version: APP_VERSION,
      appid: APP_ID,
      /* 测试版判定: 四段版本号(x.y.z.w) => prerelease, 与 CI 的发布判定一致 */
      isPrerelease: String(APP_VERSION).split('.').length > 3,
      /* 二维码弹层: '' 关闭, 'qq' 用户群, 'gh' 仓库 */
      qrKind: '',

      repoUrl: REPO_URL,
      qqGroup: QQ_GROUP,
    }
  },
  computed: {
    qrCardStyle() {
      return { width: fitPanelWidth(this.vpPx(236), this.vpWidth, this.vpPx(24)) + 'px' }
    },
    qrImageSize() {
      return Math.max(0, Math.min(
        this.vpPx(140),
        this.vpHeight - this.vpPx(110),
        this.vpWidth - this.vpPx(64)
      ))
    },
    qrImageStyle() {
      return { width: this.qrImageSize + 'px', height: this.qrImageSize + 'px' }
    },
    qrSrc() { return this.qrKind === 'gh' ? GH_QR_IMAGE : QQ_QR_IMAGE },
    qrTitle() { return this.qrKind === 'gh' ? '扫码打开 GitHub 仓库' : '扫码加入 WiFi-login 用户群' },
    qrSub() { return this.qrKind === 'gh' ? 'github.com/xiroic-x/wifi-login' : 'QQ 群号：1132515689' },
    qrTip() { return this.qrKind === 'gh' ? '手机扫码打开仓库，查看源码、Fork 与 Star' : '用手机 QQ「扫一扫」识别二维码' },
  },
  methods: {
    onShow() { this.refreshViewport() },
    onHide() {},
    onUnload() {},
    noop() {},
    openQr(kind) {
      this.refreshViewport()
      this.qrKind = kind
    },
    goBack() { this.$page.finish() },
    /* 打开仓库：优先用系统浏览器能力，没有就退化为复制/提示 */
    openRepoUnused() {
      try {
        if (typeof $falcon !== 'undefined' && $falcon.jsapi && $falcon.jsapi.system && $falcon.jsapi.system.openUrl) {
          $falcon.jsapi.system.openUrl({ url: REPO_URL })
          return
        }
      } catch (e) {}
      this.showQr = true
    },
  },
}
</script>

<style>
.wrapper {
  width: 100%;
  height: 100%;
  background-color: #000000;
  flex-direction: column;
}
.headbar {
  width: 100%;
  min-height: 44px;
  background-color: #141414;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  padding-left: 20px;
  padding-right: 16px;
}
.title {
  font-size: 26px;
  color: #ffffff;
  font-weight: bold;
}
.headbtns { flex-direction: row; align-items: center; }
.hbtn {
  width: 90px;
  height: 32px;
  border-radius: 16px;
  background-color: #333333;
  align-items: center;
  justify-content: center;
}
.hbtn-text { font-size: 17px; color: #ffffff; }
.aboutscroll {
  width: 100%;
  flex: 1;
  padding-left: 20px;
  padding-right: 20px;
  padding-top: 8px;
}
.titlerow { flex-direction: row; align-items: center; }
.appname { font-size: 24px; color: #ffffff; font-weight: bold; }
.verbadge {
  margin-left: 10px;
  padding-left: 8px;
  padding-right: 8px;
  height: 24px;
  border-radius: 12px;
  background-color: #1f3a5f;
  align-items: center;
  justify-content: center;
}
.verbadge-text { font-size: 15px; color: #6ec1ff; }
.about-testbadge {
  margin-left: 8px;
  padding-left: 8px;
  padding-right: 8px;
  height: 24px;
  border-radius: 12px;
  background-color: #2a2213;
  align-items: center;
  justify-content: center;
}
.about-testbadge-text { font-size: 15px; color: #ffb020; font-weight: bold; }
.about-section {
  font-size: 18px;
  color: #6ec1ff;
  font-weight: bold;
  margin-top: 10px;
  margin-bottom: 4px;
}
.about-row { font-size: 16px; color: #d8d8d8; margin-bottom: 3px; }
.about-coderow { color: #6ec1ff; }
.qqrow {
  flex-direction: row;
  align-items: center;
  background-color: #14161a;
  border-radius: 8px;
  padding-left: 10px;
  padding-right: 10px;
  padding-top: 8px;
  padding-bottom: 8px;
  margin-top: 4px;
}
.qqbadge {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  background-color: #12b7f5;
  align-items: center;
  justify-content: center;
}
.qqbadge-text { font-size: 15px; color: #ffffff; font-weight: bold; }
.qqtexts { flex: 1; flex-direction: column; margin-left: 10px; }
.qqnum { font-size: 17px; color: #ffffff; }
.qqhint { font-size: 14px; color: #9aa4b2; }
.qraction {
  padding-left: 12px;
  padding-right: 12px;
  height: 28px;
  border-radius: 14px;
  background-color: #1f3a5f;
  align-items: center;
  justify-content: center;
}
.qraction-text { font-size: 14px; color: #6ec1ff; }
.statusbar {
  width: 100%;
  min-height: 24px;
  background-color: #141414;
  align-items: center;
  padding-left: 20px;
}
.statusinfo { font-size: 13px; color: #808080; }
.qrmask {
  position: absolute;
  left: 0px;
  top: 0px;
  width: 100%;
  height: 100%;
  background-color: rgba(0, 0, 0, 0.82);
  align-items: center;
  justify-content: center;
}
.qrcard {
  width: 236px;
  background-color: #14161a;
  border-radius: 10px;
  padding-top: 8px;
  padding-bottom: 8px;
  padding-left: 12px;
  padding-right: 12px;
  flex-direction: column;
  align-items: center;
}
.qrtitle { font-size: 15px; color: #ffffff; font-weight: bold; margin-bottom: 4px; }
.qrimg { width: 140px; height: 140px; border-radius: 4px; }
.qrnum { font-size: 15px; color: #6ec1ff; margin-top: 4px; }
.qrtip { font-size: 13px; color: #9aa4b2; margin-top: 2px; }
.qrdone {
  margin-top: 6px;
  width: 96px;
  height: 26px;
  border-radius: 15px;
  background-color: #2f6fed;
  align-items: center;
  justify-content: center;
}
.qrdone-text { font-size: 15px; color: #ffffff; }
</style>
