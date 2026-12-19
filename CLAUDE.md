# CLAUDE.md

## Repository Overview

**kensan-lab** — Kubernetes GitOps platform for bare-metal multi-arch cluster. Owned by Platform Engineers (PE); App Developers (AD) deploy via Backstage.

- **What this is / tech stack / hardware**: [`README.md`](./README.md)
- **Directory layout conventions (Pattern A/B)**: [`kubernetes/README.md`](./kubernetes/README.md)
- **Doc-layout discipline (where to find / write docs)**: [`docs/reference/doc-layout.md`](./docs/reference/doc-layout.md) — SoT map + the human/AI two-output model

## Mandatory Constraints

1. **GitOps only**: ALL infrastructure changes via Git → Argo CD. No direct `kubectl apply`（例外: push 前の動作確認の一時適用のみ。→ `.claude/rules/gitops-workflow.md` Verification Exception）.
2. **Container runtime**: Default は Docker (`docker buildx` で multi-arch build)。`backstage/Makefile` の `CONTAINER_RUNTIME ?= docker` パターンで Podman 切替も可。
3. **No rendered manifests**: Argo CD renders Helm charts natively. Never commit `helm template` output.
4. **Secrets**: dynamic creds via Vault + External Secrets; bootstrap creds via Sealed Secrets. Raw secrets in `temp/` only — commit only sealed/encrypted YAMLs.
5. **No .env commits**: Sensitive tokens stay out of Git.

## 開発と PR 作成の必須手順

1. **着手時**に [PR テンプレート](.github/pull_request_template.md) と [共同作業規約](.claude/rules/collaboration.md) を読む。解消する問題と、結果を何で確かめるかを決める。
2. **実装中**に、目的から理由を推測しにくい差分の背景と、検証で観測した結果を記録する。
3. **PR 作成・更新前**にベースブランチとの全差分を確認し、テンプレートに沿って日本語で本文を作る。Mermaid は[共同作業規約](.claude/rules/collaboration.md)に沿って提出前と提出後に描画検査する。CLI・API・自動デプロイ経由でも同じ手順を使う。
4. **提出後とレビュー時**に実際の PR 本文を読み、Why・概要・検証結果と差分が対応しているか確認する。マージには独立レビューとユーザーの指示が必要。

## Quick Reference

```bash
kubectl get nodes                          # Cluster health
kubectl get applications -n argocd         # GitOps status
kubectl get gateway -A                     # Gateways
kubectl get certificate -A                 # Certificates
kubectl get pods -A --field-selector=status.phase!=Running,status.phase!=Succeeded
```

Backstage: `cd backstage && make {install,dev,all TAG=...}`

## Skills (Slash Commands)

| Command | Purpose |
|---------|---------|
| `/sealed-secret <name> <ns>` | Create and seal a new secret |
| `/helm-upgrade <component> <ver>` | Upgrade Helm chart version |
| `/helm-outdated` | 全 chart の鮮度一括チェック（/helm-upgrade の前段） |
| `/new-component <category> <name>` | Scaffold new infra component |
| `/longhorn-health` | Longhorn volume / R2 バックアップ鮮度の一括診断 |
| `/cluster-status` | Quick cluster health check |
| `/troubleshoot <component>` | Diagnose component issues |
| `/cert-check` | Certificate health & expiry check |
| `/secret-health` | Secret 4 方式（Vault/ESO/SealedSecret）の一括健全性チェック |
| `/argocd-sync [app]` | Check sync status & drift |
| `/codex <依頼>` | OpenAI Codex へ委譲（レビュー・セカンドオピニオン・別解生成） |

## Domain Rules (`.claude/rules/`)

| Rule File | Scope |
|-----------|-------|
| `gitops-workflow.md` | GitOps principles, deploy order, container runtime |
| `helm-multisource.md` | 3-file pattern details |
| `kubernetes-cluster.md` | Node topology, scheduling, storage |
| `network-ingress.md` | Cilium, Gateways, edge, certs |
| `security-secrets.md` | Vault + ESO, Sealed Secrets, Reloader, cert-manager, GHCR |
| `environment-separation.md` | PE/AD roles, multi-repo, namespaces (ADR-006) |
| `design-system.md` | Whetstone UI tokens/components — 全 app の UI を書く前に読む |
| `collaboration.md` | PR 運用（独断マージ禁止・本文規約・長さの目安。テンプレは `.github/pull_request_template.md`）、設計/状況報告は HTML 図示、script 出力 |

## Review Guidelines（エージェントレビュー観点）

レビューエージェント（Claude `/code-review`、Codex `codex exec review` — 後者は `AGENTS.md` symlink 経由で本ファイルを読む）は以下の優先度で指摘する:

- **P0 (block)**: 生 secret の commit（`temp/*-raw.yaml`・`.env`・token / credential 平文）/ rendered Helm manifest（`helm template` 出力）の commit / GitOps バイパス（`kubectl apply` 前提の変更）
- **P1 (warn)**: single-arch image 指定（multi-arch manifest list 必須）/ chart version を Application CR の `targetRevision` 以外で管理 / 新規 PVC で `longhorn` 以外の storageClass 指定（local-path は全廃済み）/ stateful データを持つリソース（PVC・StorageClass・RecurringJob 等、prune でデータ消失・再作成不能になるもの）への `Prune=false` annotation 漏れ / 破壊的になりうる変更（Application・ApplicationSet の rename / namespace・PVC・StorageClass / Gateway の host 追加削除）で影響範囲や Git だけで復旧できない場合の対応が PR 本文から判断できない
- **P2 (info)**: doc-layout 規約違反 / namespace 命名（`app-{name}`）違反 / HTTPRoute の `parentRefs` と Gateway の不整合

### テストが対象より高機能になっていないか（2026-08-10 追加）

**テストが検証対象より都合よく作られていると、欠陥が見えなくなる。** 同じ形で 2 回続けて見逃したので観点として立てる:

| 実例 | どう隠れたか |
|---|---|
| `uv.lock` がサービス名に束縛（#482） | CI が lockfile を生成したときと**同じ名前**を使っていた。別名なら `Missing workspace member` で落ちる |
| `fetch:template` はパスを置換しない（#483） | CI が**パスを rename していた**。実物はしないので、生成物にプレースホルダが残る |

レビュー時に確認する:

- **テストが使う固定値は、対象が生成したものと同じではないか。** 名前・ID・パスを検証対象の生成物から取っていたら、それは自己一致の確認でしかない
- **テスト側のヘルパが、対象の実装より多くのことをしていないか。** 前処理で整形・補完・rename していたら、実物が同じことをする保証があるか
- **その assert は、意図的に壊したときに落ちるか。** 落ちることを一度確認していない assert は、通っている理由が不明

## Domain & Network

- **ドメイン**: `yu-min3.com`（DNS 権威は AWS Route53。Cloudflare は Tunnel での edge 公開のみで DNS 権威ではない）
- **第 2 ドメイン**: `yu-mins.com`（Cloudflare Tunnel での外部公開用。`*.yu-mins.com` で argocd/grafana/prometheus/longhorn/backstage を edge 終端 TLS で公開）
- **LB IP range**: `192.168.0.240-249`
- **GitHub org**: `yu-min3`
- フォーク時は [`docs/getting-started/configuration.md`](./docs/getting-started/configuration.md) でドメイン等を置換

## User Preferences

- **コマンド出力**: `temp/` に `.sh` + 実行権限で書き出す（詳細: `.claude/rules/collaboration.md` の Script Output Rule が SoT）
- **worktree の配置**: 並行作業用 worktree は `/Users/yu/kensan-lab.worktrees/<topic>` に作る。承認が毎回必要になる `/private/tmp` は使わない
- **言語**: 日本語での対話を優先
- **コミット**: Conventional Commits 形式で簡潔に 1 文。1 行目 50 文字以内、本文・trailer 不要（diff を見ればわかる）
  - 例: `feat(policy): Kyverno 導入`
  - 例: `fix(argocd): overlay path bug 修正`
  - 例: `docs(adr): ADR-012 追加`
  - 例: `chore(helm): cilium 1.18.4 へ更新`
  - 例: `refactor(vault): values 整理`
