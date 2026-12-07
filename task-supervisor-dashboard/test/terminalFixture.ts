import type * as vscode from 'vscode';
import type { TerminalHost } from '../src/executionTerminal.ts';
export function terminalFixture(observe: (text: string) => void = () => {}) {
    const listeners = new Set<(s: string) => void>();
    const output: string[] = [];
    let options!: vscode.ExtensionTerminalOptions;
    let disposeCount = 0;
    const emitter = {
        event: ((listener: (s: string) => void) => {
            listeners.add(listener);
            return {
                dispose() {
                    listeners.delete(listener);
                },
            };
        }) as vscode.Event<string>,
        fire(value: string) {
            for (const l of listeners) l(value);
        },
        dispose() {
            disposeCount++;
            listeners.clear();
        },
    };
    emitter.event((s) => {
        output.push(s);
        observe(s);
    });
    const terminal = {
        show() {
            options.pty.open(undefined);
        },
    } as vscode.Terminal;
    const host: TerminalHost = {
        emitter: () => emitter as vscode.EventEmitter<string>,
        create(value) {
            options = value;
            return terminal;
        },
    };
    return {
        host,
        output,
        get options() {
            return options;
        },
        get disposeCount() {
            return disposeCount;
        },
    };
}
