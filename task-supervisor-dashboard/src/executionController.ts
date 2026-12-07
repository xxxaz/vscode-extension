import type { ClientState } from './backend.ts';
import type { Action } from './boardClient.ts';
import { KnownNotApplied } from './executionCapture.ts';
import type { ExecutionPreview } from './executionRunner.ts';
import {
    openExecutionTerminal,
    type TerminalHost,
} from './executionTerminal.ts';
import { type RecordChannel, RecordConnection } from './recordConnection.ts';

export class ExecutionController {
    private readonly active = new Set<string>();
    private readonly state: ClientState;
    constructor(state: ClientState) {
        this.state = state;
    }
    hasReference(root: string, actionId: string): boolean {
        return !!this.state.get(`taskSupervisor.execution:${root}:${actionId}`);
    }
    async run(
        action: Action,
        root: string,
        backend: { channel: RecordChannel; guard(): Promise<void> },
        ui: {
            allowed(): boolean;
            confirm(preview: Readonly<ExecutionPreview>): Promise<boolean>;
            terminals: TerminalHost;
            status(message: string, failed: boolean): void;
        },
    ) {
        const key = `taskSupervisor.execution:${root}:${action.id}`;
        if (this.active.has(key) || this.state.get(key))
            throw new Error(
                'この依頼には実行中または結果確認が必要な実行があります。自動で再実行しません',
            );
        this.active.add(key);
        try {
            if (!ui.allowed())
                throw new Error('本人のDevContainer実行場所を確認できません');
            await backend.guard();
            const review = await backend.channel.review(action.id);
            if (
                review.targetId !== action.taskId ||
                review.command !== action.command ||
                (review.description !== undefined &&
                    review.description !== action.text) ||
                (review.executionWhere !== undefined &&
                    review.executionWhere !== action.executionWhere)
            )
                throw new Error(
                    '確認する依頼の版が変わりました。最新の行から選び直してください',
                );
            const connection = new RecordConnection(
                backend.channel,
                review.targetId,
                review.taskVersion,
                'vscode.task-supervisor',
            );
            const allowed = async () => {
                if (!ui.allowed()) return false;
                await backend.guard();
                return ui.allowed();
            };
            const context = await connection
                .prepare(action.id, review.input.requestVersion, root, [], {
                    allowed,
                    confirm: ui.confirm,
                    keepReference: async (command) => {
                        await this.state.set(key, {
                            phase: 'preparing',
                            command,
                        });
                    },
                })
                .catch(async (error: unknown) => {
                    // 未送信または正式な非適用拒否だけを解放する。応答不明は保持する。
                    if (error instanceof KnownNotApplied)
                        await this.state.set(key, undefined);
                    throw error;
                });
            if (!context) return;
            await this.state.set(key, {
                phase: 'prepared',
                attemptId: context.attempt.attemptId,
            });
            let reserving = false;
            const opened = openExecutionTerminal(
                ui.terminals,
                connection,
                context,
                {
                    allowed,
                    verifyLocation: ui.allowed,
                    reserve: async (attemptId) => {
                        if (reserving) return false;
                        reserving = true;
                        const latch = `taskSupervisor.launch:${root}:${attemptId}`;
                        if (this.state.get(latch)) return false;
                        await this.state.set(latch, true);
                        await this.state.set(key, {
                            phase: 'claimed-or-unknown',
                            attemptId,
                        });
                        return true;
                    },
                    status: ui.status,
                },
            );
            const result = await opened.result;
            await this.state.set(key, {
                phase: result.state,
                attemptId: context.attempt.attemptId,
            });
            return result;
        } finally {
            this.active.delete(key);
        }
    }
}
