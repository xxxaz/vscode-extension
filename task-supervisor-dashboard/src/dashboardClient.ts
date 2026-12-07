import {
    type BoardCard,
    type BoardLink,
    type BoardMessage,
    type BoardOperation,
    type BoardSection,
    type BoardSnapshot,
    type BoardUpdate,
    EXECUTION_PLACES,
    type ExecutionPlace,
} from './dashboardTypes.ts';
import { groupWarnings } from './warningGroups.ts';

interface SavedState {
    version: 1;
    query: string;
    executionPlaceFilter: 'all' | ExecutionPlace;
    sections: Record<string, boolean>;
    cards: Record<string, boolean>;
    warningGroups: Record<string, boolean>;
    scrollTop: number;
    answerDrafts: Record<
        string,
        { text: string; revision: string; requestVersion?: string }
    >;
}
interface CardView {
    node: HTMLDetailsElement;
    summary: HTMLElement;
    id: HTMLElement;
    badge: HTMLElement;
    place: HTMLElement;
    title: HTMLElement;
    excerpt: HTMLElement;
    fields: HTMLElement;
    links: HTMLElement;
    operations: HTMLElement;
    signature: string;
    answer?: {
        container: HTMLElement;
        send: HTMLButtonElement;
        recommended: HTMLButtonElement;
        sync(): void;
        prepare(): void;
    };
    execution?: { sync(): void };
}
interface SectionView {
    node: HTMLDetailsElement;
    title: HTMLElement;
    count: HTMLElement;
    description: HTMLElement;
    list: HTMLElement;
    empty: HTMLElement;
    cards: Map<string, CardView>;
}
const operations = new Set(['complete', 'ran', 'answer']);
const MAX_DRAFT_BYTES = 8 * 1024 * 1024;

function restoreState(value: unknown): SavedState {
    const fallback: SavedState = {
        version: 1,
        query: '',
        executionPlaceFilter: 'all',
        sections: {},
        cards: {},
        warningGroups: {},
        scrollTop: 0,
        answerDrafts: Object.create(null),
    };
    if (!value || typeof value !== 'object') return fallback;
    const v = value as Partial<SavedState>;
    if (v.version !== 1) return fallback;
    const flags = (input: unknown): Record<string, boolean> => {
        const result: Record<string, boolean> = Object.create(null);
        if (input && typeof input === 'object') {
            for (const [key, flag] of Object.entries(input)) {
                if (typeof flag === 'boolean') result[key] = flag;
            }
        }
        return result;
    };
    const cards = flags(v.cards);
    const answerDrafts: SavedState['answerDrafts'] = Object.create(null);
    if (v.answerDrafts && typeof v.answerDrafts === 'object') {
        for (const [id, draft] of Object.entries(v.answerDrafts)) {
            if (
                /^U\d+[A-Z]*$/.test(id) &&
                draft &&
                typeof draft.text === 'string' &&
                typeof draft.revision === 'string' &&
                /^[a-f0-9]{64}$/.test(draft.revision) &&
                new TextEncoder().encode(draft.text).length <= 128 * 1024
            )
                answerDrafts[id] = {
                    text: draft.text,
                    revision: draft.revision,
                    ...(typeof draft.requestVersion === 'string' &&
                    /^[a-f0-9]{64}$/.test(draft.requestVersion)
                        ? { requestVersion: draft.requestVersion }
                        : {}),
                };
        }
    }
    for (const [key, open] of Object.entries(cards)) {
        if (!key.startsWith('[')) continue;
        try {
            const legacy: unknown = JSON.parse(key);
            if (
                Array.isArray(legacy) &&
                legacy.length === 2 &&
                typeof legacy[1] === 'string'
            ) {
                cards[legacy[1]] ??= open;
                delete cards[key];
            }
        } catch {
            delete cards[key];
        }
    }
    return {
        version: 1,
        query: typeof v.query === 'string' ? v.query : '',
        executionPlaceFilter:
            typeof v.executionPlaceFilter === 'string' &&
            Object.hasOwn(EXECUTION_PLACES, v.executionPlaceFilter)
                ? v.executionPlaceFilter
                : 'all',
        sections: flags(v.sections),
        cards,
        warningGroups: flags(v.warningGroups),
        answerDrafts,
        scrollTop:
            typeof v.scrollTop === 'number' && Number.isFinite(v.scrollTop)
                ? Math.max(0, v.scrollTop)
                : 0,
    };
}

export function mountBoard(
    host: HTMLElement,
    post: (message: BoardMessage) => void,
    state?: { getState(): unknown; setState(value: unknown): void },
): { update(message: BoardUpdate): void; dispose(): void } {
    const doc = host.ownerDocument;
    const window = doc.defaultView;
    if (!window) throw new Error('一覧を表示するウィンドウがありません');
    const saved = restoreState(state?.getState());
    let draftBytes = Object.values(saved.answerDrafts).reduce(
        (total, draft) => total + new TextEncoder().encode(draft.text).length,
        0,
    );
    let scrollTimer: number | undefined;
    const sections = new Map<string, SectionView>();
    const clickActions = new WeakMap<HTMLElement, () => void>();
    const openKeys = new WeakMap<
        HTMLElement,
        { kind: 'sections' | 'cards' | 'warningGroups'; key: string }
    >();
    let busy = false;
    let executionAvailable = false;
    let executionReason = '本人実行の正式受付を確認中です';
    const executionStatuses = new Map<
        string,
        { blocked: boolean; message: string }
    >();
    let disposed = false;
    let restored = false;
    const countButtons = new Map<string, HTMLButtonElement>();
    let supervisorButton: HTMLButtonElement | undefined;
    let warningSignature = '';
    const warningViews = new Map<
        string,
        {
            node: HTMLDetailsElement;
            title: HTMLElement;
            body: HTMLElement;
            signature: string;
        }
    >();
    const make = <K extends keyof HTMLElementTagNameMap>(
        tag: K,
        className = '',
        text = '',
    ) => {
        const node = doc.createElement(tag);
        node.className = className;
        node.textContent = text;
        return node;
    };
    const setText = (node: HTMLElement, text: string) => {
        if (node.textContent !== text) node.textContent = text;
    };
    const root = make('main', 'board');
    const header = make('header', 'board-header');
    const headingRow = make('div', 'heading-row');
    const title = make('h1', '', '進行中タスク');
    const refresh = make('button', 'refresh', '更新');
    refresh.type = 'button';
    clickActions.set(refresh, () => post({ type: 'refresh' }));
    headingRow.append(title, refresh);
    const metadata = make('p', 'metadata', '一覧を読み込んでいます…');
    const supervisor = make('div', 'supervisor');
    const counts = make('nav', 'counts');
    counts.setAttribute('aria-label', '一覧の件数と移動');
    const filterLabel = make('label', 'filter-label', '一覧を検索');
    const filter = make('input', 'filter');
    filter.type = 'search';
    filter.placeholder = 'ID・要約・本文・状態';
    filter.value = saved.query;
    filter.setAttribute('aria-label', '一覧を検索');
    filterLabel.append(filter);
    const placeLabel = make(
        'label',
        'filter-label',
        '実行場所（実行依頼のみ）',
    );
    const placeFilter = make('select', 'filter execution-place-filter');
    placeFilter.setAttribute('aria-label', '実行場所で絞り込む');
    const allPlaces = make('option', '', 'すべての実行場所');
    allPlaces.value = 'all';
    placeFilter.append(allPlaces);
    for (const [value, label] of Object.entries(EXECUTION_PLACES)) {
        const option = make('option', '', label);
        option.value = value;
        placeFilter.append(option);
    }
    placeFilter.value = saved.executionPlaceFilter;
    placeLabel.append(placeFilter);
    const filters = make('div', 'filters');
    filters.append(filterLabel, placeLabel);
    header.append(headingRow, metadata, supervisor, counts, filters);
    const status = make('p', 'status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.hidden = true;
    const warnings = make('aside', 'warnings');
    warnings.setAttribute('aria-label', '読み取りの注意');
    warnings.hidden = true;
    const content = make('div', 'sections');
    const empty = make('p', 'board-empty', '表示する項目はありません。');
    empty.hidden = true;
    root.append(header, status, warnings, content, empty);
    host.append(root);

    const scrollElement = () => doc.scrollingElement ?? doc.documentElement;
    const persist = () => {
        if (disposed) return;
        saved.scrollTop = host.scrollTop || scrollElement().scrollTop;
        state?.setState({
            ...saved,
            sections: { ...saved.sections },
            cards: { ...saved.cards },
            warningGroups: { ...saved.warningGroups },
            answerDrafts: { ...saved.answerDrafts },
        });
    };
    const persistScroll = () => {
        if (scrollTimer !== undefined) window.clearTimeout(scrollTimer);
        scrollTimer = window.setTimeout(() => {
            scrollTimer = undefined;
            persist();
        }, 150);
    };
    const saveDraft = (
        id: string,
        draft: SavedState['answerDrafts'][string],
    ) => {
        const bytes = new TextEncoder().encode(draft.text).length;
        const previousBytes = new TextEncoder().encode(
            saved.answerDrafts[id]?.text ?? '',
        ).length;
        if (
            bytes > 128 * 1024 ||
            draftBytes - previousBytes + bytes > MAX_DRAFT_BYTES
        )
            return false;
        draftBytes += bytes - previousBytes;
        saved.answerDrafts[id] = draft;
        persist();
        return true;
    };
    const jumpToSection = (id: string) => {
        const section = sections.get(id);
        if (!section) return;
        section.node.open = true;
        saved.sections[id] = true;
        section.node.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
        section.node.querySelector('summary')?.focus({ preventScroll: true });
        persist();
    };
    const followLink = (link: BoardLink) => {
        if (link.target.kind !== 'task') {
            post({ type: 'open', linkId: link.id });
            return;
        }
        const targetId = link.target.id;
        for (const [sectionId, section] of sections) {
            const card =
                section.cards.get(targetId) ??
                section.cards.get(`task:${targetId}`);
            if (!card) continue;
            filter.value = '';
            saved.query = '';
            applyFilter();
            section.node.open = true;
            card.node.open = true;
            saved.sections[sectionId] = true;
            saved.cards[card.node.dataset.cardId ?? targetId] = true;
            card.node.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
            card.summary.focus({ preventScroll: true });
            persist();
            return;
        }
        status.hidden = false;
        status.dataset.state = 'warning';
        status.textContent = `${targetId} は現在の一覧にありません。`;
    };
    const linkButton = (link: BoardLink, text = link.label) => {
        const button = make('button', 'text-link', text);
        button.type = 'button';
        button.title = link.label;
        clickActions.set(button, () => followLink(link));
        return button;
    };
    const setBusy = (value: boolean) => {
        busy = value;
        root.setAttribute('aria-busy', String(value));
        for (const button of root.querySelectorAll<HTMLButtonElement>(
            '.operation',
        )) {
            button.disabled = value;
        }
        for (const section of sections.values())
            for (const card of section.cards.values()) {
                card.answer?.sync();
                card.execution?.sync();
            }
    };
    const sendOperation = (
        operation: BoardOperation,
        answer?: string,
        contextToken?: string,
    ) => {
        if (busy || !operations.has(operation.operation)) return;
        setBusy(true);
        status.hidden = false;
        status.dataset.state = 'busy';
        status.textContent = '処理中 — 確認画面と記録結果を待っています。';
        post({
            type: 'operation',
            operation: operation.operation,
            id: operation.id,
            revision: operation.revision,
            ...(answer !== undefined ? { answer } : {}),
            ...(contextToken ? { contextToken } : {}),
        });
    };
    function applyFilter() {
        const query = filter.value.trim().toLocaleLowerCase();
        const narrowed = !!query || placeFilter.value !== 'all';
        const noMatch =
            placeFilter.value !== 'all'
                ? '絞り込み条件に一致する項目はありません。'
                : '検索に一致する項目はありません。';
        let visible = 0;
        for (const section of sections.values()) {
            let count = 0;
            for (const card of section.cards.values()) {
                card.node.hidden =
                    (Boolean(query) &&
                        !card.node.textContent
                            ?.toLocaleLowerCase()
                            .includes(query)) ||
                    (placeFilter.value !== 'all' &&
                        card.node.dataset.executionPlace !== undefined &&
                        card.node.dataset.executionPlace !== placeFilter.value);
                if (!card.node.hidden) count++;
            }
            section.empty.hidden = count !== 0;
            section.empty.textContent = narrowed
                ? noMatch
                : '現在、該当する項目はありません。';
            section.count.textContent = narrowed
                ? `${count} / ${section.cards.size}件`
                : `${section.cards.size}件`;
            visible += count;
        }
        empty.hidden = visible > 0;
        empty.textContent = narrowed ? noMatch : '表示する項目はありません。';
    }
    const createCard = (card: BoardCard): CardView => {
        const node = make('details', 'card');
        node.dataset.cardId = card.id;
        const key = card.id;
        node.open = saved.cards[key] ?? false;
        openKeys.set(node, { kind: 'cards', key });
        const summary = make('summary', 'card-summary');
        const id = make('span', 'card-id');
        const badge = make('span', 'badge');
        const place = make('span', 'execution-place-badge');
        place.hidden = true;
        const title = make('span', 'card-title');
        const excerpt = make('span', 'card-excerpt');
        summary.append(id, badge, place, title, excerpt);
        const body = make('div', 'card-body');
        const fields = make('dl', 'fields');
        const links = make('div', 'card-links');
        const ops = make('div', 'operations');
        body.append(fields, links, ops);
        node.append(summary, body);
        return {
            node,
            summary,
            id,
            badge,
            place,
            title,
            excerpt,
            fields,
            links,
            operations: ops,
            signature: '',
        };
    };
    const patchCard = (view: CardView, card: BoardCard) => {
        const signature = JSON.stringify(card);
        if (signature === view.signature) return;
        view.signature = signature;
        view.node.dataset.tone = card.tone ?? 'normal';
        setText(view.id, card.id);
        view.id.hidden = !/^(?:T\d+|U\d+[A-Z]*)$/.test(card.id);
        setText(view.badge, card.badge ?? '');
        view.badge.hidden = !card.badge;
        view.place.hidden = card.executionPlace === undefined;
        if (card.executionPlace !== undefined) {
            view.node.dataset.executionPlace = card.executionPlace;
            view.place.dataset.place = card.executionPlace;
            setText(
                view.place,
                `実行場所: ${EXECUTION_PLACES[card.executionPlace]}`,
            );
        } else {
            delete view.node.dataset.executionPlace;
            delete view.place.dataset.place;
            setText(view.place, '');
        }
        setText(view.title, card.title);
        setText(view.excerpt, card.summary);
        view.excerpt.hidden =
            !card.summary.trim() || card.summary.trim() === card.title.trim();
        const placeChildren = (
            parent: HTMLElement,
            children: HTMLElement[],
        ) => {
            children.forEach((child, index) => {
                if (parent.children[index] !== child)
                    parent.insertBefore(child, parent.children[index] ?? null);
            });
            for (const child of Array.from(parent.children)) {
                if (!children.includes(child as HTMLElement)) child.remove();
            }
        };
        const fieldNodes = card.fields.map((field, index) => {
            const row =
                (view.fields.children[index] as HTMLElement | undefined) ??
                make('div', 'field');
            let label = row.querySelector('dt');
            let value = row.querySelector('dd');
            if (!label || !value) {
                label = make('dt');
                value = make('dd');
                row.append(label, value);
            }
            setText(label, field.label);
            const tag = field.pre ? 'PRE' : 'DIV';
            let text = value.firstElementChild as HTMLElement | null;
            if (text?.tagName !== tag) {
                text = make(field.pre ? 'pre' : 'div', 'field-value');
                value.replaceChildren(text);
            }
            const partNodes = field.parts.map((part, partIndex) => {
                const tag = part.link ? 'BUTTON' : part.code ? 'CODE' : 'SPAN';
                let node = text.children[partIndex] as HTMLElement | undefined;
                if (node?.tagName !== tag)
                    node = make(
                        part.link ? 'button' : part.code ? 'code' : 'span',
                    );
                setText(node, part.text);
                if (part.link) {
                    const link = part.link;
                    node.className = 'text-link';
                    (node as HTMLButtonElement).type = 'button';
                    node.title = link.label;
                    clickActions.set(node, () => followLink(link));
                }
                return node;
            });
            placeChildren(text, partNodes);
            return row;
        });
        placeChildren(view.fields, fieldNodes);
        const links = card.links.map((link, index) => {
            const button =
                (view.links.children[index] as HTMLButtonElement | undefined) ??
                linkButton(link);
            setText(button, link.label);
            button.title = link.label;
            clickActions.set(button, () => followLink(link));
            return button;
        });
        placeChildren(view.links, links);
        view.links.hidden = card.links.length === 0;
        const previousButtons = new Map(
            Array.from(
                view.operations.querySelectorAll<HTMLButtonElement>('button'),
            ).map((button) => [button.dataset.operation, button]),
        );
        const buttons: HTMLElement[] = [];
        if (card.command) {
            const command = card.command;
            const button =
                previousButtons.get('copy-command') ??
                make('button', 'copy-command refresh');
            button.type = 'button';
            button.dataset.operation = 'copy-command';
            button.textContent = 'コマンドをコピー';
            clickActions.set(button, () =>
                post({
                    type: 'copy-command',
                    id: command.id,
                    revision: command.revision,
                }),
            );
            buttons.push(button);
        }
        if (card.execution) {
            const execution = card.execution;
            const button =
                previousButtons.get('execute') ??
                make('button', 'execute refresh');
            button.type = 'button';
            button.dataset.operation = 'execute';
            setText(button, '実行する');
            const reason = make('span', 'execution-reason');
            view.execution = {
                sync() {
                    const state = executionStatuses.get(execution.id);
                    const problem =
                        (execution.reason ??
                            (!executionAvailable ? executionReason : '')) ||
                        (state?.blocked ? state.message : '');
                    button.disabled = busy || !!problem;
                    button.title =
                        problem ||
                        'DevContainerの専用ターミナルで、全文確認の後に実行します';
                    reason.textContent = problem || state?.message || '';
                    reason.hidden = !reason.textContent;
                },
            };
            view.execution.sync();
            clickActions.set(button, () => {
                if (button.disabled) return;
                executionStatuses.set(execution.id, {
                    blocked: true,
                    message: '全文の確認と実行の準備中です',
                });
                view.execution?.sync();
                post({
                    type: 'execute',
                    id: execution.id,
                    revision: execution.revision,
                });
            });
            buttons.push(button, reason);
        } else view.execution = undefined;
        for (const operation of card.operations) {
            if (!operations.has(operation.operation)) continue;
            if (operation.operation === 'answer') {
                if (!view.answer) {
                    const container = make('div', 'answer-editor');
                    const label = make(
                        'label',
                        'answer-label',
                        '回答（原文をそのまま記録）',
                    );
                    const input = make('textarea', 'answer-input');
                    input.rows = 4;
                    input.readOnly = true;
                    input.setAttribute('aria-label', `${card.id} の回答`);
                    input.placeholder = '判断への回答を入力してください';
                    input.value = saved.answerDrafts[card.id]?.text ?? '';
                    label.append(input);
                    const hint = make('p', 'answer-hint');
                    const send = make('button', 'operation', '回答する');
                    send.type = 'button';
                    send.dataset.operation = 'answer';
                    const recommended = make(
                        'button',
                        'operation',
                        '推奨で進める',
                    );
                    recommended.type = 'button';
                    recommended.dataset.operation = 'answer-recommended';
                    const review = make(
                        'button',
                        'refresh',
                        '更新された本文と資料を確認しました',
                    );
                    review.type = 'button';
                    const sync = () => {
                        const current = view.node.dataset.answerRevision ?? '';
                        const draft = saved.answerDrafts[card.id];
                        const token = view.node.dataset.contextToken;
                        const error = view.node.dataset.answerError;
                        const stale =
                            !!draft?.text &&
                            (draft.revision !== current ||
                                (!!token &&
                                    draft.requestVersion !==
                                        view.node.dataset.requestVersion));
                        const large =
                            new TextEncoder().encode(input.value).length >
                            128 * 1024;
                        send.disabled =
                            busy ||
                            !token ||
                            stale ||
                            large ||
                            view.node.dataset.draftUnsaved === 'true' ||
                            !input.value.trim();
                        recommended.disabled = busy || !!error;
                        review.hidden = !stale && !error;
                        review.textContent = error
                            ? '回答の準備を再試行'
                            : !token
                              ? '更新内容を読み直す'
                              : '更新された本文と資料を確認しました';
                        review.disabled = busy;
                        hint.textContent =
                            (large
                                ? '回答は128 KiB以内で入力してください。この入力は未保存です。'
                                : undefined) ??
                            (view.node.dataset.draftUnsaved === 'true'
                                ? '下書き保存の合計上限8 MiBを超えています。この入力は未保存です。ほかの回答を完了するか、この入力を短くしてください。'
                                : undefined) ??
                            error ??
                            (large
                                ? '回答は128 KiB以内で入力してください。'
                                : stale
                                  ? '本文または資料の指定が更新されました。下書きは保持しています。更新内容を確認してから送信してください。'
                                  : token
                                    ? '送信前に依頼・資料と回答を確認します。保存結果は画面上部に表示します。'
                                    : '回答欄を選ぶと、入力時点の依頼と資料の版を確認します。');
                    };
                    const prepare = () => {
                        if (view.node.dataset.contextPending === 'true') return;
                        view.node.dataset.contextPending = 'true';
                        delete view.node.dataset.answerError;
                        input.readOnly = true;
                        post({
                            type: 'prepare-answer',
                            id: card.id,
                            revision: view.node.dataset.answerRevision ?? '',
                        });
                        sync();
                    };
                    input.addEventListener('focus', () => {
                        if (!view.node.dataset.contextToken) prepare();
                    });
                    input.addEventListener('input', () => {
                        const previous = saved.answerDrafts[card.id];
                        const stored = saveDraft(card.id, {
                            text: input.value,
                            revision: previous?.text
                                ? previous.revision
                                : (view.node.dataset.answerRevision ?? ''),
                            requestVersion: previous?.text
                                ? previous.requestVersion
                                : view.node.dataset.requestVersion,
                        });
                        view.node.dataset.draftUnsaved = String(!stored);
                        sync();
                    });
                    clickActions.set(review, () => {
                        if (
                            view.node.dataset.answerError ||
                            !view.node.dataset.contextToken
                        ) {
                            prepare();
                            return;
                        }
                        const stored = saveDraft(card.id, {
                            text: input.value,
                            revision: view.node.dataset.answerRevision ?? '',
                            requestVersion: view.node.dataset.requestVersion,
                        });
                        view.node.dataset.draftUnsaved = String(!stored);
                        sync();
                    });
                    container.append(label, hint, send, recommended, review);
                    view.answer = {
                        container,
                        send,
                        recommended,
                        sync,
                        prepare,
                    };
                }
                const editor = view.answer;
                if (
                    view.node.dataset.answerRevision &&
                    view.node.dataset.answerRevision !== operation.revision
                ) {
                    delete view.node.dataset.contextToken;
                    delete view.node.dataset.contextPending;
                    delete view.node.dataset.answerError;
                    editor.container
                        .querySelector<HTMLTextAreaElement>('textarea')
                        ?.setAttribute('readonly', '');
                }
                view.node.dataset.answerRevision = operation.revision;
                clickActions.set(editor.send, () => {
                    const draft = saved.answerDrafts[card.id];
                    if (
                        !draft?.text.trim() ||
                        draft.revision !== operation.revision
                    )
                        return;
                    sendOperation(
                        operation,
                        draft.text,
                        view.node.dataset.contextToken,
                    );
                });
                clickActions.set(editor.recommended, () =>
                    sendOperation(operation, '推奨で'),
                );
                editor.sync();
                buttons.push(editor.container);
                continue;
            }
            const button =
                previousButtons.get(operation.operation) ??
                make('button', 'operation');
            button.type = 'button';
            button.dataset.operation = operation.operation;
            setText(button, operation.label);
            button.disabled = busy;
            clickActions.set(button, () => sendOperation(operation));
            buttons.push(button);
        }
        for (let index = 0; index < buttons.length; index++) {
            if (view.operations.children[index] !== buttons[index])
                view.operations.insertBefore(
                    buttons[index],
                    view.operations.children[index] ?? null,
                );
        }
        for (const child of Array.from(view.operations.children)) {
            if (!buttons.includes(child as HTMLButtonElement)) child.remove();
        }
        view.operations.hidden = buttons.length === 0;
    };
    const createSection = (section: BoardSection): SectionView => {
        const node = make('details', 'board-section');
        node.dataset.sectionId = section.id;
        node.open = saved.sections[section.id] ?? section.defaultOpen;
        openKeys.set(node, { kind: 'sections', key: section.id });
        const summary = make('summary', 'section-summary');
        const title = make('h2');
        const count = make('span', 'section-count');
        summary.append(title, count);
        const description = make('p', 'section-description');
        const list = make('div', 'card-list');
        const empty = make('p', 'section-empty');
        node.append(summary, description, list, empty);
        return {
            node,
            title,
            count,
            description,
            list,
            empty,
            cards: new Map(),
        };
    };
    const render = (next: BoardSnapshot) => {
        let pruned = false;
        for (const id of next.closedDecisionIds ?? []) {
            for (const section of sections.values()) {
                const view = section.cards.get(id);
                if (view?.answer) {
                    view.answer.container.remove();
                    view.answer = undefined;
                }
            }
            const draft = saved.answerDrafts[id];
            if (!draft) continue;
            draftBytes -= new TextEncoder().encode(draft.text).length;
            delete saved.answerDrafts[id];
            pruned = true;
        }
        if (pruned) persist();
        const previousCards = new Map<string, CardView>();
        for (const section of sections.values()) {
            for (const [id, card] of section.cards) {
                previousCards.set(id, card);
                saved.cards[id] = card.node.open;
            }
        }
        const nextCardIds = new Set(
            next.sections.flatMap((section) =>
                section.cards.map((card) => card.id),
            ),
        );
        for (const id of Object.keys(saved.cards)) {
            if (!nextCardIds.has(id)) delete saved.cards[id];
        }
        const focused =
            doc.activeElement instanceof window.HTMLElement
                ? doc.activeElement
                : null;
        const focusedCard = focused?.closest('.card');
        const focusedSectionId =
            focused?.closest<HTMLElement>('.board-section')?.dataset.sectionId;
        let expandedForFocus = false;
        const scrolls: [Element, number, number][] = [
            host,
            scrollElement(),
            ...root.querySelectorAll('pre'),
        ].map((node) => [node, node.scrollTop, node.scrollLeft]);
        const date = new Date(next.updatedAt);
        setText(
            metadata,
            `更新 ${Number.isNaN(date.getTime()) ? '時刻不明' : date.toLocaleString('ja-JP')} · ${next.source === 'authoritative' ? '常駐部の正本' : '監督台帳'}${next.workspace ? ` · ${next.workspace}` : ''}`,
        );
        if (next.supervisor) {
            const link = next.supervisor;
            supervisorButton ??= linkButton(link);
            setText(supervisorButton, `監督: ${link.label}`);
            supervisorButton.title = link.label;
            clickActions.set(supervisorButton, () => followLink(link));
            if (!supervisorButton.isConnected)
                supervisor.append(supervisorButton);
        } else {
            supervisorButton?.remove();
            supervisorButton = undefined;
        }
        const countKeys = new Set<string>();
        next.counts.forEach((count, index) => {
            const key = JSON.stringify([count.section, count.label]);
            countKeys.add(key);
            const button =
                countButtons.get(key) ?? make('button', 'count-link');
            countButtons.set(key, button);
            button.type = 'button';
            setText(button, `${count.label} ${count.value}件`);
            clickActions.set(button, () => jumpToSection(count.section));
            if (counts.children[index] !== button)
                counts.insertBefore(button, counts.children[index] ?? null);
        });
        for (const [key, button] of countButtons) {
            if (!countKeys.has(key)) {
                button.remove();
                countButtons.delete(key);
            }
        }
        const nextWarningSignature = JSON.stringify(next.warnings);
        if (warningSignature !== nextWarningSignature) {
            warningSignature = nextWarningSignature;
            const groups = groupWarnings(next.warnings);
            const keys = new Set(groups.map((group) => group.key));
            for (const key of Object.keys(saved.warningGroups)) {
                if (!keys.has(key)) delete saved.warningGroups[key];
            }
            for (const [key, view] of warningViews) {
                if (!keys.has(key)) {
                    view.node.remove();
                    warningViews.delete(key);
                    delete saved.warningGroups[key];
                }
            }
            groups.forEach((group, index) => {
                let view = warningViews.get(group.key);
                if (!view) {
                    const node = make('details', 'warning-group');
                    const title = make('summary', 'warning-summary');
                    const body = make('div', 'warning-body');
                    node.append(title, body);
                    node.open = saved.warningGroups[group.key] ?? false;
                    openKeys.set(node, {
                        kind: 'warningGroups',
                        key: group.key,
                    });
                    view = { node, title, body, signature: '' };
                    warningViews.set(group.key, view);
                }
                setText(view.title, `${group.count}件 · ${group.title}`);
                const signature = JSON.stringify([
                    group.targets,
                    group.messages,
                ]);
                if (view.signature !== signature) {
                    view.signature = signature;
                    const targets = make('p', 'warning-targets');
                    targets.hidden = group.targets.length === 0;
                    setText(targets, `対象: ${group.targets.join('、')}`);
                    const messages = make('ul', 'warning-messages');
                    messages.append(
                        ...group.messages.map((message) =>
                            make('li', 'warning-message', message),
                        ),
                    );
                    view.body.replaceChildren(targets, messages);
                }
                if (warnings.children[index] !== view.node)
                    warnings.insertBefore(
                        view.node,
                        warnings.children[index] ?? null,
                    );
            });
        }
        warnings.hidden = next.warnings.length === 0;
        const ids = new Set(next.sections.map((section) => section.id));
        for (const [id, section] of sections) {
            if (!ids.has(id)) {
                section.node.remove();
                sections.delete(id);
            }
        }
        next.sections.forEach((section, index) => {
            const view = sections.get(section.id) ?? createSection(section);
            sections.set(section.id, view);
            setText(view.title, section.title);
            setText(view.description, section.description ?? '');
            view.description.hidden = !section.description;
            const ids = new Set(section.cards.map((card) => card.id));
            for (const [id, card] of view.cards) {
                if (!ids.has(id)) {
                    if (!nextCardIds.has(id)) card.node.remove();
                    view.cards.delete(id);
                }
            }
            section.cards.forEach((card, cardIndex) => {
                const row = previousCards.get(card.id) ?? createCard(card);
                view.cards.set(card.id, row);
                if (
                    row.node === focusedCard &&
                    focusedSectionId &&
                    focusedSectionId !== section.id
                ) {
                    view.node.open = true;
                    saved.sections[section.id] = true;
                    expandedForFocus = true;
                }
                patchCard(row, card);
                if (view.list.children[cardIndex] !== row.node)
                    view.list.insertBefore(
                        row.node,
                        view.list.children[cardIndex] ?? null,
                    );
            });
            if (content.children[index] !== view.node)
                content.insertBefore(
                    view.node,
                    content.children[index] ?? null,
                );
        });
        applyFilter();
        for (const [node, top, left] of scrolls) {
            node.scrollTop = top;
            node.scrollLeft = left;
        }
        if (focused?.isConnected && doc.activeElement !== focused)
            focused.focus({ preventScroll: true });
        if (!restored) {
            restored = true;
            host.scrollTop = saved.scrollTop;
            scrollElement().scrollTop = saved.scrollTop;
        }
        if (expandedForFocus) persist();
    };
    const onClick = (event: Event) => {
        const target = event.target;
        if (!(target instanceof window.Element)) return;
        const button = target.closest<HTMLElement>('button');
        if (button && root.contains(button)) clickActions.get(button)?.();
    };
    const onToggle = (event: Event) => {
        const target = event.target;
        if (!(target instanceof window.HTMLDetailsElement)) return;
        const key = openKeys.get(target);
        if (key) {
            saved[key.kind][key.key] = target.open;
            persist();
        }
    };
    const onInput = () => {
        saved.query = filter.value;
        applyFilter();
        persist();
    };
    const onPlaceChange = () => {
        saved.executionPlaceFilter = placeFilter.value as
            | 'all'
            | ExecutionPlace;
        applyFilter();
        persist();
    };
    root.addEventListener('click', onClick);
    root.addEventListener('toggle', onToggle, true);
    filter.addEventListener('input', onInput);
    placeFilter.addEventListener('change', onPlaceChange);
    doc.addEventListener('scroll', persistScroll, true);
    window.addEventListener('pagehide', persist);
    post({ type: 'ready' });
    return {
        update(message) {
            if (disposed) return;
            if (message.type === 'snapshot') render(message.snapshot);
            else if (message.type === 'execution-availability') {
                executionAvailable = message.available;
                executionReason = message.reason;
                for (const section of sections.values())
                    for (const card of section.cards.values())
                        card.execution?.sync();
            } else if (message.type === 'execution-status') {
                executionStatuses.set(message.id, {
                    blocked: message.blocked,
                    message: message.message,
                });
                for (const section of sections.values())
                    for (const card of section.cards.values())
                        card.execution?.sync();
            } else if (message.type === 'answer-prepared') {
                for (const section of sections.values())
                    for (const card of section.cards.values()) {
                        if (
                            card.node.dataset.cardId !== message.id ||
                            card.node.dataset.answerRevision !==
                                message.revision ||
                            !card.answer
                        )
                            continue;
                        delete card.node.dataset.contextPending;
                        if (message.error) {
                            card.node.dataset.answerError = message.error;
                            delete card.node.dataset.contextToken;
                        } else if (
                            message.contextToken &&
                            message.requestVersion
                        ) {
                            card.node.dataset.contextToken =
                                message.contextToken;
                            card.node.dataset.requestVersion =
                                message.requestVersion;
                            delete card.node.dataset.answerError;
                        }
                        const input =
                            card.answer.container.querySelector<HTMLTextAreaElement>(
                                'textarea',
                            );
                        if (input)
                            input.readOnly = !card.node.dataset.contextToken;
                        card.answer.sync();
                    }
            } else {
                if (message.failed)
                    for (const section of sections.values())
                        for (const card of section.cards.values()) {
                            if (!card.answer) continue;
                            delete card.node.dataset.contextToken;
                            card.node.dataset.answerError = message.message;
                            card.answer.container
                                .querySelector<HTMLTextAreaElement>('textarea')
                                ?.setAttribute('readonly', '');
                        }
                setBusy(message.busy ?? false);
                status.hidden = !message.message;
                status.dataset.state = message.failed
                    ? 'failed'
                    : message.busy
                      ? 'busy'
                      : message.state === 'pending'
                        ? 'pending'
                        : message.state === 'error'
                          ? 'error'
                          : (message.state ?? 'info');
                status.textContent = message.message;
            }
        },
        dispose() {
            if (disposed) return;
            persist();
            if (scrollTimer !== undefined) window.clearTimeout(scrollTimer);
            disposed = true;
            root.removeEventListener('click', onClick);
            root.removeEventListener('toggle', onToggle, true);
            filter.removeEventListener('input', onInput);
            placeFilter.removeEventListener('change', onPlaceChange);
            doc.removeEventListener('scroll', persistScroll, true);
            window.removeEventListener('pagehide', persist);
            root.remove();
            sections.clear();
        },
    };
}
