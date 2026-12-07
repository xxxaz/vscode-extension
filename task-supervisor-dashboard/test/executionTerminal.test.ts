import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProcessObservation, RunnerPort } from '../src/executionRunner.ts';
import {
    openExecutionTerminal,
    terminalText,
} from '../src/executionTerminal.ts';
import type {
    PreparedExecution,
    RecordConnection,
} from '../src/recordConnection.ts';
import { terminalFixture } from './terminalFixture.ts';

test('専用ターミナルは全文と保存先を表示し、保存後の両streamと非zeroを示す', async () => {
    const f = terminalFixture();
    const context = {
        attempt: {
            actionId: 'U1',
            attemptId: 'one',
            requestVersion: 'a'.repeat(64),
            command: "printf '確認\\n'",
        },
        preview: {
            workingDirectory: '/workspace',
            command: "printf '確認\\n'",
            requestLabel: 'U1',
            documents: [],
        },
    } as unknown as PreparedExecution;
    let launches = 0;
    const statuses: string[] = [];
    const output = new Map<
        number,
        import('../src/executionCapture.ts').ObservedOutput
    >();
    const connection = {
        runner(
            ui: Parameters<RecordConnection['runner']>[0],
        ): RunnerPort<PreparedExecution, PreparedExecution> {
            return {
                ...ui,
                key: () => 'one',
                preview: (c) => c.preview,
                confirm: async () => true,
                claimedKey: () => 'one',
                claimedPreview: (c) => c.preview,
                claim: async (c) => c,
                started: async () => {},
                output: () => ({
                    append: async (p) => {
                        output.set(p.sequence, p);
                        return p.sequence;
                    },
                    readSaved: async (seq) => {
                        const saved = output.get(seq);
                        if (!saved) throw Error('未保存');
                        return saved;
                    },
                    showSaved: ui.showSaved,
                    warning: ui.warning,
                }),
                finished: async (_c, facts) => {
                    saved = facts;
                },
                readFinished: async () => {
                    if (!saved) throw Error('終了未記録');
                    return saved;
                },
            };
        },
    } as RecordConnection;
    let saved: import('../src/executionRunner.ts').ExecutionFacts | undefined;
    const opened = openExecutionTerminal(f.host, connection, context, {
        allowed: async () => true,
        verifyLocation: () => true,
        reserve: async () => true,
        status: (s) => statuses.push(s),
        launch: () => {
            launches++;
            return {
                observations: {
                    async *[Symbol.asyncIterator]() {
                        yield {
                            kind: 'spawned',
                            processIdentity: 'p',
                            startedAt: 1,
                        } as ProcessObservation;
                        yield {
                            kind: 'output',
                            stream: 'stdout',
                            bytes: new TextEncoder().encode('標準出力\n'),
                        } as ProcessObservation;
                        yield {
                            kind: 'output',
                            stream: 'stderr',
                            bytes: new TextEncoder().encode('標準エラー\n'),
                        } as ProcessObservation;
                        yield {
                            kind: 'closed',
                            code: 7,
                            signal: null,
                        } as ProcessObservation;
                    },
                },
                [Symbol.dispose]() {},
            };
        },
    });
    f.options.pty.open(undefined);
    assert.equal((await opened.result).state, 'ended');
    assert.equal(launches, 1);
    assert.match(f.output.join(''), /確認/);
    assert.match(f.output.join(''), /execution-attempt:one/);
    assert.match(f.output.join(''), /保存済み 1 stdout/);
    assert.match(f.output.join(''), /保存済み 2 stderr/);
    assert.match(f.output.join(''), /終了コード: 7/);
    f.options.pty.close();
    assert.equal(f.disposeCount, 1);
    assert(statuses.length > 0);
});
test('ターミナルへの制御文字を可視化しOSCなどを実行させない', () => {
    assert.equal(
        terminalText('A\u001b]52;c;原文\u0007\nB\rC'),
        'A\\u001b]52;c;原文\\u0007\r\nB\\u000dC',
    );
});
