import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { mountBoard } from '../src/dashboardClient.ts';
import type {
    BoardCard,
    BoardLink,
    BoardMessage,
    BoardSnapshot,
} from '../src/dashboardTypes.ts';
import { boardHtml } from '../src/dashboardWebview.ts';

test('判断行の原文回答と推奨でを送信し、更新時は下書きを保持して再確認を求める', () => {
    const f = setup();
    try {
        const value = snapshot();
        const row = value.sections[0].cards[0];
        row.operations = [
            {
                operation: 'answer',
                id: row.id,
                revision: 'a'.repeat(64),
                label: '回答する',
            },
        ];
        f.update(value);
        const input =
            f.host.querySelector<HTMLTextAreaElement>('.answer-input')!;
        const send = f.host.querySelector<HTMLButtonElement>(
            '[data-operation="answer"]',
        )!;
        assert(send.disabled);
        input.focus();
        assert.equal(f.messages.at(-1)?.type, 'prepare-answer');
        f.mounted.update({
            type: 'answer-prepared',
            id: row.id,
            revision: 'a'.repeat(64),
            contextToken: 'c'.repeat(32),
            requestVersion: 'd'.repeat(64),
        });
        input.value = '  原文\nを保つ  ';
        input.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
        send.click();
        assert.deepEqual(f.messages.at(-1), {
            type: 'operation',
            operation: 'answer',
            id: row.id,
            revision: 'a'.repeat(64),
            answer: input.value,
            contextToken: 'c'.repeat(32),
        });
        f.mounted.update({
            type: 'status',
            failed: true,
            message: '未送信: API未対応',
        });
        row.operations[0].revision = 'b'.repeat(64);
        row.fields[0].parts[0].text = '更新した判断の全文';
        f.update(value);
        assert.equal(f.host.querySelector('.answer-input'), input);
        assert.equal(input.value, '  原文\nを保つ  ');
        assert(send.disabled);
        assert(f.host.textContent?.includes('本文または資料の指定が更新'));
        f.mounted.update({
            type: 'answer-prepared',
            id: row.id,
            revision: 'b'.repeat(64),
            contextToken: 'e'.repeat(32),
            requestVersion: 'f'.repeat(64),
        });
        const review = Array.from(
            f.host.querySelectorAll<HTMLButtonElement>('.answer-editor button'),
        ).find((b) => b.textContent?.includes('確認しました'))!;
        review.click();
        assert(!send.disabled);
        f.click('[data-operation="answer-recommended"]');
        assert.deepEqual(f.messages.at(-1), {
            type: 'operation',
            operation: 'answer',
            id: row.id,
            revision: 'b'.repeat(64),
            answer: '推奨で',
        });
    } finally {
        f.close();
    }
});

test('判断の下書きはReload相当の再マウントでも復元し、空白とUTF8上限超過を送らない', () => {
    const f = setup();
    let restored: ReturnType<typeof setup> | undefined;
    try {
        const value = snapshot();
        const row = value.sections[0].cards[0];
        row.operations = [
            {
                operation: 'answer',
                id: row.id,
                revision: 'a'.repeat(64),
                label: '回答する',
            },
        ];
        f.update(value);
        const input =
            f.host.querySelector<HTMLTextAreaElement>('.answer-input')!;
        f.mounted.update({
            type: 'answer-prepared',
            id: row.id,
            revision: 'a'.repeat(64),
            contextToken: 'c'.repeat(32),
            requestVersion: 'd'.repeat(64),
        });
        input.value = '保存する\n下書き';
        input.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
        restored = setup(f.state.getState());
        restored.update(value);
        assert.equal(
            restored.host.querySelector<HTMLTextAreaElement>('.answer-input')!
                .value,
            input.value,
        );
        input.value = 'あ'.repeat(50_000);
        input.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
        assert(
            f.host.querySelector<HTMLButtonElement>(
                '[data-operation="answer"]',
            )!.disabled,
        );
        assert.equal(input.value.length, 50_000);
        assert(f.host.textContent?.includes('回答は128 KiB以内'));
        assert(
            !f.host.textContent?.includes(
                '下書き保存の合計上限8 MiBを超えています',
            ),
        );
    } finally {
        restored?.close();
        f.close();
    }
});

test('回答受付未対応時は理由を表示し、送信と推奨ボタンを無効にして再試行できる', () => {
    const f = setup();
    try {
        const value = snapshot();
        const row = value.sections[0].cards[0];
        row.operations = [
            {
                operation: 'answer',
                id: row.id,
                revision: 'a'.repeat(64),
                label: '回答する',
            },
        ];
        f.update(value);
        const input = f.host.querySelector<HTMLTextAreaElement>('textarea')!;
        input.focus();
        f.mounted.update({
            type: 'answer-prepared',
            id: row.id,
            revision: 'a'.repeat(64),
            error: '回答API未対応・未送信',
        });
        assert(input.readOnly);
        assert(f.host.textContent?.includes('回答API未対応・未送信'));
        assert(
            f.host.querySelector<HTMLButtonElement>(
                '[data-operation="answer"]',
            )!.disabled,
        );
        assert(
            f.host.querySelector<HTMLButtonElement>(
                '[data-operation="answer-recommended"]',
            )!.disabled,
        );
        const retry = Array.from(
            f.host.querySelectorAll<HTMLButtonElement>('.answer-editor button'),
        ).find((b) => b.textContent === '回答の準備を再試行')!;
        retry.click();
        assert.equal(f.messages.at(-1)?.type, 'prepare-answer');
    } finally {
        f.close();
    }
});

test('終端が確認できた判断の下書きを解放し、一時非表示の未送信分は保持する', () => {
    const f = setup();
    try {
        for (let i = 1; i <= 40; i++) {
            const value = snapshot();
            const row = value.sections[0].cards[0];
            row.id = `U${i}`;
            row.operations = [
                {
                    operation: 'answer',
                    id: row.id,
                    revision: 'a'.repeat(64),
                    label: '回答する',
                },
            ];
            f.update(value);
            f.mounted.update({
                type: 'answer-prepared',
                id: row.id,
                revision: 'a'.repeat(64),
                contextToken: 'p'.repeat(32),
                requestVersion: 'b'.repeat(64),
            });
            const input =
                f.host.querySelector<HTMLTextAreaElement>('textarea')!;
            input.value = 'a'.repeat(128 * 1024);
            input.dispatchEvent(
                new f.dom.window.Event('input', { bubbles: true }),
            );
            f.update({ ...value, sections: [], closedDecisionIds: [row.id] });
            assert.deepEqual(
                (f.state.getState() as { answerDrafts: unknown }).answerDrafts,
                {},
            );
        }
        const value = snapshot();
        const row = value.sections[0].cards[0];
        row.operations = [
            {
                operation: 'answer',
                id: row.id,
                revision: 'a'.repeat(64),
                label: '回答する',
            },
        ];
        f.update(value);
        const input = f.host.querySelector<HTMLTextAreaElement>('textarea')!;
        input.value = 'まだ送信していない';
        input.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
        f.update({ ...value, sections: [] });
        f.mounted.dispose();
        assert.equal(
            (
                f.state.getState() as {
                    answerDrafts: Record<string, { text: string }>;
                }
            ).answerDrafts[row.id].text,
            input.value,
        );
    } finally {
        f.close();
    }
});

test('下書き本文の合計8MiB超過を未保存と表示し、以前の下書きは捨てない', () => {
    const f = setup();
    try {
        for (let i = 1; i <= 65; i++) {
            const value = snapshot();
            const row = value.sections[0].cards[0];
            row.id = `U${i}`;
            row.operations = [
                {
                    operation: 'answer',
                    id: row.id,
                    revision: 'a'.repeat(64),
                    label: '回答する',
                },
            ];
            f.update(value);
            f.mounted.update({
                type: 'answer-prepared',
                id: row.id,
                revision: 'a'.repeat(64),
                contextToken: 'p'.repeat(32),
                requestVersion: 'b'.repeat(64),
            });
            const input =
                f.host.querySelector<HTMLTextAreaElement>('textarea')!;
            input.value = 'a'.repeat(128 * 1024);
            input.dispatchEvent(
                new f.dom.window.Event('input', { bubbles: true }),
            );
            if (i === 65) {
                assert(f.host.textContent?.includes('この入力は未保存'));
                assert.equal(input.value.length, 128 * 1024);
                assert(
                    f.host.querySelector<HTMLButtonElement>(
                        '[data-operation="answer"]',
                    )!.disabled,
                );
            }
        }
        assert.equal(
            Object.keys(
                (f.state.getState() as { answerDrafts: unknown })
                    .answerDrafts as object,
            ).length,
            64,
        );
    } finally {
        f.close();
    }
});

const link = (
    id: string,
    kind: 'external' | 'file' | 'task' = 'file',
): BoardLink => ({
    id,
    label: `資料 ${id}`,
    target:
        kind === 'task'
            ? { kind, id }
            : kind === 'file'
              ? { kind, path: '/workspace/資料.md' }
              : { kind, uri: 'https://example.com' },
});
const card = (id = 'U1'): BoardCard => ({
    id,
    title: '依頼の要約',
    summary: '対象・状態を確認して実行',
    badge: 'P1 未実行',
    fields: [
        {
            label: '依頼の全文',
            parts: [{ text: '全文の行1\n行2 <img src=x onerror=alert(1)>' }],
        },
        {
            label: 'コマンド',
            pre: true,
            parts: [{ text: 'echo 確認\n長い引数を省略せず表示', code: true }],
        },
        { label: '状態・理由', parts: [{ text: '未実行 / 確認必要' }] },
        {
            label: '関連タスク',
            parts: [{ text: 'T1へ', link: link('T1', 'task') }],
        },
        { label: '資料', parts: [{ text: '原本', link: link('inline') }] },
        { label: '備考', parts: [] },
    ],
    links: [link('file'), link('external', 'external')],
    operations: [
        {
            operation: 'complete',
            id,
            revision: 'revision-1',
            label: '完了を記録',
        },
        { operation: 'ran', id, revision: 'revision-1', label: 'キック済み' },
    ],
});
const snapshot = (cards: BoardCard[] = [card()]): BoardSnapshot => ({
    schemaVersion: 1,
    source: 'legacy',
    updatedAt: 1795096800000,
    workspace: '/workspace/監督',
    counts: [{ label: '実行', value: cards.length, section: 'execution' }],
    supervisor: link('supervisor'),
    warnings: [],
    sections: [
        {
            id: 'execution',
            title: '実行依頼',
            description: '優先度順に確認',
            defaultOpen: true,
            cards,
        },
        {
            id: 'tasks',
            title: '進行中タスク',
            defaultOpen: true,
            cards: [
                {
                    id: 'T1',
                    title: 'タスクの全文',
                    summary: '実装中',
                    fields: [],
                    links: [],
                    operations: [],
                },
            ],
        },
    ],
});
function setup(saved?: unknown) {
    const dom = new JSDOM('<!doctype html><div id="host"></div>', {
        pretendToBeVisual: true,
    });
    const host = dom.window.document.querySelector<HTMLElement>('#host')!;
    const messages: BoardMessage[] = [];
    let stored = saved;
    const state = {
        getState: () => stored,
        setState: (value: unknown) => {
            stored = value;
        },
    };
    const mounted = mountBoard(
        host,
        (message) => messages.push(message),
        state,
    );
    const update = (value = snapshot()) =>
        mounted.update({ type: 'snapshot', snapshot: value });
    const click = (selector: string) =>
        host.querySelector<HTMLButtonElement>(selector)!.click();
    const row = (id: string) =>
        Array.from(host.querySelectorAll<HTMLDetailsElement>('.card')).find(
            (node) => node.dataset.cardId === id,
        )!;
    const close = () => {
        mounted.dispose();
        dom.window.close();
    };
    return { dom, host, mounted, update, messages, click, row, state, close };
}

test('コピーはIDと表示版だけを送り、更新後も同じボタンと開閉を保持する', () => {
    const app = setup();
    try {
        const initial = card();
        initial.command = {
            id: 'U1',
            revision: 'a'.repeat(64),
            text: 'echo 原文',
        };
        app.update(snapshot([initial]));
        app.row('U1').open = true;
        const button =
            app.host.querySelector<HTMLButtonElement>('.copy-command')!;
        button.click();
        assert.deepEqual(app.messages.at(-1), {
            type: 'copy-command',
            id: 'U1',
            revision: 'a'.repeat(64),
        });
        assert.notEqual(app.host.getAttribute('aria-busy'), 'true');
        const changed = {
            ...initial,
            command: {
                ...initial.command,
                revision: 'b'.repeat(64),
                text: 'echo 更新',
            },
        };
        app.update(snapshot([changed]));
        assert.equal(app.host.querySelector('.copy-command'), button);
        assert.equal(app.row('U1').open, true);
        button.click();
        assert.deepEqual(app.messages.at(-1), {
            type: 'copy-command',
            id: 'U1',
            revision: 'b'.repeat(64),
        });
        app.update(snapshot([card()]));
        assert.equal(app.host.querySelector('.copy-command'), null);
    } finally {
        app.close();
    }
});

test('一覧は全項目・コマンド・件数・監督・対象ルートを省略せず文字として表示する', () => {
    const app = setup();
    try {
        app.update();
        assert.deepEqual(app.messages, [{ type: 'ready' }]);
        assert.match(
            app.host.textContent!,
            /更新.*監督台帳.*\/workspace\/監督/,
        );
        assert.match(app.host.textContent!, /実行 1件/);
        assert.match(app.host.textContent!, /監督: 資料 supervisor/);
        assert.equal(app.row('U1').querySelectorAll('dt').length, 6);
        for (const field of card().fields) {
            assert.ok(app.row('U1').textContent!.includes(field.label));
            for (const part of field.parts)
                assert.ok(app.row('U1').textContent!.includes(part.text));
        }
        assert.match(
            app.row('U1').querySelector('pre')!.textContent!,
            /確認\n長い引数/,
        );
        assert.equal(app.host.querySelectorAll('img,script,a[href]').length, 0);
        app.click('.refresh');
        assert.deepEqual(app.messages.at(-1), { type: 'refresh' });
    } finally {
        app.close();
    }
});

test('差分更新は未変更行と詳細のDOM・開閉・スクロール・フォーカスを保持する', () => {
    const app = setup();
    try {
        app.update(snapshot([card(), card('U2')]));
        const unchanged = app.row('U2');
        const unchangedBody = unchanged.querySelector('.card-body');
        const changed = app.row('U1');
        changed.open = true;
        const inline =
            changed.querySelector<HTMLButtonElement>('.field .text-link')!;
        inline.focus();
        const pre = changed.querySelector('pre')!;
        pre.scrollTop = 32;
        pre.scrollLeft = 5;
        app.host.scrollTop = 250;
        app.update(
            snapshot([
                {
                    ...card(),
                    title: '新しい要約',
                    fields: card().fields.map((field, index) =>
                        index === 2
                            ? { ...field, parts: [{ text: '確認済み' }] }
                            : field,
                    ),
                },
                card('U2'),
            ]),
        );
        assert.equal(app.row('U2'), unchanged);
        assert.equal(app.row('U2').querySelector('.card-body'), unchangedBody);
        assert.equal(app.row('U1'), changed);
        assert.equal(changed.open, true);
        assert.equal(changed.querySelector('pre'), pre);
        assert.equal(pre.scrollTop, 32);
        assert.equal(pre.scrollLeft, 5);
        assert.equal(app.host.scrollTop, 250);
        assert.equal(app.dom.window.document.activeElement, inline);
        assert.match(changed.textContent!, /新しい要約/);
        assert.match(changed.textContent!, /確認済み/);
    } finally {
        app.close();
    }
});

test('追加・並べ替え・削除でも既存カードを使い、操作の版は更新する', () => {
    const app = setup();
    try {
        app.update(snapshot([card(), card('U2')]));
        const first = app.row('U1');
        const second = app.row('U2');
        first.open = true;
        first.querySelector<HTMLButtonElement>('.operation')!.focus();
        const nextCard = card();
        nextCard.operations[0].revision = 'revision-2';
        app.update(snapshot([card('U3'), card('U2'), nextCard]));
        assert.equal(app.row('U1'), first);
        assert.equal(app.row('U2'), second);
        assert.equal(first.open, true);
        assert.equal(
            app.dom.window.document.activeElement,
            first.querySelector('.operation'),
        );
        const ids = Array.from(app.host.querySelectorAll('.card')).map(
            (node) => (node as HTMLElement).dataset.cardId,
        );
        assert.deepEqual(ids, ['U3', 'U2', 'U1', 'T1']);
        app.row('U1').querySelector<HTMLButtonElement>('.operation')!.click();
        assert.deepEqual(app.messages.at(-1), {
            type: 'operation',
            operation: 'complete',
            id: 'U1',
            revision: 'revision-2',
        });
        app.update(snapshot([card('U2')]));
        assert.equal(first.isConnected, false);
        assert.equal(app.row('U2'), second);
    } finally {
        app.close();
    }
});

test('入力・開閉・スクロールを保存し再マウントで復帰する', () => {
    const app = setup();
    try {
        app.update();
        app.row('U1').open = true;
        app.row('U1').dispatchEvent(new app.dom.window.Event('toggle'));
        const section = app.host.querySelector<HTMLDetailsElement>(
            '[data-section-id="tasks"]',
        )!;
        section.open = false;
        section.dispatchEvent(new app.dom.window.Event('toggle'));
        const input = app.host.querySelector<HTMLInputElement>('input')!;
        input.value = 'U1';
        input.dispatchEvent(new app.dom.window.Event('input'));
        app.host.scrollTop = 123;
        app.host.dispatchEvent(new app.dom.window.Event('scroll'));
        app.mounted.dispose();
        const restored = mountBoard(
            app.host,
            (message) => app.messages.push(message),
            app.state,
        );
        restored.update({ type: 'snapshot', snapshot: snapshot() });
        assert.equal(
            app.host.querySelector<HTMLInputElement>('input')!.value,
            'U1',
        );
        assert.equal(app.row('U1').open, true);
        assert.equal(
            app.host.querySelector<HTMLDetailsElement>(
                '[data-section-id="tasks"]',
            )!.open,
            false,
        );
        assert.equal(app.host.scrollTop, 123);
        assert.equal(app.row('T1').hidden, true);
        restored.dispose();
    } finally {
        app.close();
    }
});

test('リンクは許可されたIDだけを送り、タスクリンクは一覧を展開して移動する', () => {
    const app = setup();
    try {
        app.update();
        const buttons = app
            .row('U1')
            .querySelectorAll<HTMLButtonElement>('.card-links button');
        buttons[0].click();
        buttons[1].click();
        assert.deepEqual(app.messages.slice(-2), [
            { type: 'open', linkId: 'file' },
            { type: 'open', linkId: 'external' },
        ]);
        const filter = app.host.querySelector<HTMLInputElement>('input')!;
        filter.value = 'U1';
        filter.dispatchEvent(new app.dom.window.Event('input'));
        app.row('U1')
            .querySelector<HTMLButtonElement>('.field .text-link')!
            .click();
        assert.equal(app.row('T1').hidden, false);
        assert.equal(app.row('T1').open, true);
        assert.equal(filter.value, '');
        assert.equal(
            app.dom.window.document.activeElement,
            app.row('T1').querySelector('summary'),
        );
        assert.equal(app.messages.length, 3);
        const forged = app.dom.window.document.createElement('button');
        forged.dataset.operation = 'delete';
        app.host.querySelector('main')!.append(forged);
        forged.click();
        assert.equal(app.messages.length, 3);
        app.click('.count-link');
        assert.equal(
            app.host.querySelector<HTMLDetailsElement>(
                '[data-section-id="execution"]',
            )!.open,
            true,
        );
    } finally {
        app.close();
    }
});

test('操作は列挙値・正確なIDと版に限定し連打を抑止、処理中・結果待ち・成功・失敗を区別する', () => {
    const app = setup();
    try {
        const item = card();
        item.operations.push({
            operation: 'delete' as 'complete',
            id: 'U1',
            revision: 'x',
            label: '不正操作',
        });
        app.update(snapshot([item]));
        assert.equal(app.row('U1').querySelectorAll('.operation').length, 2);
        app.click('.operation');
        app.click('.operation');
        assert.equal(
            app.messages.filter((message) => message.type === 'operation')
                .length,
            1,
        );
        assert.equal(
            app.host.querySelector('.status')!.getAttribute('data-state'),
            'busy',
        );
        assert.ok(
            Array.from(
                app.host.querySelectorAll<HTMLButtonElement>('.operation'),
            ).every((button) => button.disabled),
        );
        app.mounted.update({
            type: 'status',
            message: '受付済み・適用結果待ち',
            state: 'pending',
        });
        assert.equal(
            app.host.querySelector('.status')!.getAttribute('data-state'),
            'pending',
        );
        assert.equal(
            app.host.querySelector<HTMLButtonElement>('.operation')!.disabled,
            false,
        );
        app.mounted.update({
            type: 'status',
            message: '保存しました',
            state: 'success',
        });
        assert.equal(
            app.host.querySelector('.status')!.getAttribute('data-state'),
            'success',
        );
        app.mounted.update({
            type: 'status',
            message: '読取り失敗',
            failed: true,
        });
        assert.equal(
            app.host.querySelector('.status')!.getAttribute('data-state'),
            'failed',
        );
        assert.equal(
            app.host.querySelector('.status')!.getAttribute('aria-live'),
            'polite',
        );
        assert.equal(app.row('U1').isConnected, true);
    } finally {
        app.close();
    }
});

test('同系統の警告は件数を先に表示し、対象と原文を展開で確認できる', () => {
    const app = setup();
    try {
        const next = snapshot();
        const messages = [1, 2, 3].map(
            (n) =>
                `GitHub Actions PR #${n}: build: failure <img src=x onerror=alert(1)>\n原文の次の行`,
        );
        next.warnings = [
            ...messages,
            '見つからないセッション claude:aaa claude:bbb',
        ];
        app.update(next);
        const groups = [
            ...app.host.querySelectorAll<HTMLDetailsElement>('.warning-group'),
        ];
        assert.equal(groups.length, 2);
        assert(groups.every((group) => !group.open));
        assert.match(
            groups[0].querySelector('summary')!.textContent!,
            /^3件 · GitHub Actions/,
        );
        assert.match(
            groups[1].querySelector('summary')!.textContent!,
            /^2件 · 見つからないセッション/,
        );
        assert.match(
            groups[0].querySelector('.warning-targets')!.textContent!,
            /PR #1、PR #2、PR #3/,
        );
        assert.deepEqual(
            [...groups[0].querySelectorAll('.warning-message')].map(
                (node) => node.textContent,
            ),
            messages,
        );
        assert.equal(groups[0].querySelectorAll('img').length, 0);
        assert.equal(
            app.messages.filter((message) => message.type === 'operation')
                .length,
            0,
        );
    } finally {
        app.close();
    }
});

test('警告の対象や件数が変わっても同じDOMと開閉・検索・フォーカス・スクロールを保持する', () => {
    const app = setup();
    let restore: ReturnType<typeof setup> | undefined;
    try {
        const first = snapshot();
        first.warnings = ['GitHub Actions PR #1: build: failure'];
        app.update(first);
        const group =
            app.host.querySelector<HTMLDetailsElement>('.warning-group')!;
        group.open = true;
        group.dispatchEvent(new app.dom.window.Event('toggle'));
        const summary = group.querySelector('summary')!;
        summary.focus();
        app.host.scrollTop = 220;
        const filter = app.host.querySelector<HTMLInputElement>('input')!;
        filter.value = '依頼';
        filter.dispatchEvent(new app.dom.window.Event('input'));
        const second = snapshot();
        second.warnings = [
            'GitHub Actions PR #2: build: failure',
            'GitHub Actions PR #3: build: failure',
        ];
        app.update(second);
        assert.equal(app.host.querySelector('.warning-group'), group);
        assert.equal(group.open, true);
        assert.equal(app.dom.window.document.activeElement, summary);
        assert.equal(filter.value, '依頼');
        assert.equal(app.host.scrollTop, 220);
        assert.match(summary.textContent!, /^2件/);
        assert.match(
            group.querySelector('.warning-targets')!.textContent!,
            /PR #2、PR #3/,
        );
        assert(
            !group
                .querySelector('.warning-targets')!
                .textContent!.includes('PR #1'),
        );
        restore = setup(app.state.getState());
        restore.update(second);
        assert.equal(
            restore.host.querySelector<HTMLDetailsElement>('.warning-group')!
                .open,
            true,
        );
        app.update(snapshot());
        assert.equal(app.host.querySelectorAll('.warning-group').length, 0);
        assert.equal(
            app.host.querySelector<HTMLElement>('.warnings')!.hidden,
            true,
        );
    } finally {
        restore?.close();
        app.close();
    }
});

test('警告・空・検索0件・削除を明示し、破棄後はイベントと更新を受けない', () => {
    const app = setup({
        version: 1,
        query: '',
        sections: null,
        cards: 2,
        scrollTop: -5,
    });
    try {
        const empty = snapshot([]);
        empty.warnings = ['原票の一部を読めません'];
        empty.sections = [empty.sections[0]];
        app.update(empty);
        assert.equal(
            app.host.querySelector<HTMLElement>('.warnings')!.hidden,
            false,
        );
        assert.match(
            app.host.querySelector('.warnings')!.textContent!,
            /読めません/,
        );
        assert.match(app.host.textContent!, /表示する項目はありません/);
        app.update();
        assert.equal(
            app.host.querySelector<HTMLElement>('.warnings')!.hidden,
            true,
        );
        const filter = app.host.querySelector<HTMLInputElement>('input')!;
        filter.value = '存在しない';
        filter.dispatchEvent(new app.dom.window.Event('input'));
        assert.match(
            app.host.querySelector('.board-empty')!.textContent!,
            /検索に一致/,
        );
        const refresh = app.host.querySelector<HTMLButtonElement>('.refresh')!;
        app.mounted.dispose();
        const count = app.messages.length;
        refresh.click();
        app.update();
        assert.equal(app.messages.length, count);
        assert.equal(app.host.children.length, 0);
    } finally {
        app.close();
    }
});

test('Webviewはnonce付きのCSSとscriptだけを許可しHTML属性をエスケープする', () => {
    const html = boardHtml(
        'vscode-webview://unit',
        'safe-nonce',
        'vscode-webview://unit/client.js',
    );
    const dom = new JSDOM(html);
    try {
        const csp = dom.window.document
            .querySelector('meta[http-equiv="Content-Security-Policy"]')!
            .getAttribute('content')!;
        assert.match(csp, /default-src 'none'/);
        assert.match(csp, /script-src 'nonce-safe-nonce'/);
        assert.match(csp, /style-src 'nonce-safe-nonce'/);
        assert.match(csp, /connect-src 'none'/);
        assert.equal(dom.window.document.querySelectorAll('script').length, 1);
        assert.equal(
            dom.window.document.querySelector('style')!.getAttribute('nonce'),
            'safe-nonce',
        );
        assert.match(
            dom.window.document.querySelector('style')!.textContent!,
            /white-space: pre-wrap/,
        );
        assert.match(
            dom.window.document.querySelector('style')!.textContent!,
            /--vscode-editor-background/,
        );
    } finally {
        dom.window.close();
    }
    const unsafe = new JSDOM(
        boardHtml(
            'x" onload="bad',
            'x" onload="bad',
            'x"><img src=x onerror=bad>',
            'file:///x"><img src=x onerror=bad>',
        ),
    );
    try {
        assert.equal(
            unsafe.window.document.getElementById('board')?.dataset
                .workspaceUri,
            'file:///x"><img src=x onerror=bad>',
        );
        assert.equal(
            unsafe.window.document.querySelectorAll('img,[onload],[onerror]')
                .length,
            0,
        );
    } finally {
        unsafe.window.close();
    }
});

test('カードの要約が見出しと同じ場合だけ重複行を隠し、全文とDOM・フォーカスを保持する', () => {
    const app = setup();
    try {
        const duplicate = {
            ...card(),
            title: '依頼の要約',
            summary: '  依頼の要約\n',
        };
        app.update(snapshot([duplicate]));
        const row = app.row('U1');
        row.open = true;
        const excerpt = row.querySelector<HTMLElement>('.card-excerpt')!;
        const field = row.querySelector('.fields');
        const button = row.querySelector<HTMLButtonElement>('.operation')!;
        button.focus();
        assert.equal(excerpt.hidden, true);
        assert.ok(field!.textContent!.includes(card().fields[0].parts[0].text));
        app.update(
            snapshot([{ ...duplicate, summary: '担当者の結果確認待ち' }]),
        );
        assert.equal(app.row('U1'), row);
        assert.equal(row.querySelector('.card-excerpt'), excerpt);
        assert.equal(excerpt.hidden, false);
        assert.equal(excerpt.textContent, '担当者の結果確認待ち');
        assert.equal(row.querySelector('.fields'), field);
        assert.equal(row.open, true);
        assert.equal(app.dom.window.document.activeElement, button);
        app.update(snapshot([{ ...duplicate, summary: ' ' }]));
        assert.equal(excerpt.hidden, true);
        assert.equal(app.dom.window.document.activeElement, button);
    } finally {
        app.close();
    }
});

test('通知と出来事の内部IDは非表示にし、U・T番号と更新用の識別子は維持する', () => {
    const app = setup();
    try {
        const ids = [
            'U1',
            'U12AB',
            'T42',
            `notice:${'a'.repeat(64)}`,
            'event:3:123456',
            'task:T99',
        ];
        app.update(snapshot(ids.map((id) => card(id))));
        for (const [index, id] of ids.entries()) {
            const row = app.row(id);
            assert.equal(row.dataset.cardId, id);
            assert.equal(
                row.querySelector<HTMLElement>('.card-id')!.hidden,
                index >= 3,
            );
            assert.equal(
                row.querySelector('.card-title')!.textContent,
                '依頼の要約',
            );
        }
        const notice = app.row(ids[3]);
        notice.open = true;
        const summary = notice.querySelector<HTMLElement>('summary')!;
        summary.focus();
        app.update(
            snapshot(
                ids.map((id) => ({ ...card(id), title: '更新後の見出し' })),
            ),
        );
        assert.equal(app.row(ids[3]), notice);
        assert.equal(notice.open, true);
        assert.equal(app.dom.window.document.activeElement, summary);
        assert.equal(
            notice.querySelector<HTMLElement>('.card-id')!.hidden,
            true,
        );
    } finally {
        app.close();
    }
});

test('カードが実行待ちから結果待ちへ移ってもDOM・開閉・フォーカスとスクロールを保つ', () => {
    const app = setup();
    const moved = (destination: string, item = card()): BoardSnapshot => ({
        ...snapshot([]),
        sections: ['execution', 'awaiting', 'held'].map((id) => ({
            id,
            title: id,
            defaultOpen: id !== 'held',
            cards: id === destination ? [item] : [],
        })),
    });
    try {
        app.update(moved('execution'));
        const original = app.row('U1');
        original.open = true;
        const button = original.querySelector<HTMLButtonElement>('.operation')!;
        button.focus();
        const field = original.querySelector('.fields');
        const pre = original.querySelector('pre')!;
        pre.scrollTop = 24;
        app.host.scrollTop = 180;
        app.update(
            moved('awaiting', {
                ...card(),
                badge: '結果確認待ち',
                operations: [card().operations[0]],
            }),
        );
        assert.equal(app.row('U1'), original);
        assert.equal(
            original.closest<HTMLElement>('.board-section')!.dataset.sectionId,
            'awaiting',
        );
        assert.equal(original.querySelector('.fields'), field);
        assert.equal(original.open, true);
        assert.equal(app.dom.window.document.activeElement, button);
        assert.equal(pre.scrollTop, 24);
        assert.equal(app.host.scrollTop, 180);
        assert.equal(
            app.host.querySelector('[data-section-id="execution"] .card'),
            null,
        );
        assert.equal(
            app.host.querySelectorAll('[data-card-id="U1"]').length,
            1,
        );
        const summary = original.querySelector<HTMLElement>('summary')!;
        summary.focus();
        const backwards = moved('execution');
        backwards.sections.reverse();
        app.update(backwards);
        assert.equal(app.row('U1'), original);
        assert.equal(app.dom.window.document.activeElement, summary);
        assert.equal(original.open, true);
        app.host.querySelector<HTMLButtonElement>('.refresh')!.focus();
        app.update(moved('held'));
        assert.equal(app.row('U1'), original);
        assert.equal(original.open, true);
        assert.equal(
            app.host.querySelector<HTMLDetailsElement>(
                '[data-section-id="held"]',
            )!.open,
            false,
        );
    } finally {
        app.close();
    }
});

test('移動元の区分が消えてもカードを引き継ぎ、消えたカードは破棄して再追加時に作り直す', () => {
    const app = setup();
    try {
        app.update();
        const original = app.row('U1');
        original.open = true;
        const summary = original.querySelector<HTMLElement>('summary')!;
        summary.focus();
        const transferred = {
            ...snapshot([]),
            sections: [
                {
                    id: 'awaiting',
                    title: '結果確認待ち',
                    defaultOpen: true,
                    cards: [card()],
                },
            ],
        };
        app.update(transferred);
        assert.equal(app.row('U1'), original);
        assert.equal(app.dom.window.document.activeElement, summary);
        assert.equal(original.open, true);
        app.update({ ...transferred, sections: [] });
        assert.equal(original.isConnected, false);
        app.update(transferred);
        assert.notEqual(app.row('U1'), original);
        assert.equal(app.row('U1').open, false);
    } finally {
        app.close();
    }
});

test('カードの開閉を区分に依存せず保存し、旧区分付きキーも移動先で復帰する', () => {
    const app = setup({
        version: 1,
        query: '',
        sections: { held: false },
        cards: { '["execution","U1"]': true },
        scrollTop: 0,
    });
    try {
        const transferred = {
            ...snapshot([]),
            sections: [
                {
                    id: 'awaiting',
                    title: '結果確認待ち',
                    defaultOpen: true,
                    cards: [card()],
                },
                { id: 'held', title: '保留', defaultOpen: true, cards: [] },
            ],
        };
        app.update(transferred);
        assert.equal(app.row('U1').open, true);
        app.row('U1').dispatchEvent(new app.dom.window.Event('toggle'));
        const stored = app.state.getState() as {
            cards: Record<string, boolean>;
        };
        assert.deepEqual(stored.cards, { U1: true });
        app.mounted.dispose();
        const restored = mountBoard(
            app.host,
            (message) => app.messages.push(message),
            app.state,
        );
        restored.update({
            type: 'snapshot',
            snapshot: {
                ...transferred,
                sections: [
                    { ...transferred.sections[0], cards: [] },
                    { ...transferred.sections[1], cards: [card()] },
                ],
            },
        });
        assert.equal(app.row('U1').open, true);
        assert.equal(
            app.host.querySelector<HTMLDetailsElement>(
                '[data-section-id="held"]',
            )!.open,
            false,
        );
        restored.dispose();
    } finally {
        app.close();
    }
});

for (const reverse of [false, true]) {
    test(`フォーカス中のカードが閉じた完了区分へ移ったときだけ移動先を開く（逆順=${reverse}）`, () => {
        const app = setup();
        const makeSnapshot = (destination: string): BoardSnapshot => {
            const sections = [
                {
                    id: 'tasks',
                    title: '進行中',
                    defaultOpen: true,
                    cards: destination === 'tasks' ? [card('T1')] : [],
                },
                {
                    id: 'completed',
                    title: '完了',
                    defaultOpen: false,
                    cards: destination === 'completed' ? [card('T1')] : [],
                },
                { id: 'held', title: '保留', defaultOpen: false, cards: [] },
            ];
            return {
                ...snapshot([]),
                sections: reverse ? sections.reverse() : sections,
            };
        };
        try {
            app.update(makeSnapshot('tasks'));
            const row = app.row('T1');
            row.open = true;
            const summary = row.querySelector<HTMLElement>('summary')!;
            summary.focus();
            app.update(makeSnapshot('completed'));
            assert.equal(app.row('T1'), row);
            assert.equal(row.open, true);
            assert.equal(
                app.host.querySelector<HTMLDetailsElement>(
                    '[data-section-id="completed"]',
                )!.open,
                true,
            );
            assert.equal(app.dom.window.document.activeElement, summary);
            assert.equal(
                app.host.querySelector<HTMLDetailsElement>(
                    '[data-section-id="held"]',
                )!.open,
                false,
            );
            app.mounted.dispose();
            const restored = mountBoard(app.host, () => {}, app.state);
            restored.update({
                type: 'snapshot',
                snapshot: makeSnapshot('completed'),
            });
            assert.equal(
                app.host.querySelector<HTMLDetailsElement>(
                    '[data-section-id="completed"]',
                )!.open,
                true,
            );
            restored.dispose();
        } finally {
            app.close();
        }
    });
}

test('フォーカスのないカードの移動や区分内更新では閉じた区分を開かない', () => {
    const app = setup();
    try {
        const next = {
            ...snapshot([card()]),
            sections: [
                {
                    id: 'execution',
                    title: '実行',
                    defaultOpen: true,
                    cards: [card()],
                },
                {
                    id: 'completed',
                    title: '完了',
                    defaultOpen: false,
                    cards: [] as BoardCard[],
                },
                { id: 'held', title: '保留', defaultOpen: false, cards: [] },
            ],
        };
        app.update(next);
        app.row('U1').open = true;
        app.host.querySelector<HTMLButtonElement>('.refresh')!.focus();
        app.update({
            ...next,
            sections: [
                { ...next.sections[0], cards: [] },
                { ...next.sections[1], cards: [card()] },
                next.sections[2],
            ],
        });
        assert.equal(app.row('U1').open, true);
        assert.equal(
            app.host.querySelector<HTMLDetailsElement>(
                '[data-section-id="completed"]',
            )!.open,
            false,
        );
        assert.equal(
            app.host.querySelector<HTMLDetailsElement>(
                '[data-section-id="held"]',
            )!.open,
            false,
        );
        assert.equal(
            app.dom.window.document.activeElement,
            app.host.querySelector('.refresh'),
        );
    } finally {
        app.close();
    }
});

test('詳細の各項目をspan・code・リンクごとに別行で表示し、原文・リンク・DOMを保持する', () => {
    const dom = new JSDOM(
        boardHtml('vscode-webview://unit', 'test-nonce', 'preview.js'),
        { pretendToBeVisual: true },
    );
    const host = dom.window.document.getElementById('board')!;
    const messages: BoardMessage[] = [];
    const board = mountBoard(host, (message) => messages.push(message));
    try {
        const item = {
            ...card(),
            fields: [
                {
                    label: 'ステータス',
                    parts: [
                        { text: '作業中' },
                        { text: 'feature/preview', code: true },
                        { text: '判断資料', link: link('reference') },
                    ],
                },
                {
                    label: 'コマンド',
                    pre: true,
                    parts: [
                        {
                            text: 'node verify.ts\n  --long-option=value',
                            code: true,
                        },
                    ],
                },
            ],
        };
        board.update({ type: 'snapshot', snapshot: snapshot([item]) });
        const values = host.querySelectorAll<HTMLElement>('.field-value');
        const parts = Array.from(values[0].children);
        assert.deepEqual(
            parts.map((part) => part.tagName),
            ['SPAN', 'CODE', 'BUTTON'],
        );
        for (const part of parts)
            assert.equal(dom.window.getComputedStyle(part).display, 'block');
        assert.equal(dom.window.getComputedStyle(parts[1]).marginTop, '4px');
        assert.equal(dom.window.getComputedStyle(parts[2]).marginTop, '4px');
        assert.equal(
            dom.window.getComputedStyle(values[1]).whiteSpace,
            'pre-wrap',
        );
        assert.equal(values[1].textContent, item.fields[1].parts[0].text);
        (parts[2] as HTMLButtonElement).click();
        assert.deepEqual(messages.at(-1), {
            type: 'open',
            linkId: 'reference',
        });
        board.update({
            type: 'snapshot',
            snapshot: snapshot([{ ...item, summary: '新しい補足' }]),
        });
        for (const [index, part] of parts.entries())
            assert.equal(values[0].children[index], part);
    } finally {
        board.dispose();
        dom.window.close();
    }
});

test('実行ボタンは正式受付前と対象外では押せず、IDと版だけを送り二重押下を止める', () => {
    const app = setup();
    try {
        const item = card();
        item.execution = { id: 'U1', revision: 'a'.repeat(64) };
        app.update(snapshot([item]));
        app.row('U1').open = true;
        const button = app.host.querySelector<HTMLButtonElement>(
            '[data-operation="execute"]',
        )!;
        assert.equal(button.disabled, true);
        app.mounted.update({
            type: 'execution-availability',
            available: true,
            reason: '',
        });
        assert.equal(button.disabled, false);
        button.click();
        button.click();
        assert.equal(
            app.messages.filter((m) => m.type === 'execute').length,
            1,
        );
        assert.deepEqual(app.messages.at(-1), {
            type: 'execute',
            id: 'U1',
            revision: 'a'.repeat(64),
        });
        assert.equal(button.disabled, true);
        app.mounted.update({
            type: 'execution-status',
            id: 'U1',
            blocked: false,
            message: '取り消しました',
        });
        assert.equal(button.disabled, false);
        item.execution = { ...item.execution, reason: 'hostは対象外です' };
        app.update(snapshot([item]));
        assert.equal(
            app.host.querySelector<HTMLButtonElement>(
                '[data-operation="execute"]',
            )!.disabled,
            true,
        );
        assert.match(app.host.textContent!, /hostは対象外/);
    } finally {
        app.close();
    }
});

test('実行場所バッジを畳んだ行に表示しhostで絞っても判断とタスクは残す', () => {
    const app = setup();
    try {
        const rows = [
            { ...card('U1'), executionPlace: 'host' as const },
            { ...card('U2'), executionPlace: 'devcontainer' as const },
            { ...card('U3'), executionPlace: 'unset' as const },
            { ...card('U4'), operations: [] },
        ];
        app.update(snapshot(rows));
        assert.equal(app.row('U1').open, false);
        assert.equal(
            app.row('U1').querySelector('.execution-place-badge')?.textContent,
            '実行場所: ホスト OS',
        );
        assert.equal(
            app
                .row('U1')
                .querySelector('.execution-place-badge')
                ?.getAttribute('data-place'),
            'host',
        );
        const select = app.host.querySelector<HTMLSelectElement>(
            '.execution-place-filter',
        )!;
        select.value = 'host';
        select.dispatchEvent(new app.dom.window.Event('change'));
        assert.equal(app.row('U1').hidden, false);
        assert.equal(app.row('U2').hidden, true);
        assert.equal(app.row('U3').hidden, true);
        assert.equal(app.row('U4').hidden, false);
        assert.equal(app.row('T1').hidden, false);
        const search = app.host.querySelector<HTMLInputElement>('input')!;
        search.value = 'U2';
        search.dispatchEvent(new app.dom.window.Event('input'));
        assert.equal(app.row('U1').hidden, true);
        assert.equal(app.row('U2').hidden, true);
        search.value = '';
        search.dispatchEvent(new app.dom.window.Event('input'));
        select.value = 'unset';
        select.dispatchEvent(new app.dom.window.Event('change'));
        assert.equal(app.row('U3').hidden, false);
        assert.equal(app.row('U1').hidden, true);
    } finally {
        app.close();
    }
});
test('場所の更新でカードの展開とスクロールを保ち、絞り込みをReload後も復元する', () => {
    const app = setup();
    let restored: ReturnType<typeof setup> | undefined;
    try {
        const row = { ...card('U1'), executionPlace: 'devcontainer' as const };
        app.update(snapshot([row]));
        const node = app.row('U1');
        node.open = true;
        app.host.scrollTop = 240;
        const select = app.host.querySelector<HTMLSelectElement>(
            '.execution-place-filter',
        )!;
        select.value = 'host';
        select.dispatchEvent(new app.dom.window.Event('change'));
        app.update(snapshot([{ ...row, executionPlace: 'host' }]));
        assert.equal(app.row('U1'), node);
        assert.equal(node.open, true);
        assert.equal(node.hidden, false);
        assert.equal(app.host.scrollTop, 240);
        app.mounted.dispose();
        restored = setup(app.state.getState());
        restored.update(snapshot([{ ...row, executionPlace: 'host' }]));
        assert.equal(
            restored.host.querySelector<HTMLSelectElement>('select')?.value,
            'host',
        );
        assert.equal(restored.row('U1').open, true);
        assert.equal(restored.row('U1').hidden, false);
    } finally {
        app.close();
        restored?.close();
    }
});
test('旧保存状態や不正な場所フィルターは全場所表示として復元する', () => {
    for (const saved of [
        { version: 1 },
        { version: 1, executionPlaceFilter: 'constructor' },
    ]) {
        const app = setup(saved);
        try {
            app.update(snapshot([{ ...card(), executionPlace: 'host' }]));
            assert.equal(
                app.host.querySelector<HTMLSelectElement>('select')?.value,
                'all',
            );
            assert.equal(app.row('U1').hidden, false);
        } finally {
            app.close();
        }
    }
});

test('同じIDの実行依頼を判断へ変更しても旧場所の非表示テキストを検索しない', () => {
    const app = setup();
    try {
        const row = card();
        app.update(snapshot([{ ...row, executionPlace: 'host' }]));
        const node = app.row('U1');
        app.update(snapshot([{ ...row, operations: [] }]));
        assert.equal(app.row('U1'), node);
        assert.equal(
            node.querySelector('.execution-place-badge')?.textContent,
            '',
        );
        const search = app.host.querySelector<HTMLInputElement>('input')!;
        search.value = 'ホスト OS';
        search.dispatchEvent(new app.dom.window.Event('input'));
        assert.equal(node.hidden, true);
        assert.equal(node.dataset.executionPlace, undefined);
    } finally {
        app.close();
    }
});
