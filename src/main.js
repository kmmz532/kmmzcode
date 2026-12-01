import './style.css';
import sampleSource from '../sample/sample.c?raw';
import { EditorView, basicSetup } from 'codemirror';
import { keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { cpp } from '@codemirror/lang-cpp';

const TIMEOUT_MS = 5 * 60 * 1000; // 5分間
const SOURCE_KEY = 'kmmzcode:source';
const LANGUAGE_KEY = 'kmmzcode:language';
const RESULT_WIDTH_KEY = 'kmmzcode:result-width';
const MIN_RESULT_WIDTH = 320;
const TIMEOUT_MESSAGE = `実行が${TIMEOUT_MS / 1000}秒を超えたため停止しました。無限ループや、範囲外、開封済みの座標を返し続けていないかを確認してください。`;

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/* localStorage が使えない環境（プライベートモード等）でも動作を継続する */
function readStorage(key) {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

/* value が null の場合は保存値を削除する */
function writeStorage(key, value) {
    try {
        if (value === null) {
            localStorage.removeItem(key);
            return;
        }
        localStorage.setItem(key, value);
    } catch { /* 保存できなくても動作は継続する */ }
}

/*
 * select の値を保存値で復元し、変更時に保存する。
 * 保存値が選択肢にない場合、select の値は空になるため fallback に戻す。
 */
function bindSelect(select, key, fallback) {
    select.value = readStorage(key) || fallback;
    if (!select.value) select.value = fallback;
    select.addEventListener('change', () => writeStorage(key, select.value));
}

/* 盤面上部の「ターン」「開いたマス」「状態」を更新する。省略した項目は変更しない。 */
function showStats({ state }) {
    if (state !== undefined) $('state').textContent = state;
}

function showLog(text) {
    $('log').textContent = text;
    $('log').scrollTop = $('log').scrollHeight;
}

let compiler;
let runner;
/* 実行のたびに増やす番号。古い実行の結果や再生は、この番号と一致しなければ破棄する。 */
let job = 0;
let executionTimer = null;
let compileOutput = '';
/* 実行中（コンパイル後）かどうか。実行中は実行ボタンが「停止」になる */
let running = false;
/* 所要時間の計測用 */
let compileStartedAt = 0;
let runStartedAt = 0;
let compileSeconds = 0;

/*
 * Workerにメッセージとエラーの処理を設定する。
 * Vite は new Worker(new URL(...)) の形でしかWorkerをバンドルしないため、生成は呼び出し側で行う。
 */
function setUpWorker(worker, onMessage, errorState, onError) {
    worker.onmessage = onMessage;
    worker.onerror = event => {
        event.preventDefault();
        finish(errorState, `Workerでエラーが発生しました: ${event.message || '不明なエラー'}`);
        onError();
    };
    return worker;
}

function createCompiler() {
    const worker = new Worker(new URL('./compiler-worker.js', import.meta.url), { type: 'module' });
    compiler = setUpWorker(worker, receiveCompiled, 'コンパイルエラー', () => {
        compiler.terminate();
        createCompiler();
    });
}

function createRunner() {
    const worker = new Worker(new URL('./runner-worker.js', import.meta.url), { type: 'module' });
    runner = setUpWorker(worker, receiveResult, '実行エラー', restartRunner);
}

/* 実行用Workerだけを作り直す。読み込み済みのコンパイラは維持される。 */
function restartRunner() {
    runner.terminate();
    createRunner();
}

/* 実行ボタンの表示を切り替える。実行中は「停止」として押せるようにする */
function setRunning(value) {
    running = value;
    $('run').textContent = value ? '停止' : '実行';
}

/* 実行を終え、実行ボタンを押せる状態に戻す。 */
function finish(state, log) {
    clearTimeout(executionTimer);
    executionTimer = null;
    setRunning(false);
    $('run').disabled = false;
    showStats({ state });
    showLog(log);
}

/* 実行中のプログラムを止める。実行用Workerだけを作り直すので、コンパイラは維持される */
function stop() {
    job++;
    restartRunner();
    finish('停止', '実行を停止しました。');
}

const formatSeconds = ms => `${(ms / 1000).toFixed(2)}秒`;

function run() {
    const id = ++job;
    $('run').disabled = true;
    clearTimeout(executionTimer);
    compileStartedAt = performance.now();
    showStats({ state: 'コンパイル中' });
    showLog('Clangを起動しています。初回は時間がかかる場合があります。');
    compiler.postMessage({ jobId: id, source: getSource(), language: $('language').value });
}

function receiveCompiled({ data }) {
    /* ページを開いた直後のコンパイラ準備の完了通知 */
    if (data.type === 'ready') {
        if ($('state').textContent === 'コンパイラ読込中') showStats({ state: '待機中' });
        return;
    }
    if (data.jobId !== job) return;
    if (data.type === 'compile-error') return finish('コンパイルエラー', data.output);
    if (data.type === 'error') return finish('実行エラー', data.output);

    compileOutput = data.compileOutput;
    compileSeconds = performance.now() - compileStartedAt;
    runStartedAt = performance.now();
    showStats({ state: '実行中' });
    setRunning(true);
    $('run').disabled = false;
    executionTimer = setTimeout(() => {
        restartRunner();
        finish('タイムアウト', TIMEOUT_MESSAGE);
    }, TIMEOUT_MS);
    runner.postMessage({ jobId: data.jobId, module: data.module });
}

/*
 * 出力を1行ずつ表示し、マスを1つ開くごと（複数回実行では1ゲームごと）に delay ミリ秒待つ。
 * finalCells は最終盤面で、開いたマスの数字はここから取る。
 * 再生中に再度実行された場合は中断して false を返す。
 */
async function replay(id, output, finalCells, delay) {
    const shown = [];

    for (const line of output.trimEnd().split(/\r?\n/)) {
        if (id !== job) return false;
        shown.push(line);
        showLog(shown.join('\n'));
        await sleep(delay);
    }
    return id === job;
}

/* 実行結果から、盤面上部に表示する集計と状態を求める。 */
function summarize(result, errors) {
    if (result.success !== null) return { state: `成功` };

    const state = errors ? '実行エラー' : '終了';
    return { state };
}

async function receiveResult({ data }) {
    if (data.jobId !== job) return;
    if (data.type === 'error') return finish('実行エラー', data.output);

    const timing = `コンパイル ${formatSeconds(compileSeconds)} / 実行 ${formatSeconds(performance.now() - runStartedAt)}`;
    const result = data.output;

    const { state } = summarize(result, data.errors);
    finish(state, [data.output.trimEnd(), data.errors, compileOutput, timing].filter(Boolean).join('\n'));
}

/* 初期コードのままなら保存しない。リポジトリで sample.c を更新したとき、未編集の利用者には新しい内容を表示するため。 */
function saveSource() {
    const source = getSource();
    writeStorage(SOURCE_KEY, source === sampleSource ? null : source);
}

/*
 * C/C++ のシンタックスハイライト付きエディタ（CodeMirror）。
 * 枠・高さ・フォントは style.css の #source に従い、エディタはその中いっぱいに広げる。
 */
const editor = new EditorView({
    parent: $('source'),
    doc: readStorage(SOURCE_KEY) || sampleSource,
    extensions: [
        keymap.of([
            { key: 'Mod-Enter', run: () => { if (!$('run').disabled && !running) run(); return true; } },
            indentWithTab
        ]),
        basicSetup,
        cpp(),
        indentUnit.of('    '),
        EditorView.updateListener.of(update => { if (update.docChanged) saveSource(); }),
        EditorView.theme({
            '&': { height: '100%', fontSize: 'inherit' },
            '.cm-scroller': { fontFamily: 'inherit', lineHeight: 'inherit' }
        })
    ]
});
/* #source の resize: vertical を有効にするため、はみ出しを隠す */
$('source').style.overflow = 'hidden';

function getSource() {
    return editor.state.doc.toString();
}

createCompiler();
createRunner();
/*
 * コードと盤面の間の区切り線。ドラッグ（または左右キー）で盤面側の幅を変え、ブラウザに保存する。
 * 幅は style.css の main の --result-width に設定する。
 */
function setResultWidth(width) {
    const main = document.querySelector('main');
    /* 3列（コード・区切り線）の間の隙間2つ分も差し引く */
    const gaps = parseFloat(getComputedStyle(main).columnGap) * 2;
    const max = main.clientWidth - MIN_RESULT_WIDTH - $('splitter').offsetWidth - gaps;
    const clamped = Math.round(Math.max(MIN_RESULT_WIDTH, Math.min(width, max)));
    main.style.setProperty('--result-width', `${clamped}px`);
    return clamped;
}

function setUpSplitter() {
    const splitter = $('splitter');
    const main = document.querySelector('main');
    const saved = Number(readStorage(RESULT_WIDTH_KEY));
    if (saved > 0) setResultWidth(saved);
    /* ウィンドウを狭めたとき、コード側が下限を下回らないように保存値の範囲で制限し直す */
    window.addEventListener('resize', () => setResultWidth(Number(readStorage(RESULT_WIDTH_KEY)) || 500));

    splitter.addEventListener('pointerdown', event => {
        splitter.setPointerCapture(event.pointerId);
        splitter.classList.add('dragging');
    });
    splitter.addEventListener('pointermove', event => {
        if (!splitter.hasPointerCapture(event.pointerId)) return;
        setResultWidth(main.getBoundingClientRect().right - event.clientX);
    });
    splitter.addEventListener('pointerup', event => {
        splitter.releasePointerCapture(event.pointerId);
        splitter.classList.remove('dragging');
        writeStorage(RESULT_WIDTH_KEY, String(splitter.nextElementSibling.offsetWidth));
    });
    splitter.addEventListener('keydown', event => {
        const step = { ArrowLeft: 20, ArrowRight: -20 }[event.key];
        if (!step) return;
        event.preventDefault();
        writeStorage(RESULT_WIDTH_KEY, String(setResultWidth(splitter.nextElementSibling.offsetWidth + step)));
    });
}

bindSelect($('language'), LANGUAGE_KEY, 'c');

setUpSplitter();
$('run').addEventListener('click', () => (running ? stop() : run()));
showStats({ state: 'コンパイラ読込中' });
