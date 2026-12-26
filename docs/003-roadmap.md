# Jot Deck 開発ロードマップ

Phase 1–4（データ層、Tauri 統合、フロントエンド、MCP 読み取り面）は完了している。

| Phase | 内容 | 状態 |
|:---|:---|:---|
| **5** | Reporter 基盤 + MCP 書き込み面 | 一部完了 |
| **6** | Web デモ | アプリ側は完了 |
| **7** | チュートリアル | コアトラックは完了 |
| **8** | クラウド同期・アカウント・課金 | 未着手 |
| **9** | サードパーティ Reporter SDK | 未着手 |
| **10** | 全文検索（FTS5。MCP の `search_cards` は tool 面を変えずに実装を差し替える） | 未着手 |
| **11** | macOS / Linux の動作検証 | 未着手 |
| **12** | エクスポート | 未着手 |
| **13** | 他ユーザーへの共有 | 未着手 |
| **14** | Web 版（Web デモを置き換える。`009-web-demo.md` §4） | 一部完了 |
| **未定** | カードが数千件規模になった場合の仮想スクロール（推定高さで描画し、実測で補正する） | ― |

---

## Phase 5: Reporter 基盤 + MCP 書き込み面

ホスト側と MCP の読み書きは実装済み。残りは Reporter 本体（クライアント側）で、優先度を下げ、ほかの Phase を先に進める。

* **参照実装 Reporter**（Python。議事録など）。本リポジトリには置かない
* **配管パッケージ:** 参照実装から切り出し、本リポジトリに置く（`007-reporter-protocol.md` §8.2）。プロトコルが固まってから行う

---

## Phase 6: Web デモ

残りは Cloudflare Pages での `app.jot-deck.com` の配信設定（`009-web-demo.md` §2）。

---

## Phase 7: チュートリアル

残りは、任意で進む拡張トラック（`006-tutorial.md` §5）。

---

## Phase 8: クラウド同期・アカウント・課金

Automerge + PartyKit によるリアルタイム同期と、それに必要な Google OAuth・Stripe を同時に入れる（`000-spec.md` §5–7）。

同期用のメタデータ（アクター ID・変更履歴）は Automerge のドキュメントが持ち、SQLite のカードには持たせない。既存のカードは ULID と `updated_at` を初期状態として取り込む。

---

## Phase 9: サードパーティ Reporter SDK

配管パッケージを公開 SDK に昇格させ、第三者が Reporter を書けるようにする。Phase 5 で保留中の切り出しが前提になる。

* SDK の publish、API ドキュメント、サンプル Reporter
* Reporter プロトコル仕様の外部向け文書化
* 公開の前提となる防御: 外部由来コンテンツの sanitization、破壊操作の host 確認 / dry-run（`008-mcp-server.md` §5）

---

## Phase 14: Web 版

ブラウザ内への保存と、複数タブの調整は実装済み（`010-web-app.md`）。残りは次のとおり。

* **他のタブへの変更の反映と、設定のマージ**（`010-web-app.md` §6）
* **`/d/<deck-id>` の URL と履歴**
* **`app.jot-deck.com` の差し替え**（`009-web-demo.md` §4）。上の 2 つと実機確認が済むまで行わない
