#!/usr/bin/env bash
# TJLoader 自托管部署接收端（在 部署服务器 上以受限 SSH key 的强制命令运行）。
#
# 安装与 authorized_keys 限制写法见 docs/version-deploy.md。设计要点：
# - CI 通过 ssh 把一个 tar 流写到 stdin（不传远程命令）；本脚本是该 key
#   唯一能执行的命令（authorized_keys 的 command= 强制指定）。
# - tar 内只允许两类普通文件：version.json 与 downloads/**。
#   绝对路径、..、符号链接、硬链接、设备文件一律拒绝，整包不落盘。
# - downloads 文件先落盘，version.json 最后原子替换（临时文件 + mv），
#   避免清单先于产物可见。
# - version.json 与现有清单合并：只更新传入的那一节，另一节保留；
#   且防回退（旧 stable 版本 / 旧 preview builtAt 不覆盖新的一节），
#   两个工作流并发部署、旧构建后完成时不会把清单写回去。
# - 每个 downloads 子目录重生成合并版 SHA256SUMS（覆盖该目录现存全部文件）。
#
# 环境变量（authorized_keys 的 command= 里可覆盖，缺省为线上目录）：
#   TJLOADER_DEPLOY_ROOT  站点根目录，缺省 /var/www/tjloader
set -euo pipefail

ROOT="${TJLOADER_DEPLOY_ROOT:-/var/www/tjloader}"
DOWNLOADS="$ROOT/downloads"
MANIFEST="$ROOT/version.json"

command -v python3 >/dev/null 2>&1 || { echo "receiver: 需要 python3" >&2; exit 1; }
[ -d "$ROOT" ] || { echo "receiver: 部署根目录不存在: $ROOT" >&2; exit 1; }
mkdir -p "$DOWNLOADS"

# 串行化并发部署（APK / IPA 两个工作流可能同时到达）。
exec 9>"$ROOT/.tjloader-deploy.lock"
if command -v flock >/dev/null 2>&1; then
  flock 9
fi

STAGE="$(mktemp -d "$ROOT/.deploy-stage.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

# stdin 先落盘，再校验目录、最后解包（stdin 只能读一次）。
cat > "$STAGE/payload.tar"
[ -s "$STAGE/payload.tar" ] || { echo "receiver: 未收到 tar 数据" >&2; exit 1; }

# 校验：只允许 version.json 与 downloads/** 普通文件/目录。
# tar -tvf 首列首字符为类型（- 普通文件、d 目录、l/h 链接等一律拒绝）。
tar -tvf "$STAGE/payload.tar" > "$STAGE/listing.txt" 2>/dev/null \
  || { echo "receiver: stdin 不是有效 tar 流" >&2; exit 1; }
python3 - "$STAGE/listing.txt" <<'PYEOF'
import re, sys

ok = True
for line in open(sys.argv[1], encoding="utf-8", errors="replace"):
    line = line.rstrip("\n")
    if not line:
        continue
    # GNU tar -tvf 格式: 权限 属主/属组 大小 日期 时间 路径 [-> 链接目标]
    m = re.match(r"^(\S+)\s+\S+\s+\d+\s+\S+\s+\S+\s+(.*)$", line)
    if not m:
        print(f"receiver: 无法解析 tar 条目: {line}", file=sys.stderr); ok = False; continue
    kind, path = m.group(1)[0], m.group(2)
    if " -> " in path or " link to " in path:
        print(f"receiver: 拒绝链接条目: {path}", file=sys.stderr); ok = False; continue
    norm = path[2:] if path.startswith("./") else path
    if norm.startswith("/") or ".." in norm.split("/"):
        print(f"receiver: 拒绝越界路径: {path}", file=sys.stderr); ok = False; continue
    if kind == "d":
        if norm.rstrip("/") not in ("downloads",) and not norm.startswith("downloads/"):
            print(f"receiver: 拒绝目录: {path}", file=sys.stderr); ok = False
        continue
    if kind != "-":
        print(f"receiver: 拒绝非普通文件 ({kind}): {path}", file=sys.stderr); ok = False; continue
    if norm != "version.json" and not norm.startswith("downloads/"):
        print(f"receiver: 拒绝路径: {path}", file=sys.stderr); ok = False
sys.exit(0 if ok else 1)
PYEOF

mkdir -p "$STAGE/extract"
tar -xf "$STAGE/payload.tar" -C "$STAGE/extract" --no-same-owner --no-same-permissions

# 1) downloads 文件先落盘（逐个临时文件 + mv，权限 644，目录 755）。
if [ -d "$STAGE/extract/downloads" ]; then
  (cd "$STAGE/extract/downloads" && find . -type f -print0) | while IFS= read -r -d '' rel; do
    rel="${rel#./}"
    dest="$DOWNLOADS/$rel"
    mkdir -p "$(dirname "$dest")"
    tmp="$(mktemp "$(dirname "$dest")/.upload.XXXXXX")"
    cp "$STAGE/extract/downloads/$rel" "$tmp"
    chmod 644 "$tmp"
    mv "$tmp" "$dest"
    echo "receiver: 已部署 downloads/$rel"
  done
  # 每个子目录重生成合并版 SHA256SUMS（两个工作流先后部署时始终完整）。
  for dir in "$DOWNLOADS"/*/; do
    [ -d "$dir" ] || continue
    (cd "$dir" && find . -maxdepth 1 -type f ! -name 'SHA256SUMS' ! -name '.SHA256SUMS.tmp' ! -name 'SHA256SUMS-*.txt' -print0 \
      | sort -z | xargs -0 -r sha256sum -- > .SHA256SUMS.tmp \
      && sed -i 's|  \./|  |' .SHA256SUMS.tmp \
      && chmod 644 .SHA256SUMS.tmp && mv .SHA256SUMS.tmp SHA256SUMS)
  done
fi

# 2) version.json 最后合并并原子替换。
if [ -f "$STAGE/extract/version.json" ]; then
  python3 - "$STAGE/extract/version.json" "$MANIFEST" <<'PYEOF'
import json, os, sys, tempfile

incoming_path, manifest_path = sys.argv[1], sys.argv[2]
with open(incoming_path, encoding="utf-8") as f:
    incoming = json.load(f)

existing = {}
if os.path.isfile(manifest_path):
    try:
        with open(manifest_path, encoding="utf-8") as f:
            existing = json.load(f)
    except Exception:
        existing = {}

def ver_key(v):
    try:
        return tuple(int(x) for x in str(v).lstrip("v").split("."))
    except Exception:
        return (0,)

merged = dict(existing) if isinstance(existing, dict) else {}
for channel in ("stable", "preview"):
    new = incoming.get(channel)
    old = merged.get(channel)
    if not isinstance(new, dict):
        continue  # 传入为 null/缺失：保留现有节（撤回版本请人工改服务器清单）
    if isinstance(old, dict):
        if channel == "stable" and ver_key(new.get("version")) < ver_key(old.get("version")):
            print("receiver: stable 一节防回退，保留现有较新版本", file=sys.stderr)
            continue
        if channel == "preview" and str(new.get("builtAt", "")) < str(old.get("builtAt", "")):
            print("receiver: preview 一节防回退，保留现有较新构建", file=sys.stderr)
            continue
    merged[channel] = new
merged.setdefault("stable", None)
merged.setdefault("preview", None)

fd, tmp = tempfile.mkstemp(dir=os.path.dirname(manifest_path), prefix=".version.json.")
with os.fdopen(fd, "w", encoding="utf-8") as f:
    json.dump(merged, f, ensure_ascii=False, indent=2)
    f.write("\n")
os.chmod(tmp, 0o644)
os.replace(tmp, manifest_path)
print("receiver: version.json 已合并更新")
PYEOF
fi

echo "receiver: 部署完成"
