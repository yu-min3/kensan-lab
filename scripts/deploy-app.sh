#!/usr/bin/env bash
# アプリ 1発デプロイ（共通） — GitOps (Git → ArgoCD) を 1 コマンドに畳む。
# apps/kensan/deploy.sh を app 非依存に一般化したもの。
#
#   test → values.yaml tag bump → commit → multi-arch image build/push → push → PR (→ merge)
#   merge 後は ArgoCD(app-<app>) が main を auto-sync して反映する。
#
# 前提とする規約（新しいアプリはこの形に乗せるだけで deploy が手に入る）:
#   apps/<app>/Makefile                     — test / k8s-build TAG=... の 2 ターゲット
#   Argo CD が参照する values.yaml   — image.tag が唯一のバージョン記述
#   ghcr.io/yu-min3/<app>                   — image リポジトリ
#   ns app-<app> / deploy <app>             — 反映確認先
#
# 使い方:
#   scripts/deploy-app.sh konro                # 現タグから patch を +1 して出荷
#   scripts/deploy-app.sh konro v0.2.0         # バージョン明示
#   scripts/deploy-app.sh konro v0.2.0 --merge # PR を squash merge まで実行
#   PR_BODY_FILE=...: 実装変更を含む場合は .github/pull_request_template.md に沿った本文を指定
#   --yes: 確認プロンプトを省略（エージェント・CI 用）
#
# 前提: docker login ghcr.io 済 / gh CLI 認証済 / アプリのコード変更は commit 済（clean tree）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"      # scripts/
REPO_ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"

die() { echo "✗ $*" >&2; exit 1; }
step() { echo "▶ $*"; }

# --- args ---
APP="${1:-}"
[[ -n "$APP" && -d "$REPO_ROOT/apps/$APP" ]] || die "usage: deploy-app.sh <app> [vX.Y.Z] [--merge] [--yes]（apps/<app> が存在すること）"
shift

APP_DIR="$REPO_ROOT/apps/$APP"
# Follow the registered primary release while old and new layouts coexist.
VALUES="$(python3 "$SCRIPT_DIR/register-app.py" "$APP" --release-values)"
IMAGE="ghcr.io/yu-min3/$APP"

VERSION=""
AUTO_MERGE=false
ASSUME_YES=false
for a in "$@"; do
  case "$a" in
    --merge) AUTO_MERGE=true ;;
    --yes) ASSUME_YES=true ;;
    v[0-9]*) VERSION="$a" ;;
    *) die "usage: deploy-app.sh <app> [vX.Y.Z] [--merge] [--yes]" ;;
  esac
done

# --- preflight ---
if [[ -n ${PR_BODY_FILE:-} ]]; then
  [[ -f "$PR_BODY_FILE" && -r "$PR_BODY_FILE" && -s "$PR_BODY_FILE" ]] || die "PR 本文を読み込めません: $PR_BODY_FILE"
  PR_BODY=$(cat "$PR_BODY_FILE")
  for section in Why 概要 検証結果; do
    grep -qx "## $section" <<<"$PR_BODY" || die "PR 本文に ## $section が必要です"
  done
  "$SCRIPT_DIR/check-pr-mermaid.py" - <<<"$PR_BODY"
fi
command -v gh >/dev/null      || die "gh CLI が必要"
docker buildx version >/dev/null 2>&1 || die "docker buildx が必要"
[[ -f "$VALUES" ]]           || die "values.yaml が見つからない: $VALUES"
# 未追跡ファイルも含めて完全 clean を要求（untracked が image に入って git に無い不整合を防ぐ）
[[ -z "$(git -C "$REPO_ROOT" status --porcelain)" ]] \
  || die "working tree が dirty（未追跡含む）。アプリのコード変更を先に全て commit してから実行"

BRANCH="$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD)"
[[ $(grep -Ec '^[[:space:]]*tag:' "$VALUES") == 1 ]] || die "tag が一意ではありません"
CUR="$(grep -E '^[[:space:]]*tag:' "$VALUES" | head -1 | awk '{print $2}')"

# --- derive version (auto patch bump) ---
if [[ -z "$VERSION" ]]; then
  base="${CUR#v}"; IFS='.' read -r MA MI PA <<<"$base"
  [[ "$MA" =~ ^[0-9]+$ && "$MI" =~ ^[0-9]+$ && "$PA" =~ ^[0-9]+$ ]] \
    || die "現タグ '$CUR' から自動 bump 不可。バージョンを明示して: deploy-app.sh $APP vX.Y.Z"
  VERSION="v${MA}.${MI}.$((PA + 1))"
fi
[[ "$VERSION" == "$CUR" ]] && die "新バージョン($VERSION)が現タグと同じ"

echo "─────────────────────────────────────"
echo "  app    : $APP"
echo "  branch : $BRANCH"
echo "  image  : $IMAGE:$CUR  →  $IMAGE:$VERSION"
echo "  merge  : $AUTO_MERGE"
echo "─────────────────────────────────────"
if ! $ASSUME_YES; then
  read -r -p "この内容で出荷する？ [y/N] " ans
  [[ "$ans" == "y" || "$ans" == "Y" ]] || die "中止"
fi

# 1. tests
step "make test"
make -C "$APP_DIR" test

# 2. bump image.tag
step "bump values.yaml tag → $VERSION"
if command -v yq >/dev/null; then
  yq -i ".image.tag = \"$VERSION\"" "$VALUES"
else
  sed -i.bak -E "s|^([[:space:]]*tag:[[:space:]]*).*|\1$VERSION|" "$VALUES" && rm -f "$VALUES.bak"
fi
grep -qE "tag:[[:space:]]*$VERSION" "$VALUES" || die "tag の書き換えに失敗"

# 3. commit tag bump (working tree は clean だったので values.yaml の 1 ファイルだけ)
step "git commit"
git -C "$REPO_ROOT" add "$VALUES"
git -C "$REPO_ROOT" commit -m "deploy($APP): $VERSION"

# 4. build + push multi-arch (commit 後 = working tree が HEAD と一致した状態で)
step "build & push $IMAGE:$VERSION (linux/amd64,arm64)"
make -C "$APP_DIR" k8s-build TAG="$VERSION"

# 5. push + PR
step "git push + PR"
git -C "$REPO_ROOT" push -u origin "$BRANCH"
if [[ -z ${PR_BODY_FILE:-} ]]; then
  # タグ更新用の簡易本文。実装を含む出荷は PR_BODY_FILE で背景と検証を補う。
  PR_BODY=$(cat <<EOF
## Why

$APP の新しいイメージを本番に反映するため、Argo CD が参照するタグを更新する。

## 概要

| 対象 | Before | After |
| --- | --- | --- |
| $APP の image.tag | $CUR | $VERSION |

## 検証結果

- apps/$APP で make test が成功した。
- values.yaml のタグが $VERSION と一致し、make k8s-build TAG=$VERSION が成功した。
- 本番での起動はマージ前のため未確認。
EOF
  )
fi
if PR_URL=$(gh pr create --base main --head "$BRANCH" --title "deploy($APP): $VERSION" --body-file - <<<"$PR_BODY"); then
  echo "$PR_URL"
else
  # 別の親ブランチを持つ積み上げ PR は出荷対象にしない。
  PR_URL=$(gh pr view "$BRANCH" --json state,baseRefName,isCrossRepository,url \
    --jq 'select(.state == "OPEN" and .baseRefName == "main" and .isCrossRepository == false) | .url') \
    || die "PR 作成に失敗"
  [[ -n "$PR_URL" ]] || die "main 向けの既存 PR を確認できません"
  if $AUTO_MERGE || [[ -n ${PR_BODY_FILE:-} ]]; then
    existing=$(gh pr view "$PR_URL" --json body --jq .body) || die "既存 PR の本文を確認できません"
    [[ "$existing" == "$PR_BODY" ]] || die "既存 PR の本文が異なるため、上書きもマージもせず停止しました。内容を確認してください"
  fi
  echo "  (既存 PR の本文は維持) $PR_URL"
fi

if [[ -n ${PR_BODY_FILE:-} ]]; then
  "$SCRIPT_DIR/check-pr-mermaid.py" - --pr "$PR_URL" <<<"$PR_BODY"
fi

# 6. merge (optional) → ArgoCD auto-sync
if $AUTO_MERGE; then
  step "gh pr merge --squash"
  gh pr merge "${PR_URL:?PR URL が必要です}" --match-head-commit "$(git -C "$REPO_ROOT" rev-parse HEAD)" --squash --delete-branch=false
  echo "✓ merge 完了。ArgoCD(app-$APP) が main を sync して反映します"
  echo "  確認: kubectl -n app-$APP rollout status deploy/$APP"
else
  echo "✓ PR 作成済み。レビュー → merge で ArgoCD が自動反映"
fi
