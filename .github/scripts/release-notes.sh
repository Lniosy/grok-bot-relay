#!/usr/bin/env bash
# 用上一个 tag 之后的提交生成 Release 说明，略过 chore/ci/docs/test。用法：release-notes.sh v0.5.3 owner/repo
set -euo pipefail
tag="$1"
repo="$2"
prev="$(git describe --tags --abbrev=0 --exclude "$tag" HEAD 2>/dev/null || true)"

echo '## 更新内容'
echo
git log --no-merges --reverse --invert-grep -E --grep='^(chore|ci|docs|test)(\([^)]*\))?:' \
  --format='### %s%n%n%b' "${prev:+$prev..}HEAD" \
  | sed -E '/^(Co-Authored-By|Signed-off-by):/Id' \
  | cat -s
if [ -n "$prev" ]; then
  echo
  echo "**完整改动**：https://github.com/$repo/compare/$prev...$tag"
fi
