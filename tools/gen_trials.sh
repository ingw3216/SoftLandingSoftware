#!/usr/bin/env bash
#
# Stable Audio 3 批量试听生成器 —— SoftLanding 项目
#
# 读取 tools/trials.tsv，逐行生成音频，同时写一份 manifest.csv 记录每条的完整参数
# （含 seed 与实际耗时），可直接作为论文 supplementary material 的生成参数表。
#
# 用法：
#   ./gen_trials.sh                       # 用默认的 tools/trials.tsv
#   ./gen_trials.sh --trials other.tsv
#   ./gen_trials.sh --out ~/Desktop/我的批次
#   ./gen_trials.sh --dit sm-sfx          # 换模型（记得先下对应权重）
#   ./gen_trials.sh --force               # 重算已存在的条目（默认跳过）
#
# 输出默认落在 ~/Desktop/sa3-trials/，不进项目目录，方便试听完直接删。
# 定稿后再手动把选中的文件复制到 app/public/audios/。
#
set -euo pipefail
[[ -n "${BASH_VERSION:-}" ]] || { echo "请用 bash 运行：bash $0" >&2; exit 1; }

_SELF="${BASH_SOURCE[0]}"
while [[ -L "$_SELF" ]]; do _SELF="$(readlink "$_SELF")"; done
TOOLS_DIR="$(cd -- "$(dirname -- "$_SELF")" && pwd)"

TRIALS="${TOOLS_DIR}/trials.tsv"
OUTDIR="${HOME}/Desktop/sa3-trials"
SA3_HOME="${HOME}/Tools/stable-audio-3"
DIT="sm-music"
DECODER=""
FORCE=0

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
        --trials)  TRIALS="$2"; shift 2 ;;
        --out)     OUTDIR="$2"; shift 2 ;;
        --home)    SA3_HOME="$2"; shift 2 ;;
        --dit)     DIT="$2"; shift 2 ;;
        --decoder) DECODER="$2"; shift 2 ;;
        --force)   FORCE=1; shift ;;
        -h|--help) sed -n '2,/^set -euo/p' "$0" | sed -e '$d' -e 's/^# \{0,1\}//'; exit 0 ;;
        *)         fail "未知参数：${1}（用 --help 查看用法）" ;;
    esac
done

[[ -z "$DECODER" ]] && { [[ "$DIT" == "medium" ]] && DECODER="same-l" || DECODER="same-s"; }

MLX_DIR="${SA3_HOME}/optimized/mlx"
SA3_BIN="${MLX_DIR}/sa3"
[[ -x "$SA3_BIN" ]] || fail "找不到 ${SA3_BIN}。先跑 install_stable_audio.sh。"
[[ -f "$TRIALS" ]] || fail "找不到试验表 ${TRIALS}。"

mkdir -p "$OUTDIR"
MANIFEST="${OUTDIR}/manifest.csv"
if [[ ! -f "$MANIFEST" ]]; then
    printf 'id,dit,decoder,seconds,steps,cfg,seed,wall_seconds,prompt,negative_prompt\n' > "$MANIFEST"
fi

# CSV 字段转义：把内部双引号翻倍，整体用双引号包起来
csv_q() { printf '"%s"' "${1//\"/\"\"}"; }

printf '\n%sStable Audio 3 批量试听%s\n' "$BOLD" "$RESET"
printf '%s  试验表：%s\n' "$DIM" "$TRIALS"
printf '  输出：  %s\n' "$OUTDIR"
printf '  模型：  %s / %s%s\n' "$DIT" "$DECODER" "$RESET"

# 先数一下有多少行要跑
TOTAL="$(grep -cve '^[[:space:]]*#' -e '^[[:space:]]*$' "$TRIALS" || true)"
[[ "${TOTAL:-0}" -gt 0 ]] || fail "试验表里没有有效行（非注释、非空）。检查一下 ${TRIALS}。"

step "共 ${TOTAL} 条，开始生成"
IDX=0
DONE=0
SKIP=0
# IFS 只设 tab，保证提示词里的空格不被切开；-r 防止反斜杠被吃掉
while IFS=$'\t' read -r ID PROMPT NEG SECONDS_ STEPS CFG SEED || [[ -n "${ID:-}" ]]; do
    # 跳过注释与空行
    [[ -z "${ID// /}" ]] && continue
    case "$ID" in \#*) continue ;; esac

    IDX=$((IDX+1))
    if [[ -z "${SEED:-}" ]]; then
        warn "[${IDX}] ${ID} 字段不足（需要 7 列且用 Tab 分隔），跳过"
        continue
    fi

    OUT="${OUTDIR}/${ID}.wav"
    if [[ -f "$OUT" && $FORCE -eq 0 ]]; then
        ok "[${IDX}/${TOTAL}] ${ID} 已存在，跳过（--force 可重算）"
        SKIP=$((SKIP+1))
        continue
    fi

    printf '\n  %s[%d/%d] %s%s  %s%ss · %s步 · cfg %s · seed %s%s\n' \
        "$BOLD" "$IDX" "$TOTAL" "$ID" "$RESET" "$DIM" "$SECONDS_" "$STEPS" "$CFG" "$SEED" "$RESET"
    printf '    %s%s%s\n' "$DIM" "$PROMPT" "$RESET"

    ARGS=(--prompt "$PROMPT" --dit "$DIT" --decoder "$DECODER"
          --seconds "$SECONDS_" --steps "$STEPS" --cfg "$CFG" --seed "$SEED" --out "$OUT")
    # negative 写成 - 表示不用
    [[ -n "${NEG:-}" && "$NEG" != "-" ]] && ARGS+=(--negative-prompt "$NEG")

    T0="$(date +%s)"
    if "$SA3_BIN" "${ARGS[@]}" >/dev/null 2>&1; then
        T1="$(date +%s)"
        WALL=$((T1-T0))
        if [[ -s "$OUT" ]]; then
            ok "完成（${WALL}s，$(du -h "$OUT" | cut -f1)）"
            {
                printf '%s,%s,%s,%s,%s,%s,%s,%s,' \
                    "$ID" "$DIT" "$DECODER" "$SECONDS_" "$STEPS" "$CFG" "$SEED" "$WALL"
                csv_q "$PROMPT"; printf ','
                csv_q "${NEG:-}"; printf '\n'
            } >> "$MANIFEST"
            DONE=$((DONE+1))
        else
            warn "命令成功但没产出文件，跳过记录"
        fi
    else
        warn "生成失败：${ID}。单独重试看报错：
    \"$SA3_BIN\" --prompt \"$PROMPT\" --dit $DIT --decoder $DECODER --seconds $SECONDS_ --steps $STEPS --cfg $CFG --seed $SEED --out \"$OUT\""
    fi
done < "$TRIALS"

step "完成"
ok "新生成 ${DONE} 条，跳过 ${SKIP} 条"
ok "参数记录：${MANIFEST}"

printf '\n%s━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━%s\n' "$BOLD" "$RESET"
printf '  %s试听：%s\n' "$BOLD" "$RESET"
printf '    open "%s"          # 在访达里打开，空格键快速预览\n' "$OUTDIR"
printf '    afplay "%s/A1-nature.wav"   # 命令行单条播放\n' "$OUTDIR"
printf '\n  %s满意的复制进音频库：%s\n' "$BOLD" "$RESET"
printf '    cp "%s/A2-drone.wav" <项目>/app/public/audios/gen_drone.wav\n' "$OUTDIR"
printf '%s━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━%s\n\n' "$BOLD" "$RESET"
