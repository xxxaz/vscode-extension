import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ExecutionController } from '../src/executionController.ts';
import { KnownRecordRejection } from '../src/recordConnection.ts';
import { command, fixture } from './recordFixture.ts';

function setup() {
    const f = fixture();
    const values = new Map<string, unknown>();
    const state = {
        get: <T>(key: string) => values.get(key) as T | undefined,
        set: async (key: string, value: unknown) => {
            if (value === undefined) values.delete(key);
            else values.set(key, value);
        },
    };
    const action = {
        id: 'U1',
        taskId: 'T1',
        kind: 'execution' as const,
        executionWhere: 'devcontainer' as const,
        text: '旧本文',
        command,
        done: false,
    };
    const original = f.channel.review;
    f.channel.review = async (id) => ({
        ...(await original(id)),
        description: action.text,
        executionWhere: action.executionWhere,
    });
    const ui = {
        allowed: () => true,
        confirm: async () => true,
        terminals: {
            emitter() {
                throw Error('起動不可');
            },
            create() {
                throw Error('起動不可');
            },
        },
        status() {},
    };
    return {
        ...f,
        state,
        values,
        action,
        ui,
        backend: { channel: f.channel, guard: async () => {} },
    };
}
test('command同値でも正式本文またはwhereが改訂されたら準備も確認も開始しない', async () => {
    for (const changed of [
        { description: '新本文' },
        { executionWhere: 'either' as const },
    ]) {
        const f = setup(),
            read = f.channel.review;
        f.channel.review = async (id) => ({ ...(await read(id)), ...changed });
        let confirms = 0;
        await assert.rejects(
            new ExecutionController(f.state).run(
                f.action,
                '/fixture',
                f.backend,
                {
                    ...f.ui,
                    confirm: async () => {
                        confirms++;
                        return true;
                    },
                },
            ),
            /依頼の版が変わりました/,
        );
        assert.equal(confirms, 0);
        assert.equal(f.commands.length, 0);
        assert.equal(f.values.size, 0);
    }
});
test('確認後の改訂は未送信のまま拒否し参照を残さず、最新版を確認し直せる', async () => {
    const f = setup(),
        read = f.channel.review;
    let requestVersion = 'request-version';
    f.channel.review = async (id) => {
        const v = await read(id);
        return { ...v, input: { ...v.input, requestVersion } };
    };
    const controller = new ExecutionController(f.state);
    await assert.rejects(
        controller.run(f.action, '/fixture', f.backend, {
            ...f.ui,
            confirm: async (preview) => {
                assert.equal(preview.description, '旧本文');
                requestVersion = 'new-version';
                return true;
            },
        }),
        /確認後に依頼版/,
    );
    assert.equal(f.commands.length, 0);
    assert.equal(f.values.size, 0);
    assert.equal(
        await controller.run(f.action, '/fixture', f.backend, {
            ...f.ui,
            confirm: async () => false,
        }),
        undefined,
    );
});
test('準備の正式な非適用拒否だけは参照を解放し、結果不明の参照は保持する', async () => {
    for (const known of [true, false]) {
        const f = setup();
        f.setSubmit(() => {
            throw known
                ? new KnownRecordRejection('正式拒否')
                : Error('応答不明');
        });
        await assert.rejects(
            new ExecutionController(f.state).run(
                f.action,
                '/fixture',
                f.backend,
                f.ui,
            ),
        );
        assert.equal(f.values.size, known ? 0 : 1);
        if (!known)
            await assert.rejects(
                new ExecutionController(f.state).run(
                    f.action,
                    '/fixture',
                    f.backend,
                    f.ui,
                ),
                /自動で再実行/,
            );
    }
});

test('参照保存後の正式guard例外も未送信として解放し、明示の再確認を許す', async () => {
    const f = setup();
    let failed = false;
    f.backend.guard = async () => {
        if (f.values.size && !failed) {
            failed = true;
            throw Error('正式capabilityの読取り失敗');
        }
    };
    const controller = new ExecutionController(f.state);
    await assert.rejects(
        controller.run(f.action, '/fixture', f.backend, f.ui),
        /送信する前に停止/,
    );
    assert.equal(f.values.size, 0);
    assert.equal(f.commands.length, 0);
    assert.equal(
        await controller.run(f.action, '/fixture', f.backend, {
            ...f.ui,
            confirm: async () => false,
        }),
        undefined,
    );
});
