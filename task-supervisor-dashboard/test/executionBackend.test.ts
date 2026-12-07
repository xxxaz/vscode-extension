import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { executionBackend } from '../src/executionBackend.ts';
import { runtimeRelative } from '../src/runtimeFiles.ts';

const ops = [
    'execution.prepare',
    'execution.claim',
    'execution.started',
    'execution.output',
    'execution.finished',
];
test('正式正本と全実行capabilitiesがそろわなければ旧CLIに戻さず起動を拒否する', async () => {
    const root = await mkdtemp(join(tmpdir(), 't341-terminal-backend-'));
    try {
        const calls: string[][] = [];
        const run = async (args: string[]) => {
            calls.push(args);
            return JSON.stringify({
                schemaVersion: 1,
                authoritativeWrites: true,
                operations: ops.slice(1),
            });
        };
        await assert.rejects(executionBackend(root, run), /正式受付が未導入/);
        assert.equal(calls.length, 0);
        await mkdir(join(root, runtimeRelative), { recursive: true });
        await writeFile(
            join(root, runtimeRelative, 'authority.json'),
            JSON.stringify({
                schemaVersion: 1,
                mode: 'authoritative',
                epoch: 'e',
                migrationId: 'm',
                fingerprint: 'f',
            }),
        );
        await assert.rejects(executionBackend(root, run), /正式受付が未対応/);
        assert.deepEqual(calls, [['capabilities']]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
test('正式contextからwhereと本文を読み、対象外・添付資料・正本変更を拒否する', async () => {
    const root = await mkdtemp(join(tmpdir(), 't341-terminal-review-'));
    try {
        const path = join(root, runtimeRelative, 'authority.json');
        await mkdir(join(root, runtimeRelative), { recursive: true });
        const authority = {
            schemaVersion: 1,
            mode: 'authoritative',
            epoch: 'e',
            migrationId: 'm',
            fingerprint: 'f',
        };
        await writeFile(path, JSON.stringify(authority));
        const request = {
            taskId: 'T1',
            kind: 'execution',
            text: '依頼の全文',
            command: "printf '原文\\n'",
            executionWhere: 'devcontainer',
            doc: null as string | null,
        };
        const backend = await executionBackend(root, async (args) =>
            JSON.stringify(
                args[0] === 'capabilities'
                    ? {
                          schemaVersion: 1,
                          authoritativeWrites: true,
                          operations: ops,
                      }
                    : {
                          schemaVersion: 1,
                          actionId: 'U1',
                          requestVersion: 'a'.repeat(64),
                          taskVersion: 4,
                          request,
                      },
            ),
        );
        for (const where of ['devcontainer', 'either']) {
            request.executionWhere = where;
            assert.equal(
                (await backend.channel.review('U1')).command,
                request.command,
            );
        }
        for (const where of ['host', 'studio', 'console', '']) {
            request.executionWhere = where;
            await assert.rejects(
                backend.channel.review('U1'),
                /正式な依頼ではありません/,
            );
        }
        request.executionWhere = 'devcontainer';
        request.doc = 'not-fixed.md';
        await assert.rejects(backend.channel.review('U1'), /添付資料の固定版/);
        await writeFile(
            path,
            JSON.stringify({ ...authority, epoch: 'changed' }),
        );
        await assert.rejects(backend.guard(), /切替状態/);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('正式submitはqueuedを成功にせず適用結果・ID・版・recordを照合し、不明を保持する', async () => {
    const root = await mkdtemp(join(tmpdir(), 't341-terminal-submit-'));
    try {
        const dir = join(root, runtimeRelative, 'results');
        await mkdir(dir, { recursive: true });
        await writeFile(
            join(root, runtimeRelative, 'authority.json'),
            JSON.stringify({
                schemaVersion: 1,
                mode: 'authoritative',
                epoch: 'e',
                migrationId: 'm',
                fingerprint: 'f',
            }),
        );
        const command = {
            schemaVersion: 1 as const,
            commandId: 'operation',
            targetId: 'T1',
            expectedVersion: 0,
            source: 'fixture',
            type: 'execution.prepare' as const,
            payload: { actionId: 'U1', requestVersion: 'a'.repeat(64) },
        };
        const file = join(dir, 'operation.json');
        for (const mode of [
            'delay',
            'rejected',
            'id',
            'ack',
            'queued-id',
            'timeout',
        ]) {
            await rm(file, { force: true });
            let saved: NodeJS.Timeout | undefined;
            const backend = await executionBackend(root, async (args) => {
                if (args[0] === 'capabilities')
                    return JSON.stringify({
                        schemaVersion: 1,
                        authoritativeWrites: true,
                        operations: ops,
                    });
                assert.equal(args[0], 'submit');
                const submitted = JSON.parse(
                    await (await import('node:fs/promises')).readFile(
                        args[1],
                        'utf8',
                    ),
                );
                assert.deepEqual(submitted, command);
                const result = {
                    schemaVersion: 1,
                    commandId: mode === 'id' ? 'other' : 'operation',
                    status: mode === 'rejected' ? 'rejected' : 'applied',
                    code: mode === 'rejected' ? 'version-conflict' : 'ok',
                    message: 'fixture',
                    version: 1,
                    data:
                        mode === 'ack'
                            ? {}
                            : { record: { attemptId: 'attempt' } },
                };
                if (mode === 'delay')
                    saved = setTimeout(() => {
                        void writeFile(file, JSON.stringify(result));
                    }, 80);
                else if (mode !== 'timeout')
                    await writeFile(file, JSON.stringify(result));
                return JSON.stringify({
                    commandId: mode === 'queued-id' ? 'other' : 'operation',
                    status: 'queued',
                    resultPath: file,
                });
            });
            try {
                if (mode === 'delay')
                    assert.deepEqual(await backend.channel.submit(command), {
                        record: { attemptId: 'attempt' },
                        taskVersion: 1,
                    });
                else
                    await assert.rejects(
                        backend.channel.submit(command),
                        mode === 'rejected'
                            ? /fixture/
                            : mode === 'timeout'
                              ? /不明/
                              : /一致|確認/,
                    );
            } finally {
                if (saved) clearTimeout(saved);
            }
        }
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
