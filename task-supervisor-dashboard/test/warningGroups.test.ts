import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupWarnings } from '../src/warningGroups.ts';

test('GitHub ActionsはPR/run番号だけ違う同じjobとannotationを集約する', () => {
    const messages = [1, 2, 3].map(
        (n) =>
            `GitHub Actions PR #${n}: build: failure / annotation: 型が一致しません https://github.com/example/project/actions/runs/${n}/job/${n + 10}`,
    );
    const [group] = groupWarnings(messages);
    assert.equal(group.count, 3);
    assert.deepEqual(group.targets, ['PR #1', 'PR #2', 'PR #3']);
    assert.deepEqual(group.messages, messages);
    assert.equal(groupWarnings(messages).length, 1);
    assert.equal(groupWarnings(messages.slice(1))[0].key, group.key);
});

test('job・annotation・HTTP code・repoが異なる警告は同一化しない', () => {
    const messages = [
        'GitHub Actions PR #1: build: failure exit 1',
        'GitHub Actions PR #2: test: failure exit 1',
        'GitHub Actions PR #3: build: failure exit 2',
        'GitHub Actions PR #4: annotation: 型が一致しません',
        'GitHub Actions PR #5: annotation: ファイルがありません',
        'GitHub PR #6 取得失敗: HTTP 403',
        'GitHub PR #7 取得失敗: HTTP 404',
        'GitHub Actions PR #8: https://github.com/example/one/actions/runs/1',
        'GitHub Actions PR #9: https://github.com/example/two/actions/runs/1',
    ];
    assert.equal(groupWarnings(messages).length, messages.length);
});

test('取得失敗のbatch内対象一覧だけ変わっても同じ原因のkeyを保持する', () => {
    const first = [
        'GitHub ブランチ feature/one 取得失敗: merge/one bugfix/two: ETIMEDOUT / SIGTERM / document/three: 全バッチ合計の取得期限60秒を超過',
        'GitHub ブランチ bugfix/two 取得失敗: merge/one bugfix/two: ETIMEDOUT / SIGTERM / document/three: 全バッチ合計の取得期限60秒を超過',
    ];
    const second = [
        'GitHub ブランチ document/four 取得失敗: document/four: ETIMEDOUT / SIGTERM / test/five: 全バッチ合計の取得期限60秒を超過',
    ];
    const [group] = groupWarnings(first);
    assert.equal(groupWarnings(first).length, 1);
    assert.equal(group.count, 2);
    assert.deepEqual(group.messages, first);
    assert.equal(groupWarnings(second)[0].key, group.key);
    assert.equal(
        groupWarnings([...first, first[0].replace('ETIMEDOUT', 'HTTP 403')])
            .length,
        2,
    );
});

test('見つからないセッションは単一行のID一覧も対象件数として数える', () => {
    const messages = [
        '見つからないセッション claude:aaa claude:bbb codex:ccc',
        '見つからないセッション claude:aaa claude:ddd',
    ];
    const [group] = groupWarnings(messages);
    assert.equal(groupWarnings(messages).length, 1);
    assert.equal(group.count, 4);
    assert.deepEqual(group.targets, [
        'claude:aaa',
        'claude:bbb',
        'codex:ccc',
        'claude:ddd',
    ]);
    assert.deepEqual(group.messages, messages);
});

test('未知形式は同文以外をまとめず、空文字も詳細に保持する', () => {
    const messages = [
        '未対応 #1',
        '未対応 #2',
        '未対応 #1',
        '',
        '見つからないセッション 不正な形式',
    ];
    const groups = groupWarnings(messages);
    assert.equal(groups.length, 4);
    assert.equal(groups[0].count, 2);
    assert.deepEqual(groups[0].messages, ['未対応 #1', '未対応 #1']);
    assert.equal(groups[2].messages[0], '');
    assert.equal(groups[3].count, 1);
    assert.deepEqual(groups[3].targets, []);
    assert.deepEqual(groupWarnings([]), []);
});

test('長文は要約に省略を示すが詳細の改行と全文を切り詰めない', () => {
    const message = `GitHub Actions PR #1: build: ${'長文'.repeat(200)}\n次の行も原文`;
    const [group] = groupWarnings([message]);
    assert(group.title.endsWith('…'));
    assert(!group.title.includes('\n'));
    assert.deepEqual(group.messages, [message]);
});
