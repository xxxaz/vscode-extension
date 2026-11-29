export interface WarningGroup {
    key: string;
    title: string;
    count: number;
    targets: string[];
    messages: string[];
}

const branch = String.raw`(?:merge|feature|bugfix|hotfix|refactoring|document|test|integrate|release|staging|style)/[^\s:]+`;
const batchTargets = new RegExp(
    String.raw`(^| / )((?:${branch})(?:\s+${branch})*|(?:#\d+)(?:\s+#\d+)*): `,
    'g',
);

function compact(value: string): string {
    const line = value
        .trimStart()
        .split('\n', 1)[0]
        .replace(/\s+/g, ' ')
        .trim();
    return line.length > 100 ? `${line.slice(0, 100)}…` : line;
}

function actionsTemplate(message: string): string {
    return message.replace(
        /(https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/actions\/runs\/)\d+(\/job\/\d+)?/g,
        (_match, prefix: string, job: string | undefined) =>
            `${prefix}{run}${job ? '/job/{job}' : ''}`,
    );
}

function describe(message: string): {
    key: string;
    title: string;
    targets: string[];
    sessions?: boolean;
} {
    const missing = /^見つからないセッション\s+(.+)$/.exec(message);
    if (missing) {
        const targets = missing[1].trim().split(/\s+/);
        if (targets.every((id) => /^[a-z][a-z0-9_-]*:[a-z0-9_-]+$/i.test(id)))
            return {
                key: JSON.stringify(['missing-sessions']),
                title: '見つからないセッション',
                targets,
                sessions: true,
            };
    }
    const fetch = /^GitHub (PR #\d+|ブランチ \S+) 取得失敗: ([\s\S]+)$/.exec(
        message,
    );
    if (fetch) {
        const category = fetch[1].startsWith('PR ') ? 'PR' : 'ブランチ';
        const reason = fetch[2].replace(batchTargets, '$1対象: ');
        return {
            key: JSON.stringify(['github-fetch', category, reason]),
            title: `GitHub ${category} の取得失敗: ${compact(reason)}`,
            targets: [fetch[1]],
        };
    }
    const action =
        /^GitHub Actions(?: PR #(\d+))?\s*[:：]\s*([\s\S]+)$/.exec(message) ??
        /^(?:GitHub )?PR #(\d+) (?:GitHub )?Actions\s*[:：]\s*([\s\S]+)$/.exec(
            message,
        );
    if (action) {
        const template = actionsTemplate(action[2]);
        return {
            key: JSON.stringify(['github-actions', template]),
            title: `GitHub Actions: ${compact(template)}`,
            targets: action[1] ? [`PR #${action[1]}`] : [],
        };
    }
    return {
        key: JSON.stringify(['message', message]),
        title: compact(message) || '内容のない警告',
        targets: [],
    };
}

export function groupWarnings(messages: readonly string[]): WarningGroup[] {
    const groups = new Map<
        string,
        { group: WarningGroup; targets: Set<string> }
    >();
    for (const message of messages) {
        const description = describe(message);
        let entry = groups.get(description.key);
        if (!entry) {
            entry = {
                group: {
                    key: description.key,
                    title: description.title,
                    count: 0,
                    targets: [],
                    messages: [],
                },
                targets: new Set(),
            };
            groups.set(description.key, entry);
        }
        const group = entry.group;
        group.messages.push(message);
        const seen = entry.targets;
        for (const target of description.targets) {
            if (!seen.has(target)) {
                seen.add(target);
                group.targets.push(target);
            }
        }
        group.count = description.sessions
            ? group.targets.length
            : group.messages.length;
    }
    return [...groups.values()].map((entry) => entry.group);
}
