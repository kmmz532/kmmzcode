/* Go のランナー（Yaegi）を WASI 向けにビルドし、src/generated/go-runner.wasm に出力する。 */
import { execFileSync } from 'node:child_process';

execFileSync('go', ['build', '-ldflags=-s -w', '-o', '../src/generated/go-runner.wasm', '.'], {
    cwd: new URL('.', import.meta.url),
    env: { ...process.env, GOOS: 'wasip1', GOARCH: 'wasm' },
    stdio: 'inherit'
});
