# sense の HDD に Longhorn レプリカを置く

`longhorn-sense-disk` は手動同期の Argo CD Application。専用 ext4 の準備と検証を済ませてから、既存 Longhorn Node の `spec.disks.data-hdd` を管理する。チャート更新とディスク登録は別々に同期できる。

## ホストの準備

1. sense 上で `lsblk -o NAME,TYPE,SIZE,MODEL,FSTYPE,UUID,MOUNTPOINTS` と `findmnt --mountpoint /data` を照合する。対象は既存の SATA HDD。OS SSD、VM のディスク、別のファイルシステムが選ばれたら作業を止める。`/etc/fstab` の /data 行は確認した UUID を指定する。ディスクの再フォーマットは不要。
2. `lsblk -S -o NAME,VENDOR,MODEL,TRAN`、`multipath -ll` を確認する。sense の Longhorn v1 iSCSI は `IET / VIRTUAL-DISK` を使う。同じ識別子に意図的なマルチパスデバイスがある場合は、この例外の範囲を先に見直す。該当がなく、既存の Longhorn デバイスを multipath が確保していない場合に限り次を実行する。

   ```sh
   sudo install -m 0644 host/multipath-longhorn.conf /etc/multipath/conf.d/longhorn.conf
   sudo multipath -t
   sudo multipathd reconfigure
   ```

   実際の Longhorn iSCSI デバイスをひとつ指定し、`sudo multipath -d -v3 /dev/<デバイス>` の blacklist 判定を確認する。該当デバイスがまだない場合は試験 PVC の接続直後に確認する。既存マップを一括で解放すると VM や他サービスの I/O に影響しうる。Longhorn の `Multipathd` 条件はデーモン起動中には警告を返すため、デバイス単位で確認する。
3. このディレクトリで `sudo host/prepare.sh <確認済みのUUID>` を実行する。スクリプトは private mount namespace から OS ディスクを別名で参照し、HDD に隠れている OS 側の `/data/longhorn` に空の通常ファイルを作る。HDD が未マウントでも Longhorn はその下にレプリカのディレクトリを作れない。すでに OS 側にディレクトリや不明なファイルがあれば、内容を残して終了する。次に HDD 上の `/data/longhorn` と確認済み UUID の記録を作る。OS 再インストール時には kubelet を復帰させる前にこの工程を再実行する。
4. 既存の HDD マウントを取り外さずに、OS 側の保護と UUID を `prepare.sh` の再実行で確認する。実行するたびに専用マウント、ファイルシステム種別、書込み可否、OS と異なるデバイスを照合する。

## 登録とロールバック

Argo CD から `longhorn-sense-disk` の **全体を Sync** する。登録 Job の init container が sense で動き、ホスト側の UUID 記録、HDD 上の証跡、証跡を持つ実ブロックデバイスの3点を照合する。証跡を含むホストパスはすべて読み取り専用。検証が成功して初めて次のコンテナが ConfigMap 内のディスク1件を既存 Node にマージする。短命トークンの RBAC は longhorn-system の Longhorn Node `sense` の get/patch に限定している。選択同期は hook を実行しないので登録も行われない。失敗はこの Application に表示される。登録結果は Node CR に永続化される。手動変更との差を確認・再適用する場合も Application 全体を同期する。

```sh
kubectl -n longhorn-system get nodes.longhorn.io sense -o json |
  jq '.status.diskStatus["data-hdd"] | {diskUUID, diskPath, storageMaximum, storageAvailable, storageScheduled, conditions}'
```

`diskPath=/data/longhorn`、`Ready=True`、`Schedulable=True`、空でない `diskUUID` と HDD 相当の `storageMaximum` を確認する。予約は275 GiB。現在の予約上限50%を適用すると、約916 GiBのファイルシステムに割り当てられる容量は約320 GiB。空き容量25%の条件も別に適用される。

登録後は新規・再構築対象のレプリカがこの HDD を使える。既存ボリュームのコピー数はボリュームごとに別途設定する。処理中断時は Git 上の `data-hdd.allowScheduling` を false に変えて全体同期し、新規配置を止める。使用中のレプリカがあれば Longhorn の画面で退避を要求し、正常な別ディスクへの移動を確認する。全体同期は退避の要求を変更しない。Application や Node の削除は退避操作にならない。唯一の健全コピーが残る間はディスクを撤去しない。

## 試験用 RWO / RWX の引き継ぎ

以下は使い捨ての隔離環境または承認済みの保守時間帯で行う。対象は空の専用 namespace と専用 StorageClass。既存の同名リソースがあれば中止する。試験ファイルは Argo CD の同期対象外。実データの移行はこの試験の合格後に行う。

1. `kubectl create -f canary/claims.yaml`、`kubectl create -f canary/client.yaml -f canary/peer.yaml` を順に実行し、`kubectl -n longhorn-ha-test wait --for=condition=Ready pod/writer pod/peer --timeout=3m`。writer は m4neo に固定し RWO と RWX を使う。sense の peer は RWX だけを使う。
2. 下記で PVC ごとに「エンジンに接続された RW が2本」「物理コピーは m4neo と sense に1本ずつ」を確認する。Pod の配置、StorageClass のコピー数、単に healthy と表示されることだけでは合格にしない。

   ```sh
   for claim in rwo rwx; do
     pv=$(kubectl -n longhorn-ha-test get pvc "$claim" -o jsonpath='{.spec.volumeName}')
     vol=$(kubectl get pv "$pv" -o jsonpath='{.spec.csi.volumeHandle}')
     kubectl -n longhorn-system get volumes.longhorn.io "$vol" -o custom-columns='NAME:.metadata.name,STATE:.status.state,HEALTH:.status.robustness'
     kubectl -n longhorn-system get engines.longhorn.io -l longhornvolume="$vol" -o json |
       jq '.items[] | .status.replicaModeMap'
     kubectl -n longhorn-system get replicas.longhorn.io -l longhornvolume="$vol" -o custom-columns='REPLICA:.metadata.name,NODE:.spec.nodeID,DISK:.spec.diskPath,STATE:.status.currentState'
   done
   ```

3. `kubectl -n longhorn-ha-test exec writer -- sh -ec 'dd if=/dev/urandom of=/rwo/probe bs=65536 count=1 conv=fsync && dd if=/rwo/probe of=/rwx/probe bs=65536 count=1 conv=fsync && sha256sum /rwo/probe /rwx/probe'` を実行して期待するハッシュを記録する。peer 側で `kubectl -n longhorn-ha-test exec peer -- sha256sum /rwx/probe` の一致を確認する。
4. 計画切替は writer を通常削除し、Pod の終了と RWO volume の detached を確認する。`sed 's/kubernetes.io\/hostname: m4neo/kubernetes.io\/hostname: sense/' canary/client.yaml | kubectl create -f -` で sense に writer を再作成する。Ready 後に両ハッシュを再検証し、sense から新しいデータを書いて読み戻す。RWX も writer と peer の双方から相手の書込みが読めることを確認する。
5. 突発断・再構築は本番データを載せない試験クラスタで別途実施する。writer を m4neo に戻し、2本の RW と書込み済みハッシュを再確認してから試験ノードを停止する。RWX は先に `share-manager-<volumeHandle>` の配置を記録し、そのノードの停止を試す。生存ノードで最後の成功、最初の失敗、再び成功した読書きの時刻とハッシュを記録する。RWO の旧 writer は Node Unknown や SSH 不通だけでは停止を確認できない。電源断などで書き込み不能を独立に確認するまで強制削除・強制 detach を行わない。人手を要した場合はその所要時間も残す。
6. 試験ノードを戻し、2本の RW、別ホスト配置、ハッシュ一致、再書込みを確認する。通常時・縮退時・再構築中に同じ小さい同期書込みを繰り返して p95/p99 と復旧時間を比較し、既存の sense ホストサービスの CPU・メモリ・応答時間も確認する。用途の許容値を超えた場合は本番 PVC の移行を保留する。
7. 確認後は試験専用の `longhorn-ha-test` namespace を削除し、両 PV とテストボリュームの削除を確認してから同名 StorageClass を削除する。このクラスの reclaimPolicy は Delete であり、後片付けで試験データも削除される。
