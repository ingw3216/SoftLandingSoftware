#!/usr/bin/env bash
#
# Stable Audio 3 权重下载器 —— 国内网络优化版
#
# 为什么单独写一个：上游的 install.py 用 huggingface_hub 下载，而 huggingface_hub 1.27
# 改用了 httpx，它的 NO_PROXY 匹配规则与 curl 不同（前导点不匹配裸域名），且 HF 下载会
# 302 跳到 *.cdn.hf.co / *.xethub.hf.co 等完全不同的域名，代理行为很难控制。
# 这个脚本直接用 curl 按文件下载，每个请求显式指定走不走代理，行为完全可预测。
#
# 权重放到 <mlx>/models/mlx/ 后，上游的 weights.py:ensure_local() 会因为
# `target.exists()` 直接返回，根本不会再联网 —— 所以手动放文件是完全受支持的做法。
#
# 用法：
#   ./fetch_weights.sh                          # 自动选源，下 sm-music
#   ./fetch_weights.sh --bundle sm-sfx
#   ./fetch_weights.sh --source modelscope      # 强制走魔搭（国内直连）
#   ./fetch_weights.sh --source hf              # 强制走官方 HF（经代理）
#   ./fetch_weights.sh --proxy http://127.0.0.1:7897
#   ./fetch_weights.sh --home ~/Tools/stable-audio-3
#
# 支持断点续传：中断后重跑同一条命令，已下好的部分不会重下。
#
set -euo pipefail
[[ -n "${BASH_VERSION:-}" ]] || { echo "请用 bash 运行：bash $0" >&2; exit 1; }

PROXY="http://127.0.0.1:7890"
SA3_HOME="$HOME/Tools/stable-audio-3"
BUNDLE="sm-music"
SOURCE="auto"

REPO="stabilityai/stable-audio-3-optimized"
MS_BASE="https://www.modelscope.cn/models/${REPO}/resolve/master/MLX"
MS_API="https://www.modelscope.cn/api/v1/models/${REPO}/repo/files?Revision=master&Root=MLX"
HF_BASE="https://huggingface.co/${REPO}/resolve/main/MLX"

if [[ -t 1 ]]; then
    BOLD=$'\033[1m'; CYAN=$'\033[1;36m'; RED=$'\033[1;31m'
    YELLOW=$'\033[1;33m'; GREEN=$'\033[1;32m'; DIM=$'\033[2m'; RESET=$'\033[0m'
else
    BOLD=""; CYAN=""; RED=""; YELLOW=""; GREEN=""; DIM=""; RESET=""
fi
step() { printf '\n%s━━ %s%s\n' "$CYAN" "$1" "$RESET"; }
ok()   { printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$1"; }
warn() { printf '  %s!%s %s\n' "$YELLOW" "$RESET" "$1" >&2; }
fail() { printf '\n%s错误%s：%s\n' "$RED" "$RESET" "$1" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
    case "$1" in
        --bundle)  BUNDLE="$2"; shift 2 ;;
        --source)  SOURCE="$2"; shift 2 ;;
        --proxy)   PROXY="$2"; shift 2 ;;
        --home)    SA3_HOME="$2"; shift 2 ;;
        -h|--help) sed -n '2,/^set -euo/p' "$0" | sed -e '$d' -e 's/^# \{0,1\}//'; exit 0 ;;
        *)         fail "未知参数：${1}（用 --help 查看用法）" ;;
    esac
done

MLX_DIR="${SA3_HOME}/optimized/mlx"
DEST="${MLX_DIR}/models/mlx"
[[ -d "$MLX_DIR" ]] || fail "找不到 ${MLX_DIR}。先跑 install_stable_audio.sh，或用 --home 指定位置。"
PY="${MLX_DIR}/.venv/bin/python"
[[ -x "$PY" ]] || fail "找不到虚拟环境 ${PY}。先跑完 install_stable_audio.sh 的第 6 步。"

# 每个 bundle 需要哪些文件（与上游 scripts/weights.py 的 DIT_BUNDLES + SHARED 一致）
case "$BUNDLE" in
    sm-music) FILES=(dit_sm-music_f16.npz same_s_decoder_f32.npz same_s_encoder_f32.npz t5gemma_f16.npz) ;;
    sm-sfx)   FILES=(dit_sm-sfx_f16.npz   same_s_decoder_f32.npz same_s_encoder_f32.npz t5gemma_f16.npz) ;;
    medium)   FILES=(dit_medium_f16.npz   same_l_decoder_f32.npz same_l_encoder_f32.npz t5gemma_f16.npz) ;;
    *) fail "未知权重包：${BUNDLE}（可选 sm-music / sm-sfx / medium）" ;;
esac

printf '\n%sStable Audio 3 权重下载%s\n' "$BOLD" "$RESET"
printf '%s  权重包：%s（%d 个文件）\n' "$DIM" "$BUNDLE" "${#FILES[@]}"
printf '  目标：  %s%s\n' "$DEST" "$RESET"

# ── 选源 ────────────────────────────────────────────────────────────────────
# 各测 4 MB。ModelScope 是境内 CDN 用直连，HF 在境外必须走代理。
speed_of() {
    local url="$1"; shift
    local raw
    raw="$(curl -sSL -m 25 -r 0-4000000 -o /dev/null \
           -w '%{speed_download} %{size_download}' "$@" "$url" 2>/dev/null)" || raw="0 0"
    awk -v r="$raw" 'BEGIN{split(r,a," "); printf "%d", (a[2]+0 > 500000) ? a[1]/1024 : 0}'
}

step "选择下载源"
PROBE_FILE="same_s_encoder_f32.npz"
if [[ "$SOURCE" == "auto" ]]; then
    printf '  测试魔搭 ModelScope（直连）……\n'
    MS_KB="$(speed_of "${MS_BASE}/${PROBE_FILE}" --noproxy '*')"
    printf '    %s KB/s\n' "$MS_KB"
    printf '  测试官方 HuggingFace（经代理 %s）……\n' "$PROXY"
    HF_KB="$(speed_of "${HF_BASE}/${PROBE_FILE}" -x "$PROXY")"
    printf '    %s KB/s\n' "$HF_KB"
    if [[ "$MS_KB" -eq 0 && "$HF_KB" -eq 0 ]]; then
        fail "两个源都下不动。检查网络与 ClashX，或用 --source 强制指定一个再试。"
    elif [[ "$MS_KB" -ge "$HF_KB" ]]; then
        SOURCE="modelscope"
    else
        SOURCE="hf"
    fi
fi

if [[ "$SOURCE" == "modelscope" ]]; then
    BASE="$MS_BASE"; CURL_NET=(--noproxy '*'); PICKED_KB="${MS_KB:-?}"
    ok "使用魔搭 ModelScope（阿里云境内 CDN，免登录）"
elif [[ "$SOURCE" == "hf" ]]; then
    BASE="$HF_BASE"; CURL_NET=(-x "$PROXY"); PICKED_KB="${HF_KB:-?}"
    ok "使用官方 HuggingFace（经代理 ${PROXY}）"
    # 有 token 就带上，能抬高匿名下载的 CDN 限额。
    [[ -n "${HF_TOKEN:-}" ]] && CURL_NET+=(-H "Authorization: Bearer ${HF_TOKEN}") \
        && ok "已附带 HF_TOKEN"
else
    fail "未知的 --source：${SOURCE}（可选 auto / modelscope / hf）"
fi

# ── 取权威文件大小，用于校验和跳过判断 ──────────────────────────────────────
step "获取文件清单"
SIZES_RAW="$(curl -sS -m 30 --noproxy '*' "$MS_API" 2>/dev/null)" || SIZES_RAW=""
declare -a EXPECT
for f in "${FILES[@]}"; do EXPECT+=("0"); done
if [[ -n "$SIZES_RAW" ]]; then
    IDX=0
    for f in "${FILES[@]}"; do
        SZ="$(printf '%s' "$SIZES_RAW" | "$PY" -c "
import json,sys
try:
    d=json.load(sys.stdin)
    for x in d.get('Data',{}).get('Files',[]):
        if x.get('Name')=='$f':
            print(x.get('Size',0)); break
    else: print(0)
except Exception: print(0)
" 2>/dev/null)" || SZ=0
        EXPECT[$IDX]="${SZ:-0}"
        IDX=$((IDX+1))
    done
    ok "已从魔搭 API 取到权威大小"
else
    warn "取不到文件清单，将跳过大小校验（仍可正常下载）。"
fi

# ── 逐个下载 ────────────────────────────────────────────────────────────────
mkdir -p "$DEST"
step "开始下载（支持断点续传，中断后重跑即可）"
TOTAL="${#FILES[@]}"
IDX=0
for f in "${FILES[@]}"; do
    IDX=$((IDX+1))
    WANT="${EXPECT[$((IDX-1))]}"
    OUT="${DEST}/${f}"

    # 已存在且大小对得上就跳过。注意 ensure_local 可能留下指向 HF 缓存的软链，
    # 断链的软链 exists() 为假但 is_symlink() 为真，会让上游误判 —— 这里一并清掉。
    if [[ -L "$OUT" && ! -e "$OUT" ]]; then
        warn "清理断链软链：${f}"
        rm -f "$OUT"
    fi
    if [[ -f "$OUT" && ! -L "$OUT" ]]; then
        HAVE="$(wc -c < "$OUT" | tr -d ' ')"
        if [[ "$WANT" == "0" || "$HAVE" == "$WANT" ]]; then
            ok "[${IDX}/${TOTAL}] ${f} 已存在，跳过（$(awk -v b="$HAVE" 'BEGIN{printf "%.0f", b/1048576}') MB）"
            continue
        fi
        warn "[${IDX}/${TOTAL}] ${f} 大小不符（本地 ${HAVE} / 应为 ${WANT}），继续续传"
    fi

    printf '\n  %s[%d/%d] %s%s' "$BOLD" "$IDX" "$TOTAL" "$f" "$RESET"
    [[ "$WANT" != "0" ]] && printf '  %s(%.0f MB)%s' "$DIM" "$(awk -v b="$WANT" 'BEGIN{print b/1048576}')" "$RESET"
    printf '\n'

    # -C - 断点续传；-f 让 4xx/5xx 变成真错误；--retry 应对代理抖动
    curl -fL -C - --retry 5 --retry-delay 3 --retry-all-errors --progress-bar \
         "${CURL_NET[@]}" "${BASE}/${f}" -o "$OUT" \
        || fail "下载 ${f} 失败。重跑本脚本会从断点继续；若反复失败，换 --source 试另一个源。"

    if [[ "$WANT" != "0" ]]; then
        HAVE="$(wc -c < "$OUT" | tr -d ' ')"
        [[ "$HAVE" == "$WANT" ]] || fail "${f} 下载不完整（${HAVE} / ${WANT}）。重跑本脚本续传。"
    fi
    ok "完成"
done

step "校验"
ALL_OK=1
IDX=0
for f in "${FILES[@]}"; do
    IDX=$((IDX+1))
    WANT="${EXPECT[$((IDX-1))]}"
    OUT="${DEST}/${f}"
    if [[ ! -f "$OUT" ]]; then
        warn "缺失：${f}"; ALL_OK=0; continue
    fi
    HAVE="$(wc -c < "$OUT" | tr -d ' ')"
    if [[ "$WANT" != "0" && "$HAVE" != "$WANT" ]]; then
        warn "大小不符：${f}（${HAVE} / ${WANT}）"; ALL_OK=0; continue
    fi
    # npz 是 zip 容器，头两字节必须是 PK —— 能挡住把 HTML 错误页当成权重存下来的情况
    MAGIC="$(head -c 2 "$OUT" | od -An -c | tr -d ' \n')"
    [[ "$MAGIC" == "PK" ]] || { warn "文件格式异常（不是 npz）：${f}"; ALL_OK=0; }
done
[[ "$ALL_OK" == "1" ]] || fail "校验未通过。删掉有问题的文件后重跑本脚本。"
ok "全部 ${TOTAL} 个文件校验通过"

printf '\n%s━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━%s\n' "$BOLD" "$RESET"
printf '  %s✓ 权重就绪%s（来源：%s，约 %s KB/s）\n\n' "$GREEN" "$RESET" "$SOURCE" "$PICKED_KB"
printf '  测试生成：\n'
printf '    cd "%s"\n' "$MLX_DIR"
printf '    ./sa3 --prompt "calm ocean waves, soft ambient pad" \\\n'
printf '          --dit %s --decoder %s --seconds 30 --out ~/Desktop/test.wav --play\n' \
    "$BUNDLE" "$([[ "$BUNDLE" == "medium" ]] && echo same-l || echo same-s)"
printf '%s━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━%s\n\n' "$BOLD" "$RESET"
