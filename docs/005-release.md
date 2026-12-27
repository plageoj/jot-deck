# リリース戦略

GitHub Releases で配信し、Tauri updater で更新する。Production と Preview の 2 チャンネルを**別アプリ**として並行配信する。

## チャンネル設計

| 項目 | Production | Preview |
|---|---|---|
| identifier | `com.jot-deck.app` | `com.jot-deck.app.preview` |
| トリガ | `v*.*.*` タグの push | `main` への push（docs / Markdown のみの変更を除く） |
| GitHub Release | 通常の release | 固定タグ `preview` の prerelease を上書き |
| updater マニフェスト | `latest.json` | `latest-preview.json` |
| バージョン | `1.2.3` | `1.2.3-<n>` |

Preview の差分は `packages/app/src-tauri/tauri.conf.preview.json` で上書きする。

### 別アプリとして分ける理由

* データディレクトリが分かれ、Preview で破壊的なマイグレーションを試しても Production のデータが壊れない。両方を同時に使える。
* 引き換えに、チャンネル間の乗り換えは手動インストールになり、データも自動では移行しない。local-first のアプリでは安全性を優先する。
* 本体とサイドカーのファイル名もチャンネルごとに変える。Linux の `.deb` は両方とも `/usr/bin` に置くため、同名だと後からのインストールが拒否される。

---

## ビルドと公開

`.github/workflows/release-production.yml` と `release-preview.yml` が行う。

1. 3 プラットフォームを並列にビルドし、それぞれ専用の draft リリース（staging）へ出力する。同じリリースへ並列に書くと、updater マニフェストが競合するため。
2. `assemble` ジョブがマニフェストを 1 本にまとめ、公開先のリリースへ移す。

**1 プラットフォームでも失敗したら公開しない。** Preview は直近の完全なビルドを配信し続ける。

Preview のビルドが一部だけ失敗したときは、その実行の「Re-run failed jobs」で失敗したプラットフォームだけをやり直せる。成功した分の staging は公開が済むまで残す。その間に別の実行が staging を置き換えていたら、版の混ざったものを公開しないよう `assemble` が失敗するので、最新の実行をやり直す。

### バンドル

| OS | フォーマット |
|---|---|
| Windows | `.msi` |
| macOS | `.dmg` + `.app.tar.gz`（universal） |
| Linux | `.AppImage` / `.deb` / `.rpm`（Preview は `.rpm` なし） |

---

## バージョニング

* Production は Semantic Versioning に従う。タグの値をビルド時に各ファイルへ書き込むため、事前のバージョン更新コミットは要らない。
* Preview の `<n>` は、`packages/app/preview-base-version.txt` の最終更新からのコミット数。`1.2.3` は次の Production の予定バージョンを示す。Windows MSI の制約で、`<n>` は 65535 以下の数字だけにする。
* 基準バージョンを上げるときは `node scripts/sync-version.mjs <new-version>` を実行してコミットする。

---

## アップデート

* **ユーザーの承認後に更新する。** 編集中のカードを失わせないため、サイレント更新はしない。
* 起動時のチェックの失敗は通知しない。エラーをバナーに出すのは、ユーザーが始めたインストールが失敗したときだけにする。

### 署名鍵

```bash
pnpm tauri signer generate -w ~/.tauri/jot-deck-updater.key
```

公開鍵は `tauri.conf.json` の `plugins.updater.pubkey` に、秘密鍵とパスワードは GitHub Secrets の `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` に置く（両チャンネル共通）。**漏洩すると信頼チェーンが切れ、新しい鍵で全ユーザーに手動の再インストールを求めることになる。**

---

## 残っている作業

* 初回の `v*.*.*` タグでの動作確認（Production リリースはまだない）
* OS の code signing（Windows EV / Apple Developer ID）。導入するまで SmartScreen / Gatekeeper の警告を受容する
