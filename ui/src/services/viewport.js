/*
 * 页面布局尺寸与等比缩放。这里只使用布局尺寸，不使用 framebuffer 像素。
 * 容器实测 > 固件逻辑尺寸 > 960x266 设计基准；线宽和圆角不参与缩放。
 */
export const DESIGN_SIZE = { width: 960, height: 266 }
/* 下限压到 0.5: 小屏机型(A6 Pro 560x170)需要的等比缩放是 0.58,
 * 旧的 0.8 下限会让这类机型按 768 宽排布, 直接溢出屏幕。 */
export const SCALE_MIN = 0.5
export const SCALE_MAX = 2.5

function validSize(o) {
  if (!o) return null
  var w = Number(o.width)
  var h = Number(o.height)
  if (!isFinite(w) || !isFinite(h) || w < 100 || h < 100) return null
  return { width: w, height: h }
}

function customLogicalSize(env) {
  var c = env && env.custom ? env.custom : {}
  var w = Number(c.currentScreenWidth)
  var h = Number(c.currentScreenHeight)
  if (!isFinite(w) || w < 100) {
    /* 部分固件把逻辑尺寸放在 env 顶层，而非 env.custom。 */
    w = Number(env.currentScreenWidth)
    h = Number(env.currentScreenHeight)
  }
  if (!isFinite(w) || w < 100) return null
  var own = validSize({ width: w, height: h })
  if (own) return own
  /* 仅当 deviceWidth 与固件逻辑宽一致时，才采用对应的 deviceHeight；
   * 否则 deviceWidth/Height 可能是物理像素，不能混用。 */
  var direct = validSize({ width: env.deviceWidth, height: env.deviceHeight })
  if (direct && Math.abs(direct.width - w) < 1) return { width: w, height: direct.height }
  return { width: w, height: Math.round(w * DESIGN_SIZE.height / DESIGN_SIZE.width) }
}

export function getPageSize(element) {
  try {
    if (element && typeof element.getBoundingClientRect === 'function') {
      var measured = validSize(element.getBoundingClientRect())
      if (measured) return measured
    }
  } catch (e1) {}
  try {
    var env = typeof $falcon !== 'undefined' && $falcon ? $falcon.env : null
    if (env) {
      var logical = customLogicalSize(env)
      if (logical) return logical
      var direct = validSize({ width: env.deviceWidth, height: env.deviceHeight })
      if (direct) return direct
    }
  } catch (e2) {}
  return { width: DESIGN_SIZE.width, height: DESIGN_SIZE.height }
}

export function scaleForSize(size) {
  var p = validSize(size) || DESIGN_SIZE
  var s = Math.min(p.width / DESIGN_SIZE.width, p.height / DESIGN_SIZE.height)
  return Math.max(SCALE_MIN, Math.min(SCALE_MAX, s))
}

var _scaleCacheKey = ''
var _scaleCache = 1

export function invalidateSize() {
  _scaleCacheKey = ''
}

export function getScale(element) {
  var p = getPageSize(element)
  var key = p.width + 'x' + p.height
  if (key !== _scaleCacheKey) {
    _scaleCacheKey = key
    _scaleCache = scaleForSize(p)
  }
  return _scaleCache
}

export function px(designValue, element) {
  return Math.round(Number(designValue) * getScale(element))
}

/* 弹层宽高只在空间不足时收缩；gap/reserved 均为已换算的像素。 */
export function fitPanelWidth(preferred, pageWidth, gap) {
  var limit = Number(pageWidth) - Math.max(0, Number(gap) || 0)
  if (!isFinite(limit)) return 0
  return Math.round(Math.max(0, Math.min(Number(preferred) || 0, limit)))
}

export function fitPanelHeight(preferred, pageHeight, reserved, gap) {
  var limit = Number(pageHeight) - Math.max(0, Number(reserved) || 0) - Math.max(0, Number(gap) || 0)
  if (!isFinite(limit)) return 0
  return Math.round(Math.max(0, Math.min(Number(preferred) || 0, limit)))
}

/* 将像素矩形夹进页面；本来不越界时原样返回，避免大屏上无谓挪位。 */
export function constrainBox(left, top, page, box) {
  if (left >= 0 && top >= 0 && left + box.width <= page.width && top + box.height <= page.height) {
    return { left: left, top: top }
  }
  return {
    left: Math.max(0, Math.min(page.width - box.width, left)),
    top: Math.max(0, Math.min(page.height - box.height, top)),
  }
}

export function constrain(left, top, boxW, boxH, element) {
  var p = getPageSize(element)
  var s = getScale(element)
  return constrainBox(
    Math.round(left * s),
    Math.round(top * s),
    p,
    { width: Math.round(boxW * s), height: Math.round(boxH * s) }
  )
}

export function measureViewport(element) {
  var p = getPageSize(element)
  return { width: p.width, height: p.height, scale: scaleForSize(p) }
}

/* 页面可复用的尺寸注入。data 初值保证首屏可用，挂载后与 onShow 时再实测。 */
export const viewportMixin = {
  data() {
    return { vpWidth: DESIGN_SIZE.width, vpHeight: DESIGN_SIZE.height, vpScale: 1 }
  },
  mounted() {
    var self = this
    if (typeof this.$nextTick === 'function') {
      this.$nextTick(function () { self.refreshViewport() })
    } else {
      this.refreshViewport()
    }
  },
  methods: {
    refreshViewport() {
      invalidateSize()
      var p = measureViewport(this.$el)
      this.vpWidth = p.width
      this.vpHeight = p.height
      this.vpScale = p.scale
      return p
    },
    vpPx(value) {
      return Math.round(Number(value) * this.vpScale)
    },
  },
}
