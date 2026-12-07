import { setTimeout as delay } from 'node:timers/promises';
import type {
    RecordCommand,
    RecordRead,
    RecordReadResult,
} from './contracts/records.ts';
import {
    KnownRecordRejection,
    type RecordChannel,
} from './recordConnection.ts';
import { readAuthority, runtimeIO } from './runtimeFiles.ts';

const operations = [
    'execution.prepare',
    'execution.claim',
    'execution.started',
    'execution.output',
    'execution.finished',
];

// 公開capabilitiesの受付だけを使う。sourceから本人callerを捏造しない。
export async function executionBackend(
    root: string,
    run: (args: string[]) => Promise<string>,
) {
    const authority = await readAuthority(root);
    if (authority?.mode !== 'authoritative')
        throw new Error(
            '本人実行の正式受付が未導入です。T337/T342の接続反映が必要です',
        );
    const io = runtimeIO(root, run);
    const guard = async () => {
        const current = await readAuthority(root);
        if (
            current?.mode !== 'authoritative' ||
            current.epoch !== authority.epoch
        )
            throw new Error('正本の切替状態が変わりました。実行を開始しません');
        const capabilities = await io.capabilities();
        if (
            capabilities.schemaVersion !== 1 ||
            capabilities.authoritativeWrites !== true ||
            !Array.isArray(capabilities.operations) ||
            operations.some((type) => !capabilities.operations.includes(type))
        )
            throw new Error(
                '本人実行の正式受付が未対応です。開始・出力・終了を保存できる版の反映が必要です',
            );
    };
    await guard();
    const review = async (actionId: string) => {
        await guard();
        const value: unknown = JSON.parse(
            await run(['request-context', actionId]),
        );
        if (!value || typeof value !== 'object')
            throw new Error('実行依頼の正式な版を取得できません');
        const v = value as {
            schemaVersion?: unknown;
            actionId?: unknown;
            requestVersion?: unknown;
            taskVersion?: unknown;
            request?: {
                taskId?: unknown;
                kind?: unknown;
                command?: unknown;
                executionWhere?: unknown;
                doc?: unknown;
                text?: unknown;
            };
        };
        if (
            v.schemaVersion !== 1 ||
            v.actionId !== actionId ||
            typeof v.requestVersion !== 'string' ||
            !/^[a-f0-9]{64}$/.test(v.requestVersion) ||
            !Number.isSafeInteger(v.taskVersion) ||
            (v.taskVersion as number) < 0 ||
            !v.request ||
            typeof v.request.taskId !== 'string' ||
            !/^T[1-9]\d*$/.test(v.request.taskId) ||
            v.request.kind !== 'execution' ||
            typeof v.request.text !== 'string' ||
            typeof v.request.command !== 'string' ||
            !v.request.command.trim() ||
            !['devcontainer', 'either'].includes(
                String(v.request.executionWhere),
            )
        )
            throw new Error('DevContainerで実行できる正式な依頼ではありません');
        if (v.request.doc)
            throw new Error(
                '添付資料の固定版を取得する正式接続が未対応です。確認せず実行しません',
            );
        return {
            targetId: v.request.taskId,
            input: { actionId, requestVersion: v.requestVersion },
            command: v.request.command,
            description: v.request.text,
            executionWhere: v.request.executionWhere as
                | 'devcontainer'
                | 'either',
            taskVersion: v.taskVersion as number,
        };
    };
    const channel: RecordChannel = {
        review,
        async submit(command: RecordCommand) {
            await guard();
            const receipt = await io.submit(command);
            if (
                receipt.commandId !== command.commandId ||
                receipt.status !== 'queued'
            )
                throw new Error('実行受付の応答が一致しません');
            const deadline = Date.now() + 4500;
            do {
                const result = await io.result(receipt);
                if (result) {
                    if (
                        result.schemaVersion !== 1 ||
                        result.commandId !== command.commandId
                    )
                        throw new Error('実行記録の保存結果が一致しません');
                    if (result.status === 'rejected')
                        throw new KnownRecordRejection(
                            result.message,
                            result.code === 'version-conflict',
                        );
                    if (
                        result.status !== 'applied' ||
                        result.code !== 'ok' ||
                        !result.data?.record ||
                        !Number.isSafeInteger(result.version)
                    )
                        throw new Error('実行記録の保存を確認できません');
                    return {
                        record: result.data.record,
                        taskVersion: result.version as number,
                    };
                }
                await delay(40);
            } while (Date.now() < deadline);
            throw new Error(
                '実行記録の保存結果が不明です。再起動せず確認してください',
            );
        },
        async read<Q extends RecordRead>(
            query: Q,
        ): Promise<RecordReadResult<Q['type']>> {
            await guard();
            const args =
                query.type === 'document.read'
                    ? [
                          query.type,
                          query.targetId,
                          query.documentId,
                          String(query.revision),
                      ]
                    : query.type === 'execution.read'
                      ? [query.type, query.targetId, query.attemptId]
                      : [
                            query.type,
                            query.targetId,
                            query.attemptId,
                            String(query.afterSeq),
                        ];
            return JSON.parse(await run(args)) as RecordReadResult<Q['type']>;
        },
    };
    return { channel, guard };
}
