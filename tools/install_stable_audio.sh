#!/usr/bin/env bash
#
# Stable Audio 3 (MLX / Apple Silicon) 安装脚本 —— SoftLanding 项目专用
#
# 为什么是 Stable Audio 3 而不是 Stable Audio Open 1.0：
#   · SAO 1.0 权重是 gated（需 HF 账号 + 接受协议 + token），本脚本用的
#     stabilityai/stable-audio-3-optimized 是公开仓库，匿名可下（已实测 HTTP 200）。
#   · SAO 1.0 走 PyTorch MPS，macOS 26 上有未修复的 issue（pytorch#167679 /
#     #177819，torch.backends.mps.is_available() 返回 False）。MLX 直接走 Metal，
#     运行期完全不需要 PyTorch，绕开该问题。
#   · SA3 sm-music 生成 120 秒音频是秒级；SAO 1.0 上限 47 秒且慢一到两个数量级。
#
# 用法：
#   ./install_stable_audio.sh                      # 默认装 sm-music（约 1.9 GB 权重）
#   ./install_stable_audio.sh --bundle sm-music,sm-sfx
#   ./install_stable_audio.sh --proxy http://127.0.0.1:7890
#   ./install_stable_audio.sh --no-proxy           # 不走代理（直连能通时）
#   ./install_stable_audio.sh --cn-mirror          # 走国内镜像下载大文件（代理慢时用）
#   ./install_stable_audio.sh --home ~/Tools/stable-audio-3
#   ./install_stable_audio.sh --skip-test          # 跳过结尾的生成冒烟测试
#
# 脚本是幂等的：中断后直接重跑即可，已完成的步骤会自动跳过。
#
set -euo pipefail
[[ -n "${BASH_VERSION:-}" ]] || { echo "请用 bash 运行：bash $0" >&2; exit 1; }

# ── 默认配置（可用命令行参数覆盖）────────────────────────────────────────────
PROXY="http://127.0.0.1:7890"
USE_PROXY=1
SA3_HOME="$HOME/Tools/stable-audio-3"
BUNDLE="sm-music"
RUN_TEST=1
PY_VERSION="3.11"
CN_MIRROR=0

# 国内镜像地址。前两个是高校官方镜像站，最后一个是 HuggingFace 社区镜像。
USTC_UV="https://mirrors.ustc.edu.cn/github-release/astral-sh/uv"
USTC_PBS="https://mirrors.ustc.edu.cn/github-release/astral-sh/python-build-standalone"
TUNA_PYPI="https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple"
# GitHub 反代（第三方志愿者运营，无 SLA，仅作为 git clone 的最后回退）
GH_PROXY="https://gh-proxy.com"

# 解析脚本自身位置 → 项目根目录。macOS 没有 readlink -f，手动解符号链接。
_SELF="${BASH_SOURCE[0]}"
while [[ -L "$_SELF" ]]; do _SELF="$(readlink "$_SELF")"; done
PROJECT_ROOT="$(cd -- "$(dirname -- "$_SELF")/.." && pwd)"
AUDIO_DIR="$PROJECT_ROOT/app/public/audios"

# ── 输出 helper ─────────────────────────────────────────────────────────────
if [[ -t 1 ]]; then
    BOLD=$'\033[1m'; CYAN=$'\033[1;36m'; RED=$'\033[1;31m'
    YELLOW=$'\033[1;33m'; GREEN=$'\033[1;32m'; DIM=$'\033[2m'; RESET=$'\033[0m'
else
    BOLD=""; CYAN=""; RED=""; YELLOW=""; GREEN=""; DIM=""; RESET=""
fi
step() { printf '\n%s━━ %s%s\n' "$CYAN" "$1" "$RESET"; }
ok()   { printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$1"; }
warn() { printf '  %s!%s %s\n' "$YELLOW" "$RESET" "$1" >&2; }

# 双击 .command 运行时，失败信息不能随窗口一起消失。
hold_window() {
    [[ -t 0 && "${SA3_HOLD:-0}" == "1" ]] || return 0
    printf '\n%s按任意键关闭……%s' "$DIM" "$RESET"
    read -r -n 1 -s || true
    printf '\n'
}
fail() { printf '\n%s错误%s：%s\n' "$RED" "$RESET" "$1" >&2; hold_window; exit 1; }
need_arg() { [[ $2 -ge 2 ]] || fail "$1 需要一个参数值。用 --help 查看用法。"; }

# ── 参数解析 ────────────────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
    case "$1" in
        --proxy)     need_arg --proxy $#;  PROXY="$2"; USE_PROXY=1; shift 2 ;;
        --proxy=*)   PROXY="${1#--proxy=}"; USE_PROXY=1; shift ;;
        --no-proxy)  USE_PROXY=0; shift ;;
        --cn-mirror) CN_MIRROR=1; shift ;;
        --home)      need_arg --home $#;   SA3_HOME="$2"; shift 2 ;;
        --home=*)    SA3_HOME="${1#--home=}"; shift ;;
        --bundle)    need_arg --bundle $#; BUNDLE="$2"; shift 2 ;;
        --bundle=*)  BUNDLE="${1#--bundle=}"; shift ;;
        --python)    need_arg --python $#; PY_VERSION="$2"; shift 2 ;;
        --skip-test) RUN_TEST=0; shift ;;
        -h|--help)   sed -n '2,/^set -euo/p' "$0" | sed -e '$d' -e 's/^# \{0,1\}//'; exit 0 ;;
        *)           fail "未知参数：$1（用 --help 查看用法）" ;;
    esac
done

# bundle 白名单校验 —— 拼错的话现在就报，别等下载完才报。
for _b in ${BUNDLE//,/ }; do
    case "$_b" in
        medium|sm-music|sm-sfx) ;;
        *) fail "未知权重包：${_b}（可选：sm-music / sm-sfx / medium，可用逗号组合）" ;;
    esac
done

printf '\n%sStable Audio 3 (MLX) 安装%s\n' "$BOLD" "$RESET"
printf '%s  安装位置：%s\n' "$DIM" "$SA3_HOME"
printf '  权重包：  %s\n' "$BUNDLE"
printf '  代理：    %s\n' "$([[ $USE_PROXY -eq 1 ]] && echo "$PROXY" || echo '不使用')"
printf '  国内镜像：%s%s\n' "$([[ $CN_MIRROR -eq 1 ]] && echo '启用' || echo '未启用（如下载很慢，加 --cn-mirror）')" "$RESET"

# ── 1. 平台自检 ─────────────────────────────────────────────────────────────
step "1/7 平台自检"
OS="$(uname -s)"; ARCH="$(uname -m)"
[[ "$OS" == "Darwin" ]] || fail "本脚本只支持 macOS（检测到 ${OS}）。"
[[ "$ARCH" == "arm64" ]] || fail "MLX 只支持 Apple Silicon，检测到 ${ARCH}。
  如果终端跑在 Rosetta 下：访达 → 应用程序 → 实用工具 → 终端 → 右键「显示简介」，
  取消勾选「使用 Rosetta 打开」，重开终端再试。"
ok "平台：macOS $(sw_vers -productVersion) / $ARCH"

[[ -d "$PROJECT_ROOT/app" ]] || warn "未在 $PROJECT_ROOT 下看到 app/ —— 脚本可能不在 <项目>/tools/ 里，
    启动器会被写到 $PROJECT_ROOT/tools/，请确认这是你要的位置。"
mkdir -p "$PROJECT_ROOT/tools" 2>/dev/null \
    || fail "无法在 $PROJECT_ROOT/tools 写入。请把本脚本放回 <项目>/tools/ 下再跑。"

# df 可能失败（$HOME 在停滞的网络卷上），也可能吐出非数字 —— 两种都不该让脚本静默退出。
FREE_GB="$(df -g "$HOME" 2>/dev/null | awk 'NR==2 {print $4+0}')" || FREE_GB=""
[[ "$FREE_GB" =~ ^[0-9]+$ ]] || FREE_GB=""
if [[ -z "$FREE_GB" ]]; then
    warn "读不到可用磁盘容量，跳过该检查。"
elif (( FREE_GB < 12 )); then
    warn "可用磁盘仅 ${FREE_GB} GB。sm-music 约需 2 GB 权重 + 1 GB 环境，medium 约需 6 GB。"
else
    ok "可用磁盘：${FREE_GB} GB"
fi

# ── 2. 代理设置与连通性测试 ──────────────────────────────────────────────────
step "2/7 网络与代理"
# 注意：curl 失败时自己就会把 000 打到 stdout，所以绝不能写 `|| echo 000`
# （会拼成 "000000"，判等永远不成立）。这里用赋值失败回退 + 前缀匹配。
probe() { curl -sS -m 15 -o /dev/null -w '%{http_code}' https://huggingface.co 2>/dev/null; }

if [[ $USE_PROXY -eq 1 ]]; then
    # curl / git / uv(reqwest) / huggingface_hub(requests) 都读这些环境变量。
    # 大小写两套都设：curl 的 http 请求只认小写 http_proxy，其余工具偏好大写。
    export HTTP_PROXY="$PROXY"  http_proxy="$PROXY"
    export HTTPS_PROXY="$PROXY" https_proxy="$PROXY"
    export ALL_PROXY="$PROXY"   all_proxy="$PROXY"
    export NO_PROXY="localhost,127.0.0.1,::1" no_proxy="localhost,127.0.0.1,::1"

    printf '  正在测试代理 %s ……\n' "$PROXY"
    CODE="$(probe)" || CODE="000"
    case "$CODE" in
        2*|3*) ok "代理可用（huggingface.co 返回 HTTP ${CODE}）" ;;
        *) fail "通过代理 $PROXY 访问 huggingface.co 失败（HTTP ${CODE}）。

  请依次确认：
    1) ClashX 正在运行，且「设置为系统代理」已勾选；
    2) ClashX 的 HTTP 端口确实是 7890
       （ClashX 菜单 → 复制命令行代理命令，看里面的端口号）；
    3) 端口不同就重跑：  bash $0 --proxy http://127.0.0.1:你的端口
    4) 本来就能直连就重跑：  bash $0 --no-proxy" ;;
    esac
else
    # 用户 .zshrc 里可能已 export 了小写代理变量，--no-proxy 必须把六个全清掉，
    # 否则「直连测试」其实还是走代理，结论是假的。
    unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy || true
    CODE="$(probe)" || CODE="000"
    case "$CODE" in
        2*|3*) ok "直连可用（HTTP ${CODE}）" ;;
        *) fail "直连 huggingface.co 失败（HTTP ${CODE}）。去掉 --no-proxy 用代理重试。" ;;
    esac
fi

# ── 2b. 国内镜像 ────────────────────────────────────────────────────────────
# 三个大文件来源：uv 本体(GitHub) / Python 3.11(GitHub) / 模型权重(HuggingFace)。
# 走代理绕道境外往往只有几十 KB/s，权重 1.9 GB 就是几十小时。国内镜像直连通常快两三个数量级。
mirror_alive() { curl -fsI --max-time 10 "$1" >/dev/null 2>&1; }

USE_USTC_UV=0; USE_USTC_PBS=0
if [[ $CN_MIRROR -eq 1 ]]; then
    step "2b/7 配置国内镜像"
    # 关键：把镜像域名加进 NO_PROXY，让它们直连而不是绕道 ClashX 出境再回来。
    # 注意两个坑：
    #   1) 绝对不能写前导点。httpx（huggingface_hub 1.27 用的就是它）把 NO_PROXY 项
    #      转成 all://*<host> 模式，".huggingface.co" 匹配不到裸域名 huggingface.co 本身。
    #   2) HF 下载会 302 跳到 *.cdn.hf.co / *.xethub.hf.co 等完全不同的域名，
    #      只写 huggingface.co 覆盖不到正文传输。
    CN_HOSTS="mirrors.ustc.edu.cn,mirrors.tuna.tsinghua.edu.cn,pypi.tuna.tsinghua.edu.cn"
    CN_HOSTS="${CN_HOSTS},hf-mirror.com,modelscope.cn,aliyuncs.com"
    export NO_PROXY="localhost,127.0.0.1,::1,${CN_HOSTS}"
    export no_proxy="$NO_PROXY"

    # PyPI 索引 → 清华 TUNA。UV_DEFAULT_INDEX 是现名，UV_INDEX_URL 已废弃。
    export UV_DEFAULT_INDEX="$TUNA_PYPI"
    export PIP_INDEX_URL="$TUNA_PYPI"
    ok "PyPI 索引 → 清华 TUNA"

    # uv 托管的 Python → USTC。语义是「前缀替换」，结尾不能带斜杠。
    # USTC 只保留最新一个 tag，旧版 uv 钉死的 tag 可能 404，所以要探活 + 回退。
    if mirror_alive "${USTC_PBS}/"; then
        export UV_PYTHON_INSTALL_MIRROR="$USTC_PBS"
        USE_USTC_PBS=1
        ok "Python 下载源 → 中科大 USTC"
    else
        warn "USTC python-build-standalone 镜像不可达，Python 仍走代理。"
    fi

    mirror_alive "${USTC_UV}/" && USE_USTC_UV=1 \
        || warn "USTC uv 镜像不可达，uv 仍走官方安装脚本。"

    # 权重不在这里下 —— 交给 tools/fetch_weights.sh，它用 curl 逐文件下载，
    # 每个请求显式指定走不走代理，比 huggingface_hub 的 httpx + 302 跨域跳转可控得多，
    # 而且支持断点续传和大小校验。
    # 不设 HF_ENDPOINT。hf-mirror.com 在不少国内网络上直连不通（实测 TLS 握手超时），
    # 而且对非大陆 IP 会 308 弹回 huggingface.co，探测容易误判。权重统一走
    # fetch_weights.sh：它在下载前实测魔搭直连与官方 HF 走代理的速度，取快的那个。
    ok "权重下载交给 fetch_weights.sh（届时会实测魔搭 / 官方 HF 的速度后自动选源）"
    printf '  %s注意：USTC / TUNA / 魔搭是官方镜像站；gh-proxy 为第三方反代，%s\n' "$DIM" "$RESET"
    printf '  %s可能失效或变更，脚本每一步都有回退到官方源的路径。%s\n' "$DIM" "$RESET"
else
    # 没开镜像时，先量一下实际吞吐 —— 与其让用户盯着 1.9 GB 爬几十小时，不如现在就告诉他。
    printf '  正在测试下载速度……\n'
    SPEED_URL="${HF_ENDPOINT:-https://huggingface.co}/stabilityai/stable-audio-3-optimized/resolve/main/MLX/t5gemma_f16.npz"
    # -L 不能少：HF 的 resolve 链接会 302 跳到 CDN，不跟跳转就只测到重定向响应本身
    # （实测 1 KB/s vs 真实 2 MB/s），会误报。用 size_download 兜底确认真的传了数据。
    SPEED_RAW="$(curl -sSL -m 25 -r 0-4000000 -o /dev/null \
                 -w '%{speed_download} %{size_download}' "$SPEED_URL" 2>/dev/null)" || SPEED_RAW="0 0"
    SPEED_KB="$(awk -v r="$SPEED_RAW" 'BEGIN{split(r,a," "); printf "%d", (a[2]+0 > 500000) ? a[1]/1024 : -1}')"
    if [[ "${SPEED_KB:-0}" -lt 0 ]]; then
        warn "测速未完成（传输量太小或超时），跳过该检查。若后面下载很慢，加 --cn-mirror 重跑。"
    elif [[ "${SPEED_KB:-0}" -lt 300 ]]; then
        warn "当前下载速度约 ${SPEED_KB} KB/s —— 按这个速度，1.9 GB 权重需要约 $(awk -v k="${SPEED_KB:-1}" 'BEGIN{printf "%.1f", 1900*1024/(k>0?k:1)/3600}') 小时。

    强烈建议二选一：
      A) 在 ClashX 里换一个更快的节点（点「延迟测速」挑最低的），然后重跑本脚本；
      B) 直接用国内镜像，不依赖节点速度：
           bash $0 --cn-mirror

    脚本会在 8 秒后继续。要中止请按 Ctrl-C。"
        sleep 8
    else
        ok "下载速度约 ${SPEED_KB} KB/s，正常"
    fi
fi

# ── 3. 安装 uv（不经过 Homebrew）────────────────────────────────────────────
step "3/7 安装 uv"
export PATH="$HOME/.local/bin:$PATH"
if command -v uv >/dev/null 2>&1; then
    ok "uv 已安装：$(uv --version) （$(command -v uv)）"
else
    UV_OK=0
    if [[ $USE_USTC_UV -eq 1 ]]; then
        printf '  正在从中科大镜像下载 uv（约 18 MB）……\n'
        UV_TMP="$(mktemp -d -t uvdl)"
        UV_TGZ="$UV_TMP/uv.tar.gz"
        if curl -fL --progress-bar "${USTC_UV}/LatestRelease/uv-aarch64-apple-darwin.tar.gz" -o "$UV_TGZ"; then
            # 镜像是第三方托管的可执行文件，校验官方 sha256 再用。
            # 不能用 `shasum -c`：官方 .sha256 里记的是原始文件名
            # （uv-aarch64-apple-darwin.tar.gz），而我们存成了 uv.tar.gz，对不上会误判失败。
            # 直接比对哈希值本身。
            EXPECT_SHA=""; ACTUAL_SHA=""
            if curl -fsSL "${USTC_UV}/LatestRelease/uv-aarch64-apple-darwin.tar.gz.sha256" -o "$UV_TGZ.sha256" 2>/dev/null; then
                EXPECT_SHA="$(awk '{print $1}' "$UV_TGZ.sha256" 2>/dev/null | head -1)"
                ACTUAL_SHA="$(shasum -a 256 "$UV_TGZ" 2>/dev/null | awk '{print $1}')"
            fi
            if [[ -n "$EXPECT_SHA" && "$EXPECT_SHA" == "$ACTUAL_SHA" ]]; then
                ok "sha256 校验通过"
            else
                warn "sha256 校验未通过或校验文件缺失 —— 放弃镜像，改用官方安装脚本。"
                rm -rf "$UV_TMP"; UV_TMP=""
            fi
            if [[ -n "$UV_TMP" ]]; then
                mkdir -p "$HOME/.local/bin"
                tar -xzf "$UV_TGZ" -C "$UV_TMP"
                UV_BIN="$(find "$UV_TMP" -type f -name uv -perm -u+x | head -1)"
                UVX_BIN="$(find "$UV_TMP" -type f -name uvx -perm -u+x | head -1)"
                if [[ -n "$UV_BIN" ]]; then
                    mv "$UV_BIN" "$HOME/.local/bin/uv"
                    [[ -n "$UVX_BIN" ]] && mv "$UVX_BIN" "$HOME/.local/bin/uvx"
                    UV_OK=1
                    ok "已从镜像安装到 ~/.local/bin/uv"
                fi
                rm -rf "$UV_TMP"
            fi
        else
            warn "镜像下载失败，改用官方安装脚本。"
        fi
    fi

    if [[ $UV_OK -eq 0 ]]; then
        printf '  正在从 astral.sh 安装 uv（官方独立脚本，不依赖 Homebrew）……\n'
        # 默认落到 ~/.local/bin/uv，并把该目录写进 shell profile（对新开的终端生效）。
        curl -LsSf https://astral.sh/uv/install.sh | sh \
            || fail "uv 安装失败。多半是代理不稳 —— 换 ClashX 节点，或加 --cn-mirror 走国内镜像重跑。"
    fi
    hash -r 2>/dev/null || true
    command -v uv >/dev/null 2>&1 \
        || fail "uv 装好了但不在 PATH 上。执行  export PATH=\"\$HOME/.local/bin:\$PATH\"  后重跑本脚本。"
    ok "uv $(uv --version | awk '{print $2}') 已安装到 $(command -v uv)"
fi

step "4/7 准备 Python $PY_VERSION"
# uv 托管的独立 Python，既不碰系统的 3.9.6，也不需要 Homebrew。
if ! uv python install "$PY_VERSION"; then
    if [[ $USE_USTC_PBS -eq 1 ]]; then
        # USTC 只保留最新一个 tag；uv 请求的是它自己钉死的那个 tag，对不上就 404。
        warn "从 USTC 镜像装 Python 失败（多半是镜像已轮转掉 uv 需要的版本），改回官方源重试。"
        unset UV_PYTHON_INSTALL_MIRROR
        uv python install "$PY_VERSION" \
            || fail "Python $PY_VERSION 下载失败。换 ClashX 节点后重跑本脚本。"
    else
        fail "Python $PY_VERSION 下载失败（通常是代理波动，重跑即可；或加 --cn-mirror）。"
    fi
fi
ok "Python $PY_VERSION 就绪（系统 Python 3.9.6 保持不变）"

# ── 5. 获取 stable-audio-3 源码 ─────────────────────────────────────────────
step "5/7 获取 stable-audio-3 源码"
mkdir -p "$(dirname "$SA3_HOME")"
REPO_URL="https://github.com/Stability-AI/stable-audio-3"

if [[ -d "$SA3_HOME/.git" ]]; then
    printf '  已存在 git 仓库，尝试更新……\n'
    git -C "$SA3_HOME" pull --ff-only && ok "已更新到最新" || warn "git pull 失败，继续用本地已有版本。"
elif [[ -f "$SA3_HOME/optimized/mlx/install.sh" ]]; then
    # tarball 方式装过的目录没有 .git，必须认出来，否则重跑会误判成「脏目录」而硬失败。
    ok "已存在源码目录（tarball 安装），跳过下载"
elif [[ -e "$SA3_HOME" ]]; then
    fail "$SA3_HOME 已存在但不像 stable-audio-3 源码目录。请删除或改名后重跑。"
elif xcode-select -p >/dev/null 2>&1 && command -v git >/dev/null 2>&1; then
    if git clone --depth=1 "$REPO_URL" "$SA3_HOME"; then
        ok "已 clone 到 $SA3_HOME"
    elif [[ $CN_MIRROR -eq 1 ]]; then
        warn "直连 clone 失败，改用 GitHub 反代（第三方服务，仅取源码不取二进制）"
        rm -rf "$SA3_HOME"
        git clone --depth=1 "${GH_PROXY}/${REPO_URL}" "$SA3_HOME" \
            || fail "反代 clone 也失败了。手动下载 zip 解压到 $SA3_HOME 后重跑本脚本。"
        ok "已通过反代 clone 到 $SA3_HOME"
    else
        fail "git clone 失败（检查代理，或加 --cn-mirror 走反代）。"
    fi
else
    # 没装 Xcode Command Line Tools 时 git 只是个会弹窗的桩程序 —— 改走 tarball。
    warn "未检测到可用的 git（缺 Xcode Command Line Tools），改用 tarball 下载"
    TMP_DIR="$(mktemp -d -t sa3x)"
    TMP_TAR="$TMP_DIR/sa3.tar.gz"
    trap 'rm -rf "$TMP_DIR"' EXIT
    curl -fL --progress-bar "$REPO_URL/archive/refs/heads/main.tar.gz" -o "$TMP_TAR" \
        || fail "tarball 下载失败（检查代理）。"
    tar -xzf "$TMP_TAR" -C "$TMP_DIR" || fail "tarball 解压失败。"
    SRC="$(find "$TMP_DIR" -maxdepth 1 -type d -name 'stable-audio-3-*' | head -1)"
    [[ -n "$SRC" ]] || fail "tarball 结构异常，未找到源码目录。"
    mv "$SRC" "$SA3_HOME" || fail "移动源码到 $SA3_HOME 失败。"
    ok "已解压到 $SA3_HOME"
fi

MLX_DIR="$SA3_HOME/optimized/mlx"
[[ -x "$MLX_DIR/install.sh" ]] || fail "$MLX_DIR/install.sh 不存在或不可执行 —— 上游仓库结构可能已变更。"

# ── 6. 建虚拟环境 + 下权重 ──────────────────────────────────────────────────
step "6a/7 创建虚拟环境"
printf '  %s依赖只有 mlx / numpy / sentencepiece / huggingface_hub / soundfile —— 不装 PyTorch。%s\n' "$DIM" "$RESET"
cd "$MLX_DIR"
# 故意不传 --download：权重交给 tools/fetch_weights.sh。
# 上游走 huggingface_hub(httpx)，302 会跳到 *.cdn.hf.co / *.xethub.hf.co 等域名，
# 代理与 NO_PROXY 很难控制（实测在国内网络下会 TLS 握手超时）。fetch_weights.sh 用
# curl 逐文件下载，显式指定每个请求走不走代理，并支持断点续传与大小校验。
./install.sh -y --python "$PY_VERSION" \
    || fail "install.sh 执行失败（建虚拟环境阶段）。检查上面的报错后重跑。"
ok "虚拟环境与依赖就绪"

step "6b/7 下载权重"
FETCH="$PROJECT_ROOT/tools/fetch_weights.sh"
if [[ -x "$FETCH" ]]; then
    FETCH_ARGS=(--home "$SA3_HOME" --bundle "${BUNDLE%%,*}" --proxy "$PROXY")
    bash "$FETCH" "${FETCH_ARGS[@]}" \
        || fail "权重下载失败。可单独重跑（支持断点续传）：
    bash \"$FETCH\" --home \"$SA3_HOME\" --bundle ${BUNDLE%%,*}"
    # --bundle 传了多个时，逐个补齐
    if [[ "$BUNDLE" == *,* ]]; then
        for _extra in ${BUNDLE//,/ }; do
            [[ "$_extra" == "${BUNDLE%%,*}" ]] && continue
            bash "$FETCH" --home "$SA3_HOME" --bundle "$_extra" --proxy "$PROXY" \
                || warn "补下 ${_extra} 失败，可稍后单独重跑。"
        done
    fi
else
    warn "找不到 ${FETCH}，回退到上游下载器（国内网络下可能超时）。"
    INSTALL_SKIP_PIP=1 "$MLX_DIR/.venv/bin/python" scripts/install.py --download "$BUNDLE" \
        || fail "权重下载失败。"
fi
ok "权重就绪"

# ── 7. 冒烟测试 ─────────────────────────────────────────────────────────────
if [[ $RUN_TEST -eq 1 ]]; then
    step "7/7 冒烟测试：生成一段 10 秒音频"
    # 用实际下载的第一个 bundle 测试。写死 sm-music 的话，--bundle sm-sfx 的用户
    # 会在这里被 sa3_mlx.py 的懒加载偷偷再拖 1.3 GB。
    FIRST_BUNDLE="${BUNDLE%%,*}"
    case "$FIRST_BUNDLE" in medium) TEST_DEC="same-l" ;; *) TEST_DEC="same-s" ;; esac
    TEST_OUT="$MLX_DIR/_smoke_test.wav"
    if ./sa3 --prompt "calm ocean waves at dusk, soft ambient pad, slow breathing pace" \
             --dit "$FIRST_BUNDLE" --decoder "$TEST_DEC" \
             --seconds 10 --steps 8 --seed 42 --out "$TEST_OUT"; then
        if [[ -s "$TEST_OUT" ]]; then
            ok "生成成功（$(du -h "$TEST_OUT" | cut -f1)），试听：afplay \"$TEST_OUT\""
        else
            warn "命令返回成功但输出文件为空，请手动重试一次。"
        fi
    else
        warn "冒烟测试失败。环境本身已装好，可手动排查：cd \"$MLX_DIR\" && ./sa3 --help"
    fi
else
    step "7/7 跳过冒烟测试（--skip-test）"
fi

# ── 收尾：在项目 tools/ 下生成一个自带代理环境的启动器 ──────────────────────
LAUNCHER="$PROJECT_ROOT/tools/sa3"
if [[ $USE_PROXY -eq 1 ]]; then
    PROXY_BLOCK="# 权重是懒加载的：第一次换 --dit 时仍要联网，所以启动器也带上代理。
export HTTP_PROXY=\"$PROXY\"  http_proxy=\"$PROXY\"
export HTTPS_PROXY=\"$PROXY\" https_proxy=\"$PROXY\"
export ALL_PROXY=\"$PROXY\"   all_proxy=\"$PROXY\"
export NO_PROXY=\"localhost,127.0.0.1,::1\" no_proxy=\"localhost,127.0.0.1,::1\""
else
    PROXY_BLOCK="# 安装时选择了 --no-proxy，此处不设代理。"
fi

if [[ $CN_MIRROR -eq 1 ]]; then
    # 不设 HF_ENDPOINT —— 见上面 2b 的说明。这里只保证 NO_PROXY 里的域名写全：
    # 没有前导点（httpx 的匹配规则），且覆盖 302 会跳到的 hf.co / xethub.hf.co。
    PROXY_BLOCK="${PROXY_BLOCK}
export NO_PROXY=\"${NO_PROXY}\" no_proxy=\"${NO_PROXY}\"
# 若换 --dit 时提示缺权重，用 tools/fetch_weights.sh --bundle <名字> 下载，
# 不要依赖懒加载（上游走 huggingface_hub，国内网络下容易超时）。"
fi

cat > "$LAUNCHER" <<LAUNCHER_EOF
#!/usr/bin/env bash
# 由 tools/install_stable_audio.sh 自动生成 —— Stable Audio 3 启动器
# 用法：./tools/sa3 --prompt "..." --seconds 60 --out output.wav
set -euo pipefail
$PROXY_BLOCK
export PATH="\$HOME/.local/bin:\$PATH"
exec "$MLX_DIR/sa3" "\$@"
LAUNCHER_EOF
chmod +x "$LAUNCHER"

printf '\n%s━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━%s\n' "$BOLD" "$RESET"
printf '  %s✓ 安装完成%s\n\n' "$GREEN" "$RESET"
printf '  引擎位置：  %s\n' "$MLX_DIR"
printf '  启动器：    %s\n' "./tools/sa3"
printf '  音频库：    %s\n\n' "$AUDIO_DIR"
printf '  %s生成一段 60 秒环境音并直接放进 AuraFlow 音频库：%s\n' "$BOLD" "$RESET"
printf '    ./tools/sa3 --prompt "warm rain on window, distant thunder, calm" \\\n'
printf '                --dit sm-music --decoder same-s --seconds 60 \\\n'
printf '                --out "%s/gen_rain.wav"\n\n' "$AUDIO_DIR"
printf '  %s常用参数：%s --seconds 最长 120 · --steps 8（调到 16~24 更精细）\n' "$DIM" "$RESET"
printf '            --dit sm-sfx 生成音效 · --cfg 4 增强提示词贴合度\n'
printf '            --seed 固定随机种子（论文复现用）· ./tools/sa3 --help 看全部\n'
printf '%s━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━%s\n\n' "$BOLD" "$RESET"

hold_window
