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
