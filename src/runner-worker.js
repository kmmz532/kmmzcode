/*
 * WASMをWASI上で実行する。無限ループ時はメインスレッドがこのWorkerごと停止する。
 * argv は argv[0] を含む引数、stdin は標準入力、files は /src に置くファイル（Go ではソースコード）。
 * loadErrorCode を指定した場合、その終了コードはコードの読み込みエラーとして compile-error で返す。
 */
import { WASI, File, OpenFile, ConsoleStdout, PreopenDirectory } from '@bjorn3/browser_wasi_shim';

const encoder = new TextEncoder();

self.onmessage = async ({ data }) => {
    const { jobId, module, argv = ['main'], stdin = '', files = {}, loadErrorCode } = data;
    try {
        const outDecoder = new TextDecoder(), errDecoder = new TextDecoder();
        let stdout = '', stderr = '';
        const fds = [
            new OpenFile(new File(encoder.encode(stdin))),
            new ConsoleStdout(chunk => { stdout += outDecoder.decode(chunk, { stream: true }); }),
            new ConsoleStdout(chunk => { stderr += errDecoder.decode(chunk, { stream: true }); }),
            new PreopenDirectory('/src', new Map(
                Object.entries(files).map(([name, text]) => [name, new File(encoder.encode(text))])
            ))
        ];

        const wasi = new WASI(argv, [], fds);
        const instance = await WebAssembly.instantiate(module, {
            wasi_snapshot_preview1: wasi.wasiImport
        });

        /* 実行時エラー（範囲外アクセス等）でも、それまでの出力は結果として返す。 */
        let runtimeError = '';
        try {
            const code = wasi.start(instance);
            if (code === loadErrorCode) {
                self.postMessage({ jobId, type: 'compile-error', output: stderr || 'コードの読み込みに失敗しました。' });
                return;
            }
            if (code !== 0) runtimeError = `終了コード ${code} で終了しました。`;
        } catch (err) {
            runtimeError = `実行時エラー: ${err?.message || err}`;
        }
        const errors = [stderr, runtimeError].filter(Boolean).join('\n');
        self.postMessage({ jobId, type: 'result', output: stdout, errors });
    } catch (err) {
        self.postMessage({ jobId, type: 'error', output: String(err?.stack || err) });
    }
};
