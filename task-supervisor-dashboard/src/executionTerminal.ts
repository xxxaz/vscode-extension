import type * as vscode from 'vscode';
import { ExecutionRunner, type RunnerResult } from './executionRunner.ts';
import { nodeExecutionProcess } from './nodeExecutionProcess.ts';
import {
    type PreparedExecution,
    type RecordConnection,
    recordCaptureLimits,
} from './recordConnection.ts';

// 制御文字は表示用だけ可視化する。DBへ保存する原文は変えない。
export function terminalText(text: string): string {
    return Array.from(text, (char) => {
        const code = char.charCodeAt(0);
        return (code < 32 && code !== 9 && code !== 10) ||
            (code >= 127 && code <= 159)
            ? `\\u${code.toString(16).padStart(4, '0')}`
            : char;
    })
        .join('')
        .replace(/\n/g, '\r\n');
}

export interface TerminalHost {
    emitter(): vscode.EventEmitter<string>;
    create(options: vscode.ExtensionTerminalOptions): vscode.Terminal;
}

// VS Codeの専用ターミナルは出力表示専用。sendTextやshellへの追加入力は使わない。
export function openExecutionTerminal(
    host: TerminalHost,
    connection: RecordConnection,
    context: PreparedExecution,
    options: {
        allowed(): Promise<boolean>;
        verifyLocation(): boolean;
        reserve(key: string): Promise<boolean>;
        status(message: string, failed: boolean): void;
        launch?: typeof nodeExecutionProcess;
    },
): { terminal: vscode.Terminal; result: Promise<RunnerResult> } {
    const writes = host.emitter();
    let opened = false,
        detached = false,
        running = false;
    let resolve!: (result: RunnerResult) => void;
    const result = new Promise<RunnerResult>((done) => {
        resolve = done;
    });
    const write = (value: string) => {
        if (!detached) writes.fire(terminalText(value));
    };
    const runner = new ExecutionRunner(
        connection.runner({
            allowed: options.allowed,
            reserveLocalLaunch: options.reserve,
            launch: (request) =>
                (options.launch ?? nodeExecutionProcess)(
                    request,
                    options.verifyLocation,
                ),
            status: (state, message) => {
                write(`\n[${state}] ${message}\n`);
                options.status(
                    message,
                    state === 'unknown' || state === 'refused',
                );
            },
            showSaved: (part) =>
                write(
                    `[保存済み ${part.sequence} ${part.stream}] ${part.text}`,
                ),
            warning: (message) => write(`\n[未保存あり] ${message}\n`),
        }),
        recordCaptureLimits,
    );
    const terminal = host.create({
        name: `監督 ${context.attempt.actionId} · ${context.attempt.attemptId.slice(0, 8)}`,
        pty: {
            onDidWrite: writes.event,
            open() {
                if (opened || detached) return;
                opened = true;
                write(
                    `依頼: ${context.attempt.actionId}\n実行ID: ${context.attempt.attemptId}\n依頼版: ${context.attempt.requestVersion}\n実行場所: DevContainer\n作業ディレクトリ: ${context.preview.workingDirectory}\n保存先: 監督DB execution-attempt:${context.attempt.attemptId}\n\n確認済みのコマンド全文:\n${context.attempt.command}\n\n`,
                );
                running = true;
                void runner.run(context).then(
                    (outcome) => {
                        const termination = outcome.facts?.termination;
                        const code =
                            termination?.kind === 'exit'
                                ? `終了コード: ${termination.code}`
                                : termination?.kind === 'signal'
                                  ? `終了シグナル: ${termination.signal}`
                                  : '終了結果: 不明';
                        write(
                            `\n${code}\n依頼の完了とは別です。自動再実行はしません。\n`,
                        );
                        running = false;
                        resolve(outcome);
                        if (detached) writes.dispose();
                    },
                    () => {
                        running = false;
                        options.status(
                            'ターミナル実行の結果が不明です。自動再実行しません',
                            true,
                        );
                        resolve({ state: 'unknown' });
                        if (detached) writes.dispose();
                    },
                );
            },
            close() {
                detached = true;
                // 表示を閉じても子をkillせず、DBへの保存を継続する。
                if (!running) writes.dispose();
                if (!opened) resolve({ state: 'cancelled' });
            },
        },
    });
    terminal.show();
    return { terminal, result };
}
