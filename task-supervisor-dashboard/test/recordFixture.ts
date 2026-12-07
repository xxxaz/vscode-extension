import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type {
    ExecutionAttempt,
    ExecutionReadResult,
    RecordCommand,
    RecordRead,
    RecordReadResult,
    RecordResult,
} from '../src/contracts/records.ts';
import {
    type RecordChannel,
    RecordConnection,
} from '../src/recordConnection.ts';
export const command = "printf '原文\\n'";
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export function fixture(responseTimeoutMs?: number) {
    const attempt: ExecutionAttempt = {
        schemaVersion: 1,
        attemptId: 'attempt-1',
        taskId: 'T1',
        actionId: 'U1',
        requestVersion: 'request-version',
        command,
        commandSha256: sha(command),
        executionWhere: 'devcontainer',
        confirmedBy: 'person',
        runnerId: 'runner',
        policyRef: 'fixture-only',
        createdAt: 1,
    };
    const value: ExecutionReadResult = {
        attempt,
        state: {
            schemaVersion: 1,
            attemptId: attempt.attemptId,
            status: 'prepared',
            claimedAt: null,
            startedAt: null,
            processIdentity: null,
            lastSeq: 0,
            capturedBytes: 0,
            encodedBytes: 0,
            reservedBytes: 0,
            limited: false,
            integrity: 'unknown',
            endedAt: null,
            result: null,
            observedLastSeq: null,
            missingStdoutBytes: null,
            missingStderrBytes: null,
            disclosure: {
                revision: 0,
                allow: false,
                changedBy: null,
                changedAt: null,
            },
        },
    };
    let version = 10,
        submit:
            | ((c: RecordCommand) => RecordResult | Promise<RecordResult>)
            | undefined;
    const commands: RecordCommand[] = [];
    const channel: RecordChannel = {
        async review(actionId) {
            return {
                targetId: 'T1',
                input: { actionId, requestVersion: 'request-version' },
                command,
                taskVersion: version,
            };
        },
        async submit(c) {
            commands.push(structuredClone(c));
            assert.equal(c.expectedVersion, version);
            const record = submit
                ? await submit(c)
                : { attemptId: attempt.attemptId };
            return { record, taskVersion: ++version };
        },
        async read<Q extends RecordRead>(
            q: Q,
        ): Promise<RecordReadResult<Q['type']>> {
            assert.equal(q.targetId, 'T1');
            if (q.type !== 'execution.read')
                throw new Error('このfixtureのread対象外です');
            return structuredClone(value) as RecordReadResult<Q['type']>;
        },
    };
    const connection = new RecordConnection(
        channel,
        'T1',
        version,
        'UIの自己申告は認可ではない',
        responseTimeoutMs,
    );
    const shown: string[] = [],
        warnings: string[] = [];
    const approval = {
        allowed: async () => true,
        confirm: async () => true,
        keepReference: async () => {},
    };
    const prepare = async () => {
        const c = await connection.prepare(
            'U1',
            'request-version',
            '/workspace',
            [],
            approval,
        );
        assert.ok(c);
        return c;
    };
    const ui = {
        allowed: async () => false,
        confirm: async () => false,
        reserveLocalLaunch: async () => false,
        launch: () => {
            throw new Error('unitで実行しない');
        },
        status: () => {},
        showSaved: (p: { text: string }) => shown.push(p.text),
        warning: (s: string) => warnings.push(s),
    };
    return {
        channel,
        attempt,
        value,
        commands,
        connection,
        approval,
        prepare,
        ui,
        shown,
        warnings,
        setSubmit: (fn: typeof submit) => {
            submit = fn;
        },
    };
}
