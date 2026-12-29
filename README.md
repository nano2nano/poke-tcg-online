# poke-tcg-online

ポケモンカードゲームの、人間同士のオンライン対戦サーバ。
ルールの判定は [poke-tcg-engine-rust](https://github.com/nano2nano/poke-tcg-engine-rust) が行い、
このリポジトリはその上に、対戦の進行、情報の秘匿、通信、対局ログを載せる。

対局は AI の学習に使える形で残す。ログは seed と手の列だけを唯一の情報源とし、
局面もイベントも保存しない。エンジンの決定性がそれを保証する。

## 文書

- 仕様: `docs/spec/battle-server.md`
- ルールエンジンの設計: `engine-rust/docs/`

決定とその理由はすべて仕様にある。この README には書き写さない。

## 動かす

Cloudflare Workers で動く。手元では `npm run dev`（Vite と Cloudflare のプラグイン）が同じものを workerd で動かすので、
Cloudflare のアカウントは要らない。

```sh
git clone --recurse-submodules https://github.com/nano2nano/poke-tcg-online
cd poke-tcg-online
npm ci
npm run engine:build   # エンジンを WASM にビルドする
npm run dev            # http://localhost:5173
```

`--recurse-submodules` を忘れた場合は `npm run engine:sync` でエンジンと AI を取り込む。

エンジンは Rust で書かれていて、Worker からは WASM にして呼ぶ（`wasm/`）。ビルドには rustup と、
`wasm/Cargo.toml` の `wasm-bindgen` と同じ版の `wasm-bindgen-cli` が要る。エンジンを上げたら、もう一度ビルドする。

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
```

Cloudflare へ出す手順は `docs/deploy.md` にある。

ブラウザで開くと、使うデッキを選んで対戦に入れる。ルームコードを入れると同じコードの人と、
空ならマッチングキューで先に待っていた人と繋がる。
ページは、対戦（`/`）、デッキを組んで保存する「デッキ」（`/decks`）、指した対戦を読み返す「対戦の記録」（`/history`）、
AI どうしの対戦を見る「観戦」（`/watch`）に分かれる。保存したデッキはプレイヤーに紐づいてサーバに残る（仕様 5.5 節）。
対戦中の画面に出る観戦のリンクを渡すと、ほかの人がその対戦を観戦できる。

画面（`web/`）は盤面を卓の配置で描き（カードの画像は仕様 3.7 節）、
サーバが送ってきた合法手をそのまま並べる。**盤面の判断を一切持たない。**
横に広い画面では、両者の盤面と手札をスクロールせずに見られるよう、指せる手と対戦ログを右の欄へ寄せ、
カードの大きさを画面の高さと盤面の幅から決める。

## AI と対戦する

画面の「AI と対戦する」から、学習した AI と指せる（仕様 7.3 節）。AI との対戦はレーティングを動かさない。

AI は [poke-tcg-agent](https://github.com/nano2nano/poke-tcg-agent)（private、submodule の `agent/`）が育てた方策で、
方策の計算はそのクレートを WASM に組み込んで使う。AI のファイルは R2 の `bots/<名前>` に置き、画面は置いてある名前から選ぶ。
置く前に、組み込んだエンジンと方策で読めるかを確かめる。

```sh
npm run bot:check -- <AI のファイル>
npx wrangler r2 object put poke-tcg-online-matches/bots/<名前> --file <AI のファイル> --remote
```

手元の `npm run dev` で指すときは、`--remote` の代わりに `--local` で手元の R2 に置く。

エンジンか `agent/` を上げると、それより前に作ったファイルは読めなくなり、画面の一覧から外れる。
上げるときは、同じ commit で作ったファイルを先に置いておく。古いファイルは、切り替わったあとに消す。

「観戦」のページで AI を 2 人選ぶと、AI どうしの対戦を、観戦の画面で両者の手札まで見られる。
AI に握らせるデッキは、保存したデッキとサンプルデッキから選ぶ。
送る速さを選べ、止めて 1 手ずつ進めることも、戻ることもできる（仕様 7.4 節）。

## 検査

```sh
npm run verify:all        # 型検査、書式、lint、テスト
npm run lint              # oxlint（ルールと外した理由は .oxlintrc.json）
npm test
npm run test:e2e          # ブラウザで画面を動かす
npm run replay:verify matches    # R2 から落とした対局ログを再生して検証する（docs/deploy.md）
```

`replay:verify` はログの健全性の検査であると同時に、エンジンの検査でもある。
人間の対局は、一様ランダムの自己対戦が踏まない筋を踏む。
定期に回せば、実際に指された盤面が未知の誤りを探す標本になる。

## CI

`.github/workflows/verify.yml` が push と pull request で `npm run verify:all` を回す。
job の名前は `verify` で、ブランチ保護の required check はこれを指す。
main では、そのあと deploy の job が本番へ出す（`docs/deploy.md`）。

エンジンと AI は private なので、submodule の取得だけ deploy key（読み取り専用の SSH 秘密鍵）で行う。
鍵は Actions secret に置く。エンジンの鍵が `ENGINE_RUST_DEPLOY_KEY`、AI の鍵が `AGENT_DEPLOY_KEY` である。
dependabot の実行にも渡るよう、Dependabot secret にも同じ名前で置く。リポジトリ自身の checkout には既定の
トークンを使い、鍵を渡さない。**fork から来た pull request にはシークレットが渡らないため、
submodule を取得できず検査が落ちる。** その変更を検査するには、このリポジトリのブランチへ push すること。

## 手を入れるときに気をつけること

- **座席へ出る値は `src/hub.ts` の `syncFor` と `deltaFor` だけが、観戦者へ出る値は
  `spectatorSyncFor` と `spectatorDeltaFor` だけが組み立てる。**
  送る盤面とイベントは、エンジンが見る人に合わせて絞ったもの（`viewFor`、`eventsFor`）だけにする。
  `tests/leak.test.ts` が、配信される値とイベントに隠れたカードが混じらないことを全局面で検査する。
- **下の層は現在時刻を引数で受け取る。** `Date.now()` を呼ぶのは、`now` を差し替えられる入口の既定値だけである。
- **エンジンへの import は `src/engine.ts` に集める。** 取り込み方を変えるときに直すのが 1 箇所で済む。
- **エンジンが返す形を変えたら、`wasm/src/json.rs` と `src/engine.ts` の型を一緒に直す。** 型は手で合わせている。
- **カードの識別子をこのリポジトリへ書かない。** サンプルデッキもテストの `defId` も、
  登録済みのカードから実行時に引く（`src/sample-deck.ts`）。カードの定義はエンジンの側にある。
- **`Move` に投了と時間切れを足さない。** 行動空間に投了があると、学習する方策がそれを選べるようになる。
- **プレイヤーについて、識別子と表示名とレーティングより多くを保存しない。** メールアドレスもパスワードも
  置かない。シークレットは控えを持たず、公開の識別子とは別の値にする。
- **カードの名前から `defId` を推測しない。** 同じ名前で定義が違うカードが正規データの過半にある。
  デッキを組む画面は人が押した `defId` をそのまま積み、公式のデッキコードで 1 つに決まらない
  カードは候補を返して選ばせる。黙って 1 つ選ぶと、例外も出ないまま別のデッキで対戦が始まる。
