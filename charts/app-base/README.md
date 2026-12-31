---
type: note
title: app-base
status: active
tags: [platform, helm]
created: 2026-10-10
updated: 2026-10-10
---

# app-base

kensan-lab platform が application に提供する汎用デプロイ chart。
「**PE が chart を提供し、app は values だけで利用する**」パターン（`vault-database-engine` と同型）を app 向けに一般化したもの。app は repo にマニフェストを抱えず、image とドメインなど必要な値だけを渡す。

## 目的

この chart が生成するのは `Deployment` / `Service` / `ServiceAccount` と、任意で `HTTPRoute`（+ oauth2 用）/ `PVC` / `ghcr pull secret`（ExternalSecret）/ `Namespace` / `ServiceMonitor` / `NetworkPolicy` / OTel 配線。最大の役割は **secure default の提供**。緩めない運用とする既定を chart に焼き込んでいる（values で機械的には上書き可能。機械強制は Kyverno 層が担う）:

- `runAsNonRoot: true`、`allowPrivilegeEscalation: false`
- `readOnlyRootFilesystem: true`
- `capabilities.drop: ["ALL"]`
- `seccompProfile.type: RuntimeDefault`（pod / container 両方）
- Pod レベルの `fsGroup: 65532`（PVC を nonroot コンテナが書けるように）

これらは PSA `restricted` 準拠であり、緩めたくなったら values で上書きするのではなく Kyverno exception の議論に回す方針（`values.yaml` のコメント参照）。

## 使い方

ArgoCD の **multi-source** で参照する。chart 本体（このディレクトリ）を source 1、app 固有の `values.yaml` を `$values` ref で渡す。実例は `kubernetes/argocd/applications/apps/app-kensan/app.yaml`（CR）と `kubernetes/apps/app-kensan/values.yaml`（values）— **app-base の最初の消費者**。

```yaml
sources:
  - repoURL: https://github.com/yu-min3/kensan-lab
    targetRevision: main
    path: charts/app-base
    helm:
      releaseName: app-<name>
      valueFiles:
        - $values/kubernetes/apps/app-<name>/values.yaml
  - repoURL: https://github.com/yu-min3/kensan-lab
    targetRevision: main
    ref: values
```

## アプリの通信制御

本番の Backstage 雛形では新規アプリに `networkPolicy.enabled` と `serviceMonitor.enabled` を設定する。
Explore は ServiceMonitor を維持し、NetworkPolicy は生成しない。既存リリースはどちらも既定で無効。対象は同じリリースの name と instance が一致する Pod。
Namespace（wave -2）、ポリシー（-1）、Deployment の順に同期する。

| 入力 | 生成する許可 |
|---|---|
| `httproute.enabled` | gateway-prod の Pod から ports.http への受信。非公開なら生成しない |
| `serviceMonitor.enabled` | ServiceMonitor で /metrics を収集。NetworkPolicy が有効なら監視 Pod から同じ HTTP ポートへの受信も許可。パスの制限はない |
| `networkPolicy.dns` | kube-dns への UDP と TCP 53。既定は有効。共通の送信制御で OTel または agentgateway を使う場合は必須 |
| `otel.enabled` | 選択した Collector だけに OTLP/HTTP を送信 |
| `networkPolicy.agentgateway` | ai-router のアプリ用リスナーへの送信。受信側の許可と認証は別に必要 |

[接続先の定義](files/network-peers.yaml) はチャートで管理する。OTel は共有の `platform` が既定。
[Playground](../../apps/ai/deploy/values.yaml) は `llmops` を選ぶ。トレース専用のため `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` に /v1/traces 付きの URL を渡す。共有側は `OTEL_EXPORTER_OTLP_ENDPOINT` にベース URL を渡す。

受信か送信をアプリ側で管理する場合は `networkPolicy.ingress` または `networkPolicy.egress` を false にする。
**false の方向は制限しない。** 管理対象の方向に許可ルールがなければその方向を隔離する。
別の Gateway や任意の `otel.endpoint` を使う場合は該当方向をアプリ側で管理する。
外部 Web、LAN、固有ドメイン等にはアプリの resources/ で追加ルールを定義する。
複数のポリシーの許可は合算される。追加ルールで既存の許可を狭めることはできない。

## App専用namespaceの生成

新規App専用namespaceは `namespace.create: true` でchartから生成できる。既定はfalseのため、既存Appはそのまま使える。Platformがenvironment/team/appのラベル値を指定する。

```yaml
namespace:
  create: true
  environment: production
  team: platform-engineering
  app: canary
```

namespace名はHelmのrelease namespace（Argo Applicationのdestination.namespace）を使う。`restricted`のラベル、Argoのsync-wave=-2、Prune=false、Helmのkeepを固定する。保持annotationは誤削除を減らす仕組みであり、管理者による手動削除を禁止するものではない。

既存raw Namespaceから移す場合は、同じPRでraw定義を除き、同じ名前・ラベル・保持annotationが描画されることとGitOpsの所有を確認する。二重定義のまま有効にしない。同じnamespaceにこのchartのreleaseを複数置く場合も、有効にするのは1つだけにする。observerの権限と資格はPlatform側の別管理を維持する。

他のrawマニフェストが必要なら3つ目のsourceとして足せる。

## データ用 PVC

| 使い方 | values | チャートの動作 |
|---|---|---|
| ステートレス | `pvc.enabled: false`（既定） | data 用 PVC を作成・マウントしない |
| 新規作成 | `pvc.enabled: true`、`pvc.create: true` | PVC を1件生成し、その claim を data としてマウント |
| 既存の領域を利用 | `pvc.enabled: true`、`pvc.create: false`、`pvc.name` に既存名 | 参照のみ。容量や削除保護は既存 PVC の定義が管理 |

生成する PVC には Namespace と同じ `Prune=false` と Helm の `keep` を付ける。
Git から定義を外しても自動 prune されず、Argo CD に差分が残り得る。
Application の削除時の保持、Namespace 自体の削除、手動削除、バックアップは別に扱う。

claim 名や `nameOverride` を変更してもデータは移らない。既存データを再利用するときは
同じ Namespace と claim 名を指定し、切替前後で PVC の UID と PV の対応を確認する。
既存の raw PVC を残したまま同名の PVC を生成しない。

## 主要 values

全項目と既定値は [`values.yaml`](./values.yaml) を参照。よく上書きするもの:

| key | 既定 | 説明 |
|-----|------|------|
| `image.repository` / `image.tag` | （必須） | 未指定だと render 時にエラー |
| `nameOverride` | Release 名 | リソース名の上書き |
| `env` | `[]` | `[{name, value}]` でそのまま container env に入る |
| `resources` | `{}` | requests / limits |
| `pvc.enabled` / `pvc.create` / `pvc.name` | `false` / `true` / `<nameOverride または Release 名>-data` | `create: false` + `name` で既存 claim に乗る |
| `otel.enabled` | `false` | OTLP endpoint / service name を env で配線（計装自体は app の責任） |
| `httproute.enabled` / `httproute.hostnames` | `false` / `[]` | Gateway API HTTPRoute（gateway: `gateway-prod` / `istio-system`） |
| `auth.gatewayOAuth2.enabled` | `false` | gateway 層 Keycloak SSO（ext_authz）。有効化には PE 側 3 点セットが別途必要（`values.yaml` 参照） |
| `ghcrPullSecret.enabled` | `false` | ns に ghcr pull secret を ExternalSecret で生成し SA に配線 |
| `reloader` | `true` | Secret/ConfigMap 更新時の自動 rollout（stakater/reloader） |
| `nodeSelector` / `affinity` | `{}` | スケジューリング制約（例: amd64 限定） |
| `initContainers` / `extraContainers` | `[]` | Pod spec にそのまま入る。securityContext は自動で付かないので各自で書く |
| `podAnnotations` / `podLabels` | `{}` | Pod template に付く。`podLabels` は selector に入らない |
| `httproute.filters` | `[]` | app へのルールに付く Gateway API の filters（例: Host を検査するアプリへ `URLRewrite` の hostname）。`/oauth2` のルートには付かない |

chart は Pod の設定項目を素直に出し、危ない設定（root・特権など）の禁止は namespace の Pod Security restricted に任せる。現在は PSA ラベル（`pod-security.kubernetes.io/enforce: restricted`）が拒否し、Kyverno の pss-restricted は Audit で並走している（ADR-012 の Phase 3 で Enforce へ昇格）。どちらも init・追加コンテナを含む全コンテナを検査する。chart に欄が無いことを禁止の代わりにしない。

## LAN DNSの自動登録

`httproute.enabled: true` の場合、PlatformのLAN DNSはHTTPRouteのhostnameとGatewayのIPから回答を自動生成する。`httproute.dns.enabled` は既定true。falseにすると通常・OAuth2の両RouteをDNS対象から除外する。AppはDNSサーバーの設定や権限を持たず、自分のvaluesだけを変更する。

本クラスタでは `app-{name}` namespaceが登録できるのは `{name}.app.yu-min3.com`、parentは `istio-system/gateway-prod`。既存kensan外部名だけ例外。別名・別GatewayはPlatformとの契約拡張が必要。DNSは配備完了を保証せず、TTL30秒のキャッシュがある。詳しくは[LAN DNS](../../kubernetes/network/lan-dns/README.md)を参照。
