import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';

test('配布用node18 bundleはSymbol.disposeのない拡張hostでも期限resourceを解放する', async () => {
    const code = buildSync({
        entryPoints: [
            fileURLToPath(
                new URL('../src/executionCapture.ts', import.meta.url),
            ),
        ],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node18',
        write: false,
    }).outputFiles[0].text;
    const noDispose = function (description?: string) {
        return Symbol(description);
    };
    const descriptors = Object.fromEntries(
        Object.entries(Object.getOwnPropertyDescriptors(Symbol)).filter(
            ([key]) => key !== 'dispose',
        ),
    );
    Object.defineProperties(noDispose, descriptors);
    const module = {
        exports: {} as {
            withDeadline<T>(work: Promise<T>, ms: number): Promise<T>;
        },
    };
    runInNewContext(code, {
        module,
        exports: module.exports,
        require: createRequire(import.meta.url),
        Symbol: noDispose,
        setTimeout,
        clearTimeout,
        TextEncoder,
        TextDecoder,
        Buffer,
    });
    assert.equal(
        await module.exports.withDeadline(Promise.resolve('確認'), 100),
        '確認',
    );
    await assert.rejects(module.exports.withDeadline(new Promise(() => {}), 1));
});
