# kmmzcode
とりあえずのWASM C/C++実行環境

## 起動
Node.js 18以降を用意し、このディレクトリで次を実行する

```sh
npm install
npm run dev
```

表示された localhost の URL をブラウザで開く

本番ビルドは次を実行する。

```sh
npm run build
npm run preview
```

## 言語
- C（`-std=gnu17`）と C++（`-std=c++2c`）は、browsercc のClang/LLDでWASMにコンパイルして実行する
- Go は、Yaegi（Goインタプリタ）をWASI向けにビルドした `src/generated/go-runner.wasm` で実行する。標準ライブラリを利用できる

各言語の実行環境は、その言語を選択したときに取得する。

## 引数と標準入力
「引数」は空白で区切ってプログラムに渡す。`"..."` または `'...'` で囲んだ部分は、空白を含めて1つの引数になる。「標準入力」の内容は標準入力としてプログラムに渡す。

## Goランナーのビルド
Go 1.24以降を用意し、次を実行する。`src/generated/go-runner.wasm` が更新される。

```sh
npm run build:go
```
