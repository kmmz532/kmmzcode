/*
 * ユーザーの Go プログラムを Yaegi（Go インタプリタ）で実行する。
 * GOOS=wasip1 GOARCH=wasm でビルドし、ブラウザの WASI 上で実行する。
 * 引数: ソースファイルのパス [プログラムに渡す引数...]
 * 標準入力・標準出力・標準エラー出力はそのままプログラムに渡す。
 * 終了コード: 2 = コードの読み込みエラー、3 = 実行時エラー。それ以外はプログラムの終了コード
 */
package main

import (
	"fmt"
	"os"

	"github.com/traefik/yaegi/interp"
	"github.com/traefik/yaegi/stdlib"
	"github.com/traefik/yaegi/stdlib/unrestricted"
)

func fail(code int, format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(code)
}

func main() {
	if len(os.Args) < 2 {
		fail(2, "ソースファイルが指定されていません。")
	}
	source, err := os.ReadFile(os.Args[1])
	if err != nil {
		fail(2, "%v", err)
	}
	i := interp.New(interp.Options{
		Args:   append([]string{"main"}, os.Args[2:]...),
		Stdin:  os.Stdin,
		Stdout: os.Stdout,
		Stderr: os.Stderr,
	})
	/* unrestricted は os.Exit などを実際の動作にする */
	if err := i.Use(stdlib.Symbols); err != nil {
		fail(2, "%v", err)
	}
	if err := i.Use(unrestricted.Symbols); err != nil {
		fail(2, "%v", err)
	}
	/* 宣言の読み込みと main の実行を分け、読み込みエラーと実行時エラーを区別する。 */
	prog, err := i.Compile(string(source))
	if err != nil {
		fail(2, "%v", err)
	}
	if _, err := i.Execute(prog); err != nil {
		fail(3, "%v", err)
	}
}
