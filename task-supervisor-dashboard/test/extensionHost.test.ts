import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';
import type { RecordRead, RecordReadResult } from '../src/contracts/records.ts';
import type { BoardUpdate } from '../src/dashboardTypes.ts';
import {
    command as fixtureCommand,
    fixture as recordFixture,
} from './recordFixture.ts';

async function waitFor(check: () => boolean) {
    for (let i = 0; i < 500; i++) {
        if (check()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw Error('ホスト応答の待機が期限を超えました');
}

test('実activateの回答準備とtoken照合を通して入力時版と回答原文を保存する', async () => {
    const app = await host('decision');
    try {
        await app.open();
        await app.refresh();
        const snap = app.updates.find(
            (u): u is Extract<BoardUpdate, { type: 'snapshot' }> =>
                u.type === 'snapshot',
        )!;
        const op = snap.snapshot.sections
            .flatMap((s) => s.cards)
            .flatMap((c) => c.operations)
            .find((o) => o.operation === 'answer')!;
        app.panels[0].webview.receive({
            type: 'prepare-answer',
            id: op.id,
            revision: op.revision,
        });
        await waitFor(() =>
            app.updates.some((u) => u.type === 'answer-prepared'),
        );
        const prepared = app.updates.find(
            (u): u is Extract<BoardUpdate, { type: 'answer-prepared' }> =>
                u.type === 'answer-prepared',
        )!;
        assert.equal(prepared.error, undefined);
        assert.match(prepared.contextToken!, /^[A-Za-z0-9_-]{32}$/);
        const raw = '  原文\n空白を維持  ';
        const registryFile = join(
            app.root,
            '.agents/ローカルタスク/監督/registry.json',
        );
        const original = await readFile(registryFile, 'utf8');
        for (const contextToken of [undefined, 'x'.repeat(32)]) {
            const before = app.updates.length;
            app.panels[0].webview.receive({
                type: 'operation',
                ...op,
                answer: raw,
                ...(contextToken ? { contextToken } : {}),
            });
            await waitFor(() =>
                app.updates
                    .slice(before)
                    .some((u) => u.type === 'status' && u.failed === true),
            );
            const calls = (
                await readFile(join(app.root, 'calls.jsonl'), 'utf8')
            )
                .trim()
                .split('\n')
                .map((v) => JSON.parse(v) as string[]);
            assert.equal(calls.filter((c) => c[0] === 'answer').length, 0);
        }
        app.panels[0].webview.receive({
            type: 'operation',
            ...op,
            answer: raw,
            contextToken: prepared.contextToken,
        });
        await waitFor(() =>
            app.messages.some((m) => m.includes('回答原文と完了')),
        );
        const registry = JSON.parse(
            await readFile(
                join(app.root, '.agents/ローカルタスク/監督/registry.json'),
                'utf8',
            ),
        );
        assert.equal(registry.actions[0].answers[0].answer, raw);
        assert.equal(
            registry.actions[0].answers[0].requestVersion,
            prepared.requestVersion,
        );
        assert.equal(registry.actions[0].answers[0].respondent, '試験利用者');
        await app.refresh();
        await waitFor(() =>
            app.updates.some(
                (u) =>
                    u.type === 'snapshot' &&
                    u.snapshot.closedDecisionIds?.includes(op.id) === true,
            ),
        );
        await writeFile(registryFile, original);
        await app.refresh();
        await waitFor(() => {
            const latest = app.updates
                .filter((u) => u.type === 'snapshot')
                .at(-1);
            return (
                latest?.type === 'snapshot' &&
                !latest.snapshot.closedDecisionIds?.includes(op.id) &&
                latest.snapshot.sections.some((s) =>
                    s.cards.some((c) =>
                        c.operations.some((o) => o.operation === 'answer'),
                    ),
                )
            );
        });
        const before = app.updates.length;
        app.panels[0].webview.receive({
            type: 'operation',
            ...op,
            answer: raw,
            contextToken: prepared.contextToken,
        });
        await waitFor(() =>
            app.updates
                .slice(before)
                .some((u) => u.type === 'status' && u.failed === true),
        );
        const calls = (await readFile(join(app.root, 'calls.jsonl'), 'utf8'))
            .trim()
            .split('\n')
            .map((v) => JSON.parse(v) as string[]);
        assert.equal(calls.filter((c) => c[0] === 'answer').length, 1);
    } finally {
        await app.close();
    }
});

test('実ホストで準備失敗または依頼更新後の回答を拒否しCLIへ書き込まない', async () => {
    for (const fail of [true, false]) {
        const app = await host('decision');
        try {
            await app.open();
            await app.refresh();
            const snap = app.updates.find(
                (u): u is Extract<BoardUpdate, { type: 'snapshot' }> =>
                    u.type === 'snapshot',
            )!;
            const op = snap.snapshot.sections
                .flatMap((s) => s.cards)
                .flatMap((c) => c.operations)
                .find((o) => o.operation === 'answer')!;
            if (fail) await writeFile(join(app.root, 'prepare-fail'), '1');
            app.panels[0].webview.receive({
                type: 'prepare-answer',
                id: op.id,
                revision: op.revision,
            });
            await waitFor(() =>
                app.updates.some((u) => u.type === 'answer-prepared'),
            );
            const ready = app.updates.find(
                (u): u is Extract<BoardUpdate, { type: 'answer-prepared' }> =>
                    u.type === 'answer-prepared',
            )!;
            if (fail) assert.match(ready.error!, /準備/);
            else {
                const file = join(
                    app.root,
                    '.agents/ローカルタスク/監督/registry.json',
                );
                const registry = JSON.parse(await readFile(file, 'utf8'));
                registry.actions[0].text = '更新した依頼';
                await writeFile(file, JSON.stringify(registry));
            }
            const before = app.updates.length;
            app.panels[0].webview.receive({
                type: 'operation',
                ...op,
                answer: '原文',
                contextToken: ready.contextToken ?? 'x'.repeat(32),
            });
            await waitFor(() =>
                app.updates
                    .slice(before)
                    .some((u) => u.type === 'status' && u.failed === true),
            );
            const calls = (
                await readFile(join(app.root, 'calls.jsonl'), 'utf8')
            )
                .trim()
                .split('\n')
                .map((v) => JSON.parse(v) as string[]);
            assert.equal(calls.filter((c) => c[0] === 'answer').length, 0);
        } finally {
            await app.close();
        }
    }
});

const require = createRequire(import.meta.url);
const bundle = buildSync({
    entryPoints: [
        fileURLToPath(new URL('../src/extension.ts', import.meta.url)),
    ],
    platform: 'node',
    format: 'cjs',
    bundle: true,
    external: ['vscode', './executionBackend.ts'],
    write: false,
}).outputFiles[0].text;

const command = [
    "  printf '%s\\n' '$VALUE | & >' \\",
    '    "$(printf test)"  ',
    '',
].join('\n');

async function host(
    mode:
        | 'normal'
        | 'retry'
        | 'removed'
        | 'untrusted'
        | 'decision'
        | 'execution'
        | 'execution-cancel',
    clipboardError?: Error,
) {
    const root = await mkdtemp(join(tmpdir(), 't341-panel-host-'));
    if (
        mode === 'normal' ||
        mode === 'decision' ||
        mode.startsWith('execution')
    ) {
        const ledger = join(root, '.agents', 'ローカルタスク', '監督');
        await mkdir(ledger, { recursive: true });
        await writeFile(
            join(ledger, 'registry.json'),
            JSON.stringify({
                version: 1,
                tasks: [],
                actions: [
                    {
                        id: mode.startsWith('execution') ? 'U1' : 'U341',
                        kind: mode === 'decision' ? 'decision' : 'execution',
                        ...(mode === 'decision' || mode.startsWith('execution')
                            ? { taskId: 'T1' }
                            : {}),
                        ...(mode.startsWith('execution')
                            ? { executionWhere: 'devcontainer' }
                            : {}),
                        text: 'コピーの確認',
                        command: mode.startsWith('execution')
                            ? fixtureCommand
                            : command,
                        done: false,
                        createdAt: 1,
                    },
                ],
            }),
        );
    }
    const board = join(root, 'fixture-board.cjs');
    if (mode === 'decision')
        await writeFile(
            board,
            `
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.CLAUDE_PROJECT_DIR;
const file = path.join(root, '.agents/ローカルタスク/監督/registry.json');
const args = process.argv.slice(2);
const registry = JSON.parse(fs.readFileSync(file));
const row = registry.actions[0];
fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(args)+'\\n');
if(args[0] === 'answer-context') {
  if(fs.existsSync(path.join(root, 'prepare-fail'))) throw Error('試験の準備失敗');
  console.log(JSON.stringify({schemaVersion:1, actionId:row.id, requestVersion:'a'.repeat(64), document:null, request:{text:row.text,doc:null}}));
} else if(args[0] === 'answer') {
  const value = key => args[args.indexOf(key)+1];
  row.done = true;
  row.answers = [{commandId:value('--command-id'),answer:value('--answer'),respondent:value('--respondent'),requestVersion:value('--request-version')}];
  fs.writeFileSync(file, JSON.stringify(registry));
} else throw Error('想定外の試験コマンド');
`,
        );
    const uri = (path: string) => ({
        scheme: 'file',
        fsPath: path,
        toString: () => `file://${path}`,
    });
    const folder = { name: '監督', index: 0, uri: uri(root) };
    const messages: string[] = [];
    const updates: BoardUpdate[] = [];
    const clipboardWrites: string[] = [];
    const commands = new Map<string, () => Promise<void>>();
    const panels: {
        disposed: boolean;
        webview: { html: string; receive(value: unknown): void };
        dispose(): void;
    }[] = [];
    const subscriptions: { dispose(): void }[] = [];
    let initializes = 0;
    let reads = 0;
    const disposable = () => ({ dispose() {} });
    const workspace = {
        openTextDocument: async (value: { content: string }) => ({
            getText: () => value.content,
        }),
        getConfiguration() {
            return {
                get(key: string, fallback: string) {
                    return key === 'boardPath'
                        ? board
                        : key === 'nodePath'
                          ? process.execPath
                          : key === 'runtimeCliPath'
                            ? 'fixture-runtime.ts'
                            : fallback;
                },
            };
        },
        workspaceFolders: [folder],
        isTrusted: true,
        createFileSystemWatcher() {
            initializes++;
            if (mode === 'retry' && initializes === 1)
                throw new Error('初回だけ監視を開始できません');
            if (mode === 'removed') workspace.workspaceFolders = [];
            if (mode === 'untrusted') workspace.isTrusted = false;
            return {
                dispose() {},
                onDidCreate: disposable,
                onDidChange: disposable,
                onDidDelete: disposable,
            };
        },
    };
    const record = recordFixture();
    record.channel.review = async (actionId) => ({
        targetId: 'T1',
        input: { actionId, requestVersion: 'request-version' },
        command: fixtureCommand,
        description: 'コピーの確認',
        executionWhere: 'devcontainer',
        taskVersion: 10 + record.commands.length,
    });
    const pieces: import('../src/contracts/records.ts').ExecutionOutput[] = [];
    const originalRead = record.channel.read;
    record.channel.read = async <Q extends RecordRead>(
        q: Q,
    ): Promise<RecordReadResult<Q['type']>> =>
        q.type === 'execution.output.read'
            ? ({
                  rows: pieces.filter((p) => p.seq > q.afterSeq),
                  nextSeq: pieces.length,
                  more: false,
                  integrity: 'complete',
              } as RecordReadResult<Q['type']>)
            : originalRead(q);
    record.setSubmit((c) => {
        const state = record.value.state;
        if (c.type === 'execution.prepare')
            return { attemptId: record.attempt.attemptId };
        if (c.type === 'execution.claim') {
            state.status = 'launching';
            return { status: 'launching' };
        }
        if (c.type === 'execution.started') {
            state.status = 'running';
            return { status: 'running' };
        }
        if (c.type === 'execution.output') {
            const p = c.payload;
            state.lastSeq = p.seq;
            state.capturedBytes += Buffer.byteLength(p.body);
            pieces.push({
                attemptId: p.attemptId,
                seq: p.seq,
                stream: p.stream,
                body: p.body,
                capturedAt: p.capturedAt,
                storedAt: Date.now(),
                utf8Bytes: Buffer.byteLength(p.body),
                sha256: require('node:crypto')
                    .createHash('sha256')
                    .update(p.body)
                    .digest('hex'),
            });
            return { seq: p.seq, stored: true };
        }
        if (c.type === 'execution.finished') {
            state.status = 'ended';
            state.result = {
                outcome: c.payload.outcome,
                exitCode: c.payload.exitCode,
                signal: c.payload.signal,
            };
            state.observedLastSeq = c.payload.lastSeq;
            state.integrity = c.payload.complete ? 'complete' : 'incomplete';
            state.missingStdoutBytes = c.payload.missingStdoutBytes;
            state.missingStderrBytes = c.payload.missingStderrBytes;
            return { status: 'ended' };
        }
        throw Error('未知のfixture操作');
    });
    const terminalOutputs: string[] = [];
    const confirmations: string[] = [];
    let terminals = 0;
    const api = {
        workspace,
        env: {
            remoteName: mode.startsWith('execution')
                ? 'dev-container'
                : undefined,
            clipboard: {
                async writeText(value: string) {
                    clipboardWrites.push(value);
                    if (clipboardError) throw clipboardError;
                },
            },
        },
        Uri: {
            joinPath: (base: ReturnType<typeof uri>, ...parts: string[]) =>
                uri(join(base.fsPath, ...parts)),
        },
        RelativePattern: class {},
        EventEmitter: class {
            listeners = new Set<(v: string) => void>();
            event = (fn: (v: string) => void) => {
                this.listeners.add(fn);
                return disposable();
            };
            fire(v: string) {
                for (const fn of this.listeners) fn(v);
            }
            dispose() {
                this.listeners.clear();
            }
        },
        ViewColumn: { One: 1 },
        commands: {
            registerCommand(id: string, callback: () => Promise<void>) {
                commands.set(id, callback);
                return disposable();
            },
        },
        window: {
            showInputBox: async () => '試験利用者',
            showWarningMessage: async (
                _message: string,
                options: { detail?: string },
            ) => {
                confirmations.push(options.detail ?? '');
                return mode === 'execution-cancel'
                    ? '取消'
                    : mode === 'execution'
                      ? '実行する'
                      : '記録する';
            },
            showTextDocument: async () => {},
            createTerminal(options: import('vscode').ExtensionTerminalOptions) {
                terminals++;
                options.pty.onDidWrite((text) => terminalOutputs.push(text));
                return {
                    show() {
                        options.pty.open(undefined);
                    },
                };
            },
            showInformationMessage(message: string) {
                messages.push(message);
            },
            registerWebviewViewProvider: disposable,
            registerWebviewPanelSerializer: disposable,
            showErrorMessage(message: string) {
                messages.push(message);
            },
            createWebviewPanel() {
                const listeners = new Set<() => void>();
                let onMessage: ((value: unknown) => void) | undefined;
                const panel = {
                    title: '',
                    disposed: false,
                    webview: {
                        html: '',
                        cspSource: 'vscode-webview://test',
                        options: {},
                        postMessage(value: BoardUpdate) {
                            updates.push(value);
                        },
                        onDidReceiveMessage(
                            callback: (value: unknown) => void,
                        ) {
                            onMessage = callback;
                            return {
                                dispose() {
                                    onMessage = undefined;
                                },
                            };
                        },
                        receive(value: unknown) {
                            assert.ok(onMessage);
                            onMessage(value);
                        },
                        asWebviewUri: (value: unknown) => value,
                    },
                    onDidDispose(callback: () => void) {
                        listeners.add(callback);
                        return {
                            dispose() {
                                listeners.delete(callback);
                            },
                        };
                    },
                    dispose() {
                        if (panel.disposed) return;
                        panel.disposed = true;
                        for (const callback of [...listeners]) callback();
                    },
                    reveal() {},
                };
                panels.push(panel);
                return panel;
            },
        },
    };
    const module = { exports: {} as { activate(context: unknown): void } };
    runInNewContext(bundle, {
        module,
        exports: module.exports,
        process,
        Buffer,
        console,
        URL,
        TextEncoder,
        TextDecoder,
        structuredClone,
        setTimeout,
        clearTimeout,
        require: (id: string) => {
            if (id === 'vscode') return api;
            if (id === './executionBackend.ts')
                return {
                    executionBackend: async () => ({
                        channel: record.channel,
                        guard: async () => {},
                    }),
                };
            if (id === 'node:fs/promises')
                return {
                    ...require(id),
                    readFile: (...args: unknown[]) => {
                        reads++;
                        return require(id).readFile(...args);
                    },
                };
            return require(id);
        },
    });
    const localState = new Map<string, unknown>();
    module.exports.activate({
        subscriptions,
        extensionUri: uri(root),
        workspaceState: {
            get(key: string) {
                return localState.get(key);
            },
            update: async (key: string, value: unknown) => {
                localState.set(key, value);
            },
        },
    });
    return {
        root,
        panels,
        terminalOutputs,
        confirmations,
        record,
        get terminals() {
            return terminals;
        },
        messages,
        clipboardWrites,
        updates,
        revokeTrust() {
            workspace.isTrusted = false;
        },
        get initializes() {
            return initializes;
        },
        get reads() {
            return reads;
        },
        open: async () => {
            const open = commands.get('xxxaz.task-supervisor.open');
            assert.ok(open);
            await open();
        },
        refresh: async () => {
            const refresh = commands.get('xxxaz.task-supervisor.refresh');
            assert.ok(refresh);
            await refresh();
            await new Promise((resolve) => setTimeout(resolve, 30));
        },
        close: async () => {
            for (const panel of panels) panel.dispose();
            for (const subscription of subscriptions) subscription.dispose();
            await rm(root, { recursive: true, force: true });
        },
    };
}

async function copyCommand(app: Awaited<ReturnType<typeof host>>) {
    const update = app.updates.find((value) => value.type === 'snapshot');
    const card = update?.snapshot.sections
        .flatMap((section) => section.cards)
        .find((value) => value.id === 'U341');
    assert.ok(card?.command);
    const { id, revision } = card.command;
    app.panels[0].webview.receive({ type: 'copy-command', id, revision });
    await setImmediate();
    return app.updates.filter((value) => value.type === 'status');
}

test('実activateの監視初期化失敗から再度開くと再試行し、未処理rejectを残さない', async () => {
    const app = await host('retry');
    try {
        await app.open();
        assert.equal(app.panels[0].disposed, true);
        await app.open();
        assert.equal(app.initializes, 2);
        assert.match(app.panels[1].webview.html, /data-workspace-uri=/);
        assert.equal(app.messages.length, 1);
    } finally {
        await app.close();
    }
});

for (const mode of ['removed', 'untrusted'] as const) {
    test(`実activateの非同期初期化中に${mode === 'removed' ? 'ルートを除外' : '信頼を解除'}したら購読と原票読取りの前に拒否する`, async () => {
        const app = await host(mode);
        try {
            await app.open();
            assert.equal(app.panels[0].disposed, true);
            assert.equal(app.panels[0].webview.html, '');
            assert.equal(app.reads, 0);
            assert.equal(app.messages.length, 1);
            await app.refresh();
            assert.equal(app.reads, 0);
        } finally {
            await app.close();
        }
    });
}

test('実activateで一覧のコマンド原文をコピーし、成功を表示する', async () => {
    const app = await host('normal');
    try {
        await app.open();
        const statuses = await copyCommand(app);
        assert.deepEqual(app.clipboardWrites, [command]);
        const status = statuses.at(-1);
        assert.equal(status?.state, 'success');
        assert.match(status.message, /U341 のコマンドをコピーしました/);
    } finally {
        await app.close();
    }
});

test('実activateでクリップボードへの書込みに失敗したらエラーを表示する', async () => {
    const app = await host(
        'normal',
        new Error('クリップボードが利用できません'),
    );
    try {
        await app.open();
        const statuses = await copyCommand(app);
        assert.deepEqual(app.clipboardWrites, [command]);
        assert.equal(
            statuses.some((status) => status.state === 'success'),
            false,
        );
        const status = statuses.at(-1);
        assert.equal(status?.state, 'error');
        assert.match(status.message, /クリップボードが利用できません/);
    } finally {
        await app.close();
    }
});

test('実activateで一覧を開いた後に信頼を解除したらコピーを拒否する', async () => {
    const app = await host('normal');
    try {
        await app.open();
        app.revokeTrust();
        const statuses = await copyCommand(app);
        assert.deepEqual(app.clipboardWrites, []);
        const status = statuses.at(-1);
        assert.equal(status?.state, 'error');
        assert.match(status.message, /ワークスペースの信頼が解除されました/);
    } finally {
        await app.close();
    }
});

test('実activateは所在未確認の実行を無効にし、本文確認取消ではprepareも起動もしない', async () => {
    for (const mode of ['normal', 'execution-cancel'] as const) {
        const app = await host(mode);
        try {
            await app.open();
            app.panels[0].webview.receive({ type: 'ready' });
            await waitFor(() =>
                app.updates.some((u) => u.type === 'execution-availability'),
            );
            const available = app.updates.find(
                (u) => u.type === 'execution-availability',
            );
            assert.equal(
                available?.type === 'execution-availability' &&
                    available.available,
                mode === 'execution-cancel',
            );
            if (mode === 'execution-cancel') {
                const snap = app.updates.find((u) => u.type === 'snapshot');
                assert(snap?.type === 'snapshot');
                const row = snap.snapshot.sections
                    .flatMap((s) => s.cards)
                    .find((c) => c.execution)!;
                app.panels[0].webview.receive({
                    type: 'execute',
                    ...row.execution,
                });
                await waitFor(() =>
                    app.updates.some(
                        (u) =>
                            u.type === 'execution-status' &&
                            u.message.includes('取り消'),
                    ),
                );
                assert.equal(app.record.commands.length, 0);
                assert.equal(app.terminals, 0);
            }
        } finally {
            await app.close();
        }
    }
});
test('実activateの行実行から全文確認・専用terminal・実Bash・保存後終了表示へ接続する', async () => {
    const app = await host('execution');
    try {
        await app.open();
        app.panels[0].webview.receive({ type: 'ready' });
        await waitFor(() =>
            app.updates.some((u) => u.type === 'execution-availability'),
        );
        const snap = app.updates.find((u) => u.type === 'snapshot');
        assert(snap?.type === 'snapshot');
        const row = snap.snapshot.sections
            .flatMap((s) => s.cards)
            .find((c) => c.execution)!;
        app.panels[0].webview.receive({ type: 'execute', ...row.execution });
        await waitFor(() =>
            app.updates.some(
                (u) =>
                    u.type === 'execution-status' &&
                    (u.message.includes('実行結果は専用') ||
                        u.message.includes('実行できませんでした')),
            ),
        ).catch((error) => {
            throw Error(
                String(error) +
                    JSON.stringify({
                        updates: app.updates,
                        terminal: app.terminalOutputs,
                        commands: app.record.commands,
                    }),
            );
        });
        assert.equal(
            app.updates.some(
                (u) =>
                    u.type === 'execution-status' &&
                    u.message.includes('実行できませんでした'),
            ),
            false,
            JSON.stringify(app.updates),
        );
        assert.equal(app.terminals, 1);
        assert.match(app.confirmations[0], /コピーの確認/);
        assert(app.confirmations[0].includes(fixtureCommand));
        assert.match(app.terminalOutputs.join(''), /保存済み/);
        assert.match(app.terminalOutputs.join(''), /終了コード: 0/);
        assert.deepEqual(
            app.record.commands
                .map((c) => c.type)
                .filter((x) => x !== 'execution.output'),
            [
                'execution.prepare',
                'execution.claim',
                'execution.started',
                'execution.finished',
            ],
        );
    } finally {
        await app.close();
    }
});
