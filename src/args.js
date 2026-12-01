/*
 * 引数の文字列を空白で区切る。"..." と '...' で囲んだ部分は空白を含めて1つの引数にする。
 * 空白を挟まずに続く部分（a"b c"）は1つの引数に連結する。
 */
export function splitArgs(text) {
    const args = [];
    let current = null;
    let end = -1;
    for (const match of text.matchAll(/"([^"]*)"|'([^']*)'|[^\s"']+/g)) {
        const part = match[1] ?? match[2] ?? match[0];
        if (current !== null && match.index === end) {
            current += part;
        } else {
            if (current !== null) args.push(current);
            current = part;
        }
        end = match.index + match[0].length;
    }
    if (current !== null) args.push(current);
    return args;
}
