#!/usr/bin/env bash
# Build the RK native library from source with a Buildroot cross toolchain.
# 目标：只依赖设备侧存在的 glibc / GLIBCXX 符号版本（上限由 --abi 环境变量指定）。
# CI provides g++-8-aarch64-linux-gnu, libc6-dev-arm64-cross and
# binutils-aarch64-linux-gnu. No prebuilt native library is read by this script.
set -euo pipefail

# 工具链可由 CI 通过环境变量指定（toolchain 由 .github/devices/cfg.json 的 URL 下载，不进版本库）：
#   CXX          交叉编译器（可为绝对路径）
#   TOOL_PREFIX  同目录工具前缀，缺省由 CXX 推导
#   ABI_GLIBC    允许的最高 GLIBC 版本（默认 2.29，X3S/P5 的设备上限）
#   ABI_GLIBCXX  允许的最高 GLIBCXX 版本（默认 3.4.25）
ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

OUTPUT="${1:-ui/libs/arm64/libjsapi_panet.so}"
if [[ "$OUTPUT" != /* ]]; then
  OUTPUT="$ROOT_DIR/$OUTPUT"
fi

CXX="${CXX:-aarch64-linux-gnu-g++-8}"
# 从编译器文件名推导同目录工具前缀（aarch64-xxx-g++ -> aarch64-xxx-）
CXX_BASE="$(basename -- "$CXX")"
TOOL_PREFIX="${TOOL_PREFIX:-${CXX_BASE%g++*}}"
CXX_DIR="$(cd -- "$(dirname -- "$CXX")" 2>/dev/null && pwd || true)"
READELF="${READELF:-${TOOL_PREFIX}readelf}"
NM="${NM:-${TOOL_PREFIX}nm}"
STRINGS="${STRINGS:-${TOOL_PREFIX}strings}"

# 工具不在 PATH 时退回编译器同目录（下载解包的工具链通常未加入 PATH）
for tool_var in READELF NM STRINGS; do
  tool_path="${!tool_var}"
  if ! command -v "$tool_path" >/dev/null 2>&1 && [[ -n "$CXX_DIR" && -x "$CXX_DIR/$tool_path" ]]; then
    printf -v "$tool_var" '%s' "$CXX_DIR/$tool_path"
  fi
done

for tool in "$CXX" "$READELF" "$NM" "$STRINGS"; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "error: required build tool not found: $tool" >&2
    exit 1
  }
done
# 三元组随工具链而变（aarch64-linux-gnu / aarch64-buildroot-linux-gnu /
# armv7-buildroot-linux-uclibcgnueabihf），只按架构与系统判定，避免绑死某一家命名。
CXX_TRIPLET="$("$CXX" -dumpmachine)"
case "$CXX_TRIPLET" in
  aarch64-*linux*) EXPECT_ARCH="AArch64"; EXPECT_CLASS="ELF64" ;;
  arm*-*linux*)    EXPECT_ARCH="ARM";     EXPECT_CLASS="ELF32" ;;
  *)
    echo "error: $CXX targets '$CXX_TRIPLET', expected an aarch64/arm linux compiler" >&2
    exit 1
    ;;
esac
echo "==> toolchain: $CXX ($CXX_TRIPLET)"

[[ -f native/panet/panet.cpp ]] || {
  echo "error: native/panet/panet.cpp is missing" >&2
  exit 1
}
SDK_SOURCES=(native/sdk/src/jqutil_v2/*.cpp)
[[ -f "${SDK_SOURCES[0]}" ]] || {
  echo "error: no native/sdk/src/jqutil_v2/*.cpp sources found" >&2
  exit 1
}

# SYSROOT and BINUTILS_DIR are optional overrides for an unpacked local
# toolchain. The GitHub Actions bionic container needs neither override.
TOOLCHAIN_ARGS=()
if [[ -n "${SYSROOT:-}" ]]; then
  TOOLCHAIN_ARGS+=("--sysroot=$SYSROOT")
fi
if [[ -n "${BINUTILS_DIR:-}" ]]; then
  TOOLCHAIN_ARGS+=("-B$BINUTILS_DIR")
fi

mkdir -p "$(dirname -- "$OUTPUT")"
TMP_OUTPUT="$(mktemp "${OUTPUT}.tmp.XXXXXX")"
trap 'rm -f -- "$TMP_OUTPUT"' EXIT

echo "==> Compiling libjsapi_panet.so from native/panet and native/sdk"
# -fvisibility=hidden + 链接版本脚本: 只导出入口 custom_init_jsapis (JQUICK_EXPORT = default visibility);
# 其余 C++ 符号 (含新增 Panet::apiVersion 与 std::function 模板弱符号) 不再进入动态符号表
# (作者审查/CodeRabbit)。--version-script 是最终保证: hidden 仍会留下模板弱符号。
"$CXX" "${TOOLCHAIN_ARGS[@]}" \
  -static-libgcc -std=c++17 -fPIC -shared -Os -fvisibility=hidden \
  -Wl,--version-script=native/panet/panet.map \
  -I native/sdk/include \
  native/panet/panet.cpp "${SDK_SOURCES[@]}" \
  -o "$TMP_OUTPUT"

echo "==> Verifying architecture, exports and JSAPI signatures"
"$READELF" -h "$TMP_OUTPUT" | grep -Eq "Class:[[:space:]]+$EXPECT_CLASS"
"$READELF" -h "$TMP_OUTPUT" | grep -Eq "Machine:.*$EXPECT_ARCH"
"$NM" -D --defined-only "$TMP_OUTPUT" | grep -Eq '[[:space:]]custom_init_jsapis$'
# 动态符号表只能有入口 custom_init_jsapis (作者/CodeRabbit 的导出契约)
EXPORTS="$("$NM" -D --defined-only "$TMP_OUTPUT" | awk '{print $NF}' | grep -v '^$' || true)"
BAD_EXPORTS="$(printf '%s\n' "$EXPORTS" | grep -vE '^custom_init_jsapis(@.*)?$' || true)"
if [[ -n "$BAD_EXPORTS" ]]; then
  echo "error: libjsapi_panet.so must export only custom_init_jsapis; got:" >&2
  printf '%s\n' "$BAD_EXPORTS" | head -20 >&2
  exit 1
fi
"$STRINGS" "$TMP_OUTPUT" | grep -Fqx \
  "usage: request(url, method='GET', timeoutSec=8, body='', headerText='')"
"$STRINGS" "$TMP_OUTPUT" | grep -Fqx 'usage: removeFile(path)'

VERSION_REFS="$("$READELF" --wide --version-info "$TMP_OUTPUT" |
  grep -oE 'GLIBC(XX)?_[0-9]+(\.[0-9]+)+' | sort -Vu || true)"

check_abi_ceiling() {
  local namespace="$1"
  local allowed="$2"
  local refs maximum highest

  refs="$(printf '%s\n' "$VERSION_REFS" | grep "^${namespace}_" || true)"
  [[ -n "$refs" ]] || {
    echo "error: no ${namespace} symbol versions found" >&2
    exit 1
  }
  maximum="$(printf '%s\n' "$refs" | sed "s/^${namespace}_//" | sort -V | tail -n 1)"
  highest="$(printf '%s\n' "$allowed" "$maximum" | sort -V | tail -n 1)"
  if [[ "$highest" != "$allowed" ]]; then
    echo "error: ${namespace}_${maximum} exceeds supported ceiling ${namespace}_${allowed}" >&2
    if [[ "$namespace" == "GLIBC" ]]; then
      echo "error: GLIBC_2.28 or newer is forbidden (X3S/X6PRO universal build)" >&2
    else
      echo "error: GLIBCXX_3.4.26 or newer is forbidden (X3S/X6PRO universal build)" >&2
    fi
    exit 1
  fi
  echo "    ${namespace} maximum: ${maximum} (allowed <= ${allowed})"
}

# These ceilings also explicitly reject GLIBC_2.28+ and GLIBCXX_3.4.26+.
# uClibc 目标没有 GLIBC 符号版本：ABI_GLIBC=none 时跳过该项，只校验 GLIBCXX。
if [[ "${ABI_GLIBC:-2.29}" == "none" ]]; then
  echo "    GLIBC check skipped (uClibc target)"
else
  check_abi_ceiling GLIBC "${ABI_GLIBC:-2.29}"
fi
check_abi_ceiling GLIBCXX "${ABI_GLIBCXX:-3.4.25}"

"$READELF" -d "$TMP_OUTPUT" | grep '(NEEDED)'
chmod 0755 "$TMP_OUTPUT"
mv -f -- "$TMP_OUTPUT" "$OUTPUT"
trap - EXIT

echo "==> Built $OUTPUT"
sha256sum "$OUTPUT"
