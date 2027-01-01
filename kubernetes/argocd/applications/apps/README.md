# Register an application

The platform reviews one Argo CD Application per app. Its sources connect the
shared chart to app-owned values and
optional raw resources. Keep workload configuration in the app.

| App location | Values | Registration |
|---|---|---|
| External repository | `deploy/values.yaml` | [Backstage scaffold](../../../../backstage/templates/fastapi-template/skeleton/.backstage/kubernetes/argocd/applications/apps/APPDIR/app.yaml) |
| New in-repo app | `apps/<name>/deploy/values.yaml` | [web-app](../../../../charts/web-app/README.md) with release `app-<name>` |
| Existing legacy releases | See each Application's valueFiles | Migrate separately, preserving release names, shared namespaces and extra sources |

## In-repo example

For a web-app registration, add `apps/<name>/deploy/resources/` only when extra manifests are needed. Remove the directory with its last manifest and regenerate the Application.
For [web-app](../../../../charts/web-app/README.md), set `team` on the namespace owner. Only one release should create a shared namespace. Keep existing standalone namespaces with their current owner.
For a new registration, create the target directory and run from the repository root:

```sh
python3 scripts/register-app.py ai > kubernetes/argocd/applications/apps/app-ai/app.yaml
python3 scripts/register-app.py --check
python3 scripts/render-apps.py
```

Review the diff before committing. CI checks all apps with `apps/*/deploy/values.yaml`.
Regenerate when adding or removing the resources directory or changing the
scaffold. Routine image and configuration changes only touch app-owned files.
Manifest CI compares the PR base and merge checkout by release and resource identity. The job summary lists additions, changes and removals without displaying values. Run `python3 scripts/render-apps.py --base /path/to/base-checkout` locally. External values and raw manifests are outside this comparison.

Edge login and access to protected backends require separate platform approval.

### 段階移行

このリポジトリの登録コマンドは web-app を使う。既存ヘッダーの `--web` も引き続き読み取れる。外部向け Backstage 雛形と kind のデモは [app-base](../../../../charts/app-base/README.md) を使う。
新しい values を用意し、生成結果をレビューしてから app.yaml を更新する。

- 登録例は `python3 scripts/register-app.py demo`。
- Release 名が app- 接頭辞なしで自動削除を止めている場合は `--short-release --manual-prune` を追加する。
- 同じ Namespace に別の配備がある場合は `--companion reader` で values-reader.yaml を明示する。Namespace の所有者は本体だけにする。

生成コマンドは先頭行に記録する。`--check` はその引数で再生成して比較する。
出荷スクリプトは Python 3 と PyYAML を使う。`python3 scripts/register-app.py demo --release-values` で対象を確認する。出荷対象は主リリースの image.tag が vX.Y.Z の場合に限る。

出荷時は `--image-tag` で現在値を取得し、テスト後に `--update-tag CURRENT NEW` で同じ値か確認してから書き換える。YAML の image.tag のみを対象にするため、インライン形式、引用符、コメントを維持できる。重複定義、digest 指定、ほかの値も変わるアンカーは拒否する。
