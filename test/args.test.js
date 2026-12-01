import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitArgs } from '../src/args.js';

test('空白で区切る', () => {
    assert.deepEqual(splitArgs('  1 two   3 '), ['1', 'two', '3']);
    assert.deepEqual(splitArgs(''), []);
});

test('引用符で囲んだ部分は1つの引数にする', () => {
    assert.deepEqual(splitArgs(`"a b" 'c d' ""`), ['a b', 'c d', '']);
    assert.deepEqual(splitArgs('x"y z"w'), ['xy zw']);
});
