# Cloudflare に出す

対戦サーバは Cloudflare Workers の無料プランで動く。置き方の決めと理由は `docs/spec/battle-server.md`
の 3.1 節（Durable Object 1 つ）と 6.5 節（R2 と D1）にある。

| 使うもの                     | 置くもの                             |
| ---------------------------- | ------------------------------------ |
| Workers と静的アセット       | API と WebSocket の入口、画面        |
| Durable Objects（SQLite 型） | 生きている対戦、マッチングの列、時計 |
| D1                           | プレイヤー、対局ログの索引           |
| R2                           | 対局ログ（1 局 1 オブジェクト）      |

## 初めて出す

1. Cloudflare のアカウントを作る（無料プラン）。
2. ダッシュボードの R2 を開き、有効にする。支払い方法の登録を求められる。 10 GB までは課金されない。
3. 手元で取ってくる。エンジンは private なので、読める GitHub アカウントで取ること。

   ```sh
   git clone --recurse-submodules https://github.com/nano2nano/poke-tcg-online
   cd poke-tcg-online
   npm ci
   npx wrangler login
   ```

   エンジンを WASM にビルドする道具も入れる（README「動かす」）。

   ```sh
   rustup target add wasm32-unknown-unknown
   cargo install wasm-bindgen-cli --version 0.2.130 --locked
   ```

4. 出す。

   ```sh
   npm run deploy
   ```

   初めての実行で、D1 のデータベース（`poke-tcg-online`）と R2 のバケット（`poke-tcg-online-matches`）が作られる。
   `workers.dev` のサブドメインをまだ持っていなければ、ここで決めるよう聞かれる。
   作った ID を `wrangler.jsonc` へ書き込むことがあるが、残しても捨ててもよい。次からも同じものに繋がる。

   終わると `https://poke-tcg-online.<サブドメイン>.workers.dev` が出る。そこを開けば遊べる。

`npm run deploy` は、`engine-rust/` に commit していない変更があると出さない。対局ログにはエンジンの commit を残すので、
その commit が中身を名乗れない状態では出さない（仕様 6.3 節）。同じ理由で、出す前にエンジンを WASM にビルドし直す。

## 更新する

main へ入れると、GitHub Actions が検査のあとに出す（`.github/workflows/verify.yml` の deploy の job）。
**出すと、指している最中の対戦は消える**（仕様 10 節）。終わった対戦とプレイヤーは残る。
そこで deploy の job は、本番の `/api/status` が返す対戦の数が 0 になるまで待ってから出す。

- 待つのは 60 分まで。過ぎたら出さずに失敗する。本番から数が読めないとき（落ちている、形の違う応答が返る）も、
  同じく待ってから失敗する。
- 待たずに出すなら、Actions で verify を main に対して手動実行し、`wait_for_idle` を外す。main の実行は
  1 つずつしか走らないので、対戦が終わるのを待っている実行があれば、先にそれを取り消す。
- main へ続けて入れると、走っている実行が出し終えてから、最後に入れたものの実行が走る。間のものは取り消される。
- 数えるのは始まった対戦と、席が決まって始まるのを待っている対戦である。マッチングを待っている人は数えない。
  消えると、画面はもう一度「対戦をさがす」を押すよう出す。
- 0 を見てから入れ替わるまでの間に始まった対戦は消える。マッチングを止める仕組みは置いていない。
- 本番が `/api/status` を持たない版なら、待たずに出す。持たない版から上げる 1 回だけ起きる。

### 自動で出すための準備

1. Cloudflare のダッシュボードで API トークンを作る（My Profile > API Tokens > Create Token > Custom token）。
   権限は次の 2 つにし、Account Resources は出す先のアカウントだけにする。

   | 種類    | 対象            | 権限 |
   | ------- | --------------- | ---- |
   | Account | Workers Scripts | Edit |
   | Account | D1              | Read |

   D1 の読み取りは、`wrangler.jsonc` が名前だけで指しているデータベースを、動いている Worker のものと
   突き合わせるのに使う。R2 のバケットは動いている Worker の設定をそのまま引き継ぐので、権限は要らない。
   これで断られたら、テンプレートの「Edit Cloudflare Workers」で作り直す。

2. アカウント ID を控える。ダッシュボードの Workers & Pages の画面に出ている。
3. GitHub のリポジトリの Settings > Environments で `production` を作る。
   Deployment branches and tags を「Selected branches and tags」にし、`main` だけを足す。
   main 以外のブランチの実行からは、下のシークレットを読めなくなる。
4. その environment の Environment secrets に 2 つ登録する。

   | 名前                    | 値                      |
   | ----------------------- | ----------------------- |
   | `CLOUDFLARE_API_TOKEN`  | 1 で作ったトークン      |
   | `CLOUDFLARE_ACCOUNT_ID` | 2 で控えたアカウント ID |

エンジンと AI を取る鍵は、検査と同じ `ENGINE_RUST_DEPLOY_KEY` と `AGENT_DEPLOY_KEY` を使う。

### 見られる人を Cloudflare Access で絞るとき

Zero Trust の Access で、本番のホスト名（`<名前>.<サブドメイン>.workers.dev`）を対象にした self-hosted の
アプリケーションを作り、許可するメールアドレスをポリシーに書く。Workers & Pages の Worker の画面にある
Access（Worker 単位の保護）は使わない。WebSocket の接続を `403` で断るので、対戦に繋がらなくなる。

絞ると、deploy の job も `/api/status` を読めなくなる。Zero Trust の Access controls > Service credentials >
Service Tokens でサービストークンを作り、同じアプリケーションに Service Auth のポリシーで許可する。
そのうえで `production` の Environment secrets に 2 つ足す。

| 名前                      | 値                               |
| ------------------------- | -------------------------------- |
| `CF_ACCESS_CLIENT_ID`     | サービストークンの Client ID     |
| `CF_ACCESS_CLIENT_SECRET` | サービストークンの Client Secret |

登録していなければ、`tools/wait-for-idle.ts` はトークンを付けずに読む。

### 手元から出す

```sh
git pull
npm run engine:sync
npm ci
npm run deploy
```

自動のデプロイと違い、対戦が終わるのを待たない。誰も指していない時間に出すこと。

## AI のファイルを足す

AI のファイルは R2 の `bots/` に置く（仕様 7.3 節）。学習のループは、新しいファイルを poke-tcg-agent のブランチ
`online/bot` に `bot` と `latest.json` の 2 つで渡す（`agent/docs/online-bot.md` 8 節）。受け取るのは
GitHub Actions の `bot-receive` で、main に対して手動実行する。次の順に進み、どこかで落ちたら何も変えずに失敗で終わる。

1. `bot` の SHA-256 と、ヘッダーの名前、エンジンの commit、方策の計算の版が `latest.json` と同じかを見る。
2. `latest.json` の `agent` と `engine` が、それぞれのリポジトリの main にある commit かを見る。
3. main の submodule でビルドしたものと版（エンジンの commit と方策の計算の版）を比べる。違えば、submodule を
   `agent` と `engine` に合わせてビルドし直す。
4. そのビルドで `npm run bot:check` を通す。読めないファイルと、ヘッダーのデッキに画面の候補に出ないものがある
   ファイルは落ちる。
5. `bots/<名前>` に、同じ名前が無いときだけ足す。置き換えと削除はしない。
6. 版が同じなら、本番の `GET /api/bots` に名前が出たことを見て終わる。違えば、足したファイルは本番の一覧に出ない。
   submodule の 2 つを `agent` と `engine` に上げる PR を出し、それが本番に出てから名前が出たことを見る。

`bots/` に何があるかは、`bots-list` で並べられる。こちらは読むだけである。

どちらも R2 へは Wrangler の remote bindings で繋ぐ（`tools/bots-r2.ts`）。使うのはデプロイと同じ `production` の
シークレットで、終わりに Cloudflare の API へ送った要求を並べる。繋ぐための要求のほかに何かを変える要求があれば失敗にする。

**AI のファイルと、エンジンと AI のソースは非公開である。** このリポジトリの実行ログはだれでも読めるので、
`bot-receive` はファイルを artifact にも cache にも入れず、渡された版でのビルドの出力を捨てる。
ビルドで落ちたら、手元で同じ commit をビルドして調べる。

## 手元で動かす

```sh
npm run dev      # http://localhost:5173
```

D1 と R2 は手元の偽物で動き、中身は `.wrangler/` に残る。Cloudflare のアカウントは要らない。
カードの画像を切って動かすなら、`npm run build` でビルドしてから `npx wrangler dev --var CARD_IMAGES:off` にする。

## 対局ログを取ってくる

R2 のバケットをそのまま落とせば、`npm run replay:verify` が読める形になる。
落とすには S3 互換の道具（ここでは [rclone](https://rclone.org/)）を使う。

1. ダッシュボードの R2 で API トークンを作る。このバケットだけを読めるものにする
   （権限は「オブジェクト読み取り専用」）。アクセスキー ID、シークレットアクセスキー、エンドポイントが出る。
2. rclone に登録する。`provider` は `Cloudflare` を選ぶ。

   ```sh
   rclone config create r2 s3 provider=Cloudflare \
     access_key_id=<アクセスキー ID> secret_access_key=<シークレットアクセスキー> \
     endpoint=<エンドポイント>
   ```

3. 落として、再生して確かめる。

   ```sh
   rclone copy r2:poke-tcg-online-matches/matches ./matches
   npm run replay:verify matches
   ```

`matches/` は `.gitignore` に入っている。対局ログにはプレイヤーの公開の識別子と表示名が入っているので、
リポジトリへ入れないこと。

## 無料枠

上限の値は Cloudflare の料金の文書（Workers、Durable Objects、D1、R2 の各ページ）にある。気にするのは次の 4 つである。

- Durable Object の稼働時間。 対戦か開いた接続がある間だけ動く。見積もりは仕様 3.1 節にある。
- Durable Object へのリクエスト。 WebSocket で受ける 20 通が 1 リクエストに数えられる。
  画面は 20 秒ごとに `ping` を、局面が届くたびに演出を見せ終えたことを送る。対戦がある間は 1 分ごとにアラームも鳴り、これも 1 リクエストに数えられる。
- Durable Object の書き込み行数。 アラームを置くたびに 1 行と数えられる。
- R2 の容量。 1 局の大きさは仕様 6.5 節にある。
- Worker へのリクエスト。 カードの画像は 1 種類ごとに 1 リクエストに数えられる（仕様 3.7 節）。
  ブラウザが転送先を覚えている間は、描き直しても数えられない。

Workers、Durable Objects、D1 は、無料プランのまま超えた日はその日の残りが断られる。課金には切り替わらない。
**R2 だけは、超えたぶんが登録した支払い方法へ課金される。** ダッシュボードの R2 で使っている量を見られる。
