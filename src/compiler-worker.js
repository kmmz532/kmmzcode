/*
 * browsercc の compile() は呼び出しごとに clang.wasm / lld.wasm のコンパイル、
 * sysroot の取得と展開、Clang ドライバの起動を繰り返す。
 * このWorkerではそれらを一度だけ行い、2回目以降のコンパイルで再利用する。
 */
import { Clang, LLD, tarContents } from 'browsercc';
import clangWasmUrl from 'browsercc/dist/clang.wasm?url';
import lldWasmUrl from 'browsercc/dist/lld.wasm?url';
import sysrootUrl from 'browsercc/dist/sysroot.tar?url';
// import aHeader from '../a.h?raw';
// import HARNESS from './harness.c?raw';

const LANGUAGES = {
    c: {
        program: 'clang',
        fileName: 'main.c',
        flags: ['-std=gnu17', '-O2']
    },
    cpp: {
        program: 'clang++',
        fileName: 'main.cpp',
        flags: ['-std=c++2c', '-O2']
    }
};
const DEFAULT_LANGUAGE = 'c';
/* ウォームアップ用のソース。ハーネスと同じヘッダを読み込ませ、cc1 の JIT を温める。 */
const WARMUP_SOURCE = 'int main(void) { return 0; }';

let toolchainPromise = null;
/* 言語ごとのコンパイラ引数。ドライバの起動は言語ごとに一度だけ行う。 */
const invocations = new Map();
/* 次回のコンパイル用に、sysroot を書き込み済みの clang / lld インスタンスを用意しておく。 */
let preparedTools = null;
/* 直前にコンパイルしたソース（言語を含む）と結果。同じコードの再実行ではコンパイルを省略する。 */
let lastKey = null;
let lastResult = null;

function compileWasm(url) {
    return WebAssembly.compileStreaming(fetch(url)).catch(async () => {
        /* MIME タイプが application/wasm でない環境向けの代替経路 */
        const response = await fetch(url);
        return WebAssembly.compile(await response.arrayBuffer());
    });
}

/* sysroot を、コンパイラが使うヘッダと、リンカが使うライブラリに振り分ける。 */
async function loadSysroot() {
    const response = await fetch(sysrootUrl);
    const headers = [];
    const libraries = [];
    for (const { name, content } of tarContents(await response.arrayBuffer())) {
        if (name.endsWith('/')) continue;
        const file = { name, dir: name.split('/').slice(0, -1).join('/'), content };
        const isHeader = name.startsWith('include/') || /^lib\/clang\/[^/]+\/include\//.test(name);
        (isHeader ? headers : libraries).push(file);
    }
    return { headers, libraries };
}

async function loadToolchain() {
    const [clangModule, lldModule, sysroot] = await Promise.all([
        compileWasm(clangWasmUrl),
        compileWasm(lldWasmUrl),
        loadSysroot()
    ]);
    return { clangModule, lldModule, sysroot };
}

function getToolchain() {
    toolchainPromise ??= loadToolchain().catch(err => {
        /* 読み込みに失敗した場合は次回に再試行する */
        toolchainPromise = null;
        throw err;
    });
    return toolchainPromise;
}

/*
 * コンパイル済みの WebAssembly.Module からEmscriptenモジュールを生成する。
 * 出力は tool.log.text に集める。
 */
async function createTool(factory, wasmModule, thisProgram) {
    const log = { text: '' };
    const append = line => { log.text += line + '\n'; };
    const tool = await factory({
        thisProgram,
        print: append,
        printErr: append,
        instantiateWasm(imports, onSuccess) {
            WebAssembly.instantiate(wasmModule, imports).then(instance => onSuccess(instance, wasmModule));
            return {};
        }
    });
    tool.log = log;
    return tool;
}

function writeFiles(tool, files) {
    const createdDirs = new Set();
    for (const { name, dir, content } of files) {
        if (dir && !createdDirs.has(dir)) {
            tool.FS.mkdirTree(dir);
            createdDirs.add(dir);
        }
        tool.FS.writeFile(name, content);
    }
}

/* Clang ドライバに -### を渡し、cc1 と wasm-ld の引数を取得する。 */
async function loadInvocation(clangModule, { program, fileName, flags }) {
    const driver = await createTool(Clang, clangModule, program);
    driver.FS.writeFile(fileName, '');
    driver.FS.mkdirTree('/lib/wasm32-wasi');
    driver.FS.mkdirTree('/include/c++/v1');
    driver.FS.writeFile('/lib/wasm32-wasi/crt1-command.o', new Uint8Array(0));
    driver.FS.writeFile('/lib/wasm32-wasi/crt1-reactor.o', new Uint8Array(0));
    if (driver.callMain([fileName, ...flags, '-###']) !== 0) {
        throw new Error(`Clangドライバの起動に失敗しました。\n${driver.log.text}`);
    }
    const lines = driver.log.text.split('\n');
    const parse = key => {
        const line = lines.find(l => l.includes(key));
        if (!line) throw new Error(`Clangドライバの出力に ${key} がありません。\n${driver.log.text}`);
        const args = line.match(/"([^"]*)"/g).map(s => s.slice(1, -1)).slice(1);
        return { args, artifact: args[args.indexOf('-o') + 1] };
    };
    return { compiler: parse('-cc1'), linker: parse('wasm-ld') };
}

function getInvocation(clangModule, language) {
    if (!invocations.has(language)) {
        invocations.set(language, loadInvocation(clangModule, LANGUAGES[language]).catch(err => {
            invocations.delete(language);
            throw err;
        }));
    }
    return invocations.get(language);
}

/*
 * sysroot を書き込んだ clang / lld インスタンスを生成する。
 * cc1 と wasm-ld には引数をすべて明示して渡すため、インスタンスは言語によらず共通で使える。
 */
async function prepareTools() {
    const { clangModule, lldModule, sysroot } = await getToolchain();
    const [clang, lld] = await Promise.all([
        createTool(Clang, clangModule, 'clang'),
        createTool(LLD, lldModule, 'wasm-ld')
    ]);
    writeFiles(clang, sysroot.headers);
    writeFiles(lld, sysroot.libraries);
    return { clang, lld };
}

/* 用意済みのインスタンスを取り出す。用意がなければその場で生成する。 */
function takeTools() {
    const tools = preparedTools ?? prepareTools();
    preparedTools = null;
    return tools;
}

/* 結果の返信を先に行うため、次回用のインスタンスの準備は次のタスクで始める。 */
function prepareNextTools() {
    setTimeout(() => {
        if (preparedTools) return;
        preparedTools = prepareTools();
        preparedTools.catch(() => { preparedTools = null; });
    }, 0);
}

async function compile(source, language) {
    const { clangModule } = await getToolchain();
    const invocation = await getInvocation(clangModule, language);
    const { fileName } = LANGUAGES[language];
    /* Emscripten の callMain は1インスタンスにつき1回のため、インスタンスは毎回取り替える。 */
    const { clang, lld } = await takeTools();
    const logs = () => clang.log.text + lld.log.text;

    /* callMain は引数の配列を書き換えるため、キャッシュした配列はコピーして渡す。 */
    clang.FS.writeFile(fileName, source);
    if (clang.callMain([...invocation.compiler.args]) !== 0) return { log: logs(), module: null };

    lld.FS.writeFile(invocation.compiler.artifact, clang.FS.readFile(invocation.compiler.artifact));
    if (lld.callMain([...invocation.linker.args]) !== 0) return { log: logs(), module: null };

    const module = await WebAssembly.compile(lld.FS.readFile(invocation.linker.artifact));
    return { log: logs(), module };
}

/* 直前と同じソースならコンパイル結果を再利用する。 */
async function compileCached(source, language) {
    const key = `${language}\n${source}`;
    if (key === lastKey) return lastResult;
    try {
        lastResult = await compile(source, language);
        lastKey = lastResult.module ? key : null;
        return lastResult;
    } finally {
        prepareNextTools();
    }
}

/* Workerへの依頼は1件ずつ順番に処理する。ウォームアップ中の依頼はその完了を待つ。 */
let queue = Promise.resolve();
function enqueue(task) {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
}

self.onmessage = ({ data }) => {
    if (data.type === 'prepare') return prepare();
    compileJob(data);
};

const compileJob = data => enqueue(async () => {
    const { jobId, source } = data;
    const language = LANGUAGES[data.language] ? data.language : DEFAULT_LANGUAGE;
    try {
        const { log, module } = await compileCached(source, language);
        if (!module) {
            self.postMessage({ jobId, type: 'compile-error', output: log || 'コンパイルに失敗しました。' });
            return;
        }
        self.postMessage({ jobId, type: 'compiled', module, compileOutput: log });
    } catch (err) {
        self.postMessage({ jobId, type: 'error', output: String(err?.stack || err) });
    }
});

/*
 * 画面で C / C++ が選択されたとき（prepare）に、コンパイラ一式を読み込み、ダミーのコンパイルで cc1 の JIT を温めておく。
 * 準備が終わったら（失敗しても）画面に知らせる。失敗した場合は最初のコンパイル時に再試行する
 */
let warmup = null;
function prepare() {
    warmup ??= enqueue(() => compile(WARMUP_SOURCE, DEFAULT_LANGUAGE).finally(prepareNextTools))
        .catch(() => {})
        .then(() => self.postMessage({ type: 'ready' }));
}
