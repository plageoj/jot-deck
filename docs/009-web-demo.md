# Jot Deck Web デモ 設計書

## 1. 概要

キーボード中心の操作感は、スクリーンショットや動画では伝わりにくい。インストール前にブラウザで試せる、**データを保存しない**デモを `app.jot-deck.com` に置き、デスクトップ版のダウンロードへつなぐ。Deck の内容と設定はリロードで初期状態に戻る。例外として、最後に開いた Deck の ID とフォーカス位置だけは、デスクトップ版と同じ処理で `localStorage` と `sessionStorage` に書き込む（`deckData.svelte.ts`、`focusManager.svelte.ts`）。チュートリアルの進捗は残らないが、初回の案内は最後に開いた Deck の記録で判定するため、再訪時には出ない。

URL と履歴は Web 版と同じに動く（`010-web-app.md` §7）。Deck の ID は読み込みのたびに変わるため、リロードや共有された `/d/<deck-id>` では、通知を出さずに「Getting Started」を開く。

将来は同じ URL で、データを永続化する Web 版に置き換える（§4）。デモのデータはタブごとに独立し、Web 版の永続化とタブ間の調整は使わない。

### 1.1 設計方針

* **既存のフロントエンドをそのまま使う。** デモ専用の画面やデータ層は作らない。
* **デモ固有の差分は `VITE_JOT_DECK_DEMO` に閉じる。** デモバナー、「Web demo」の表記、タブごとに独立したメモリ DB だけが対象。`pnpm dev` と、アプリ本体の E2E（`chromium` プロジェクト）には出さない。デモ自体は、このフラグを付けて起動したアプリを E2E の `web-demo` プロジェクトで確かめる。
* **ブラウザ向けの扱いは `isTauri()` で判定する。** デモ固有ではないため、Web 版でもそのまま使う。
* **押しても何も起きない UI を残さない。**
* **トラッキングしない。** Cookie や解析スクリプトを入れない。

---

## 2. 配信

Cloudflare Pages の Git 連携で、`main` へのマージごとに自動デプロイする。デスクトップ版のリリースチャンネルとは連動させない。設定はリポジトリの外にあるため、ここに記録する。

| 項目 | 値 |
|:---|:---|
| Production branch | `main` |
| Root directory | `/`（pnpm workspace のルート） |
| Build command | `pnpm --filter app build` |
| Build output directory | `packages/app/build` |
| 環境変数 | `VITE_JOT_DECK_DEMO=1`、`NODE_VERSION=24` |
| カスタムドメイン | `app.jot-deck.com` |

ランディングページ（`packages/web`）とは別のプロジェクトにする。

`/d/<deck-id>` には、Cloudflare Pages が `index.html` を返す。トップレベルに `404.html` がないときの既定の動作なので、`404.html` を置かない。

---

## 3. 含めないもの

インポート / エクスポート、アクセス解析、モバイル向け UI、PWA 化・オフライン対応。

---

## 4. Web 版への移行（未実装）

前提となる Web 版の設計と残りの実装は、`010-web-app.md` にある。

差し替えではデモのビルドフラグを外し、About とウィンドウタイトルの表記を「Web」にする。デスクトップ版への導線は、Reporter / MCP の案内と About に残す。デモのデータは保存していないので、移行は要らない。同時に、本書の配信設定（§2）を `010-web-app.md` へ移し、本書を削除する。
