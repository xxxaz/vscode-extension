import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AnswerPreparations } from '../src/answerPreparation.ts';
import type { AnswerContext } from '../src/boardClient.ts';

const context = (id: string): AnswerContext => ({
    schemaVersion: 1,
    actionId: id,
    requestVersion: 'a'.repeat(64),
    document: null,
    request: { text: '依頼', doc: null },
});

test('準備前に100件分を予約し、並行101件目を読取り前に拒否する', async () => {
    const cache = new AnswerPreparations();
    const release: (() => void)[] = [];
    const pending = Array.from({ length: 100 }, (_, index) =>
        cache.prepare(
            `U${index}`,
            '版',
            () =>
                new Promise<AnswerContext>((resolve) =>
                    release.push(() => resolve(context(`U${index}`))),
                ),
        ),
    );
    let reads = 0;
    await assert.rejects(
        cache.prepare('U101', '版', async () => {
            reads++;
            return context('U101');
        }),
        /上限/,
    );
    assert.equal(reads, 0);
    for (const resolve of release) resolve();
    await Promise.all(pending);
    const previous = cache.get('U0')!;
    const replaced = await cache.prepare('U0', '新しい版', async () =>
        context('U0'),
    );
    assert.notEqual(previous.token, replaced.token);
    cache.delete('U0');
    await cache.prepare('U101', '版', async () => context('U101'));
    assert(cache.get('U101'));
});

test('同じ判断の重複準備と失敗時の枠解放を共通の予約状態で扱う', async () => {
    const cache = new AnswerPreparations(1);
    let resolve!: (value: AnswerContext) => void;
    const first = cache.prepare(
        'U1',
        '版',
        () =>
            new Promise((r) => {
                resolve = r;
            }),
    );
    await assert.rejects(
        cache.prepare('U1', '版', async () => context('U1')),
        /準備中/,
    );
    resolve(context('U1'));
    await first;
    await assert.rejects(
        cache.prepare('U1', '版', async () => {
            throw Error('読取り失敗');
        }),
        /読取り失敗/,
    );
    await cache.prepare('U2', '版', async () => context('U2'));
    assert(cache.get('U2'));
});

test('準備中に終了した判断の遅い応答を公開せず、新しい予約を消さない', async () => {
    const cache = new AnswerPreparations(1);
    let resolve!: (value: AnswerContext) => void;
    const previous = cache.prepare(
        'U1',
        '版',
        () =>
            new Promise((r) => {
                resolve = r;
            }),
    );
    const rejected = assert.rejects(previous, /失効/);
    cache.delete('U1');
    const current = await cache.prepare('U1', '新しい版', async () =>
        context('U1'),
    );
    resolve(context('U1'));
    await rejected;
    assert.equal(cache.get('U1')?.token, current.token);
});
