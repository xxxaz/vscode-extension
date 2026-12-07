// cspell:words TYPELESS
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { projectBoard } from '../src/boardModel.ts';
import { boardHtml } from '../src/dashboardWebview.ts';

// 人工本人callerと一時DBだけを使う実画面検証。任意コマンドのHTTP受付ではない。
const canonical = process.argv[2];
if (!canonical) throw Error('隔離検査の正式候補WTを指定してください');
const token = randomBytes(24).toString('hex');
const nonce = randomBytes(24).toString('hex');
const bundle = await build({
    entryPoints: ['src/dashboardClient.ts'],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'Dashboard',
    write: false,
});
const command =
    "printf '%s\\n' '固定版の日本語 $HOME'\nprintf '%s\\n' 'stderr 原文' >&2\nexit 0\n";
const task = {
    id: 'T1',
    title: '専用ターミナルの隔離検証',
    status: '実装中',
    tickets: [],
    branches: [],
    prs: [],
    sessions: [],
    related: [],
    notes: [],
    createdAt: 1,
    updatedAt: 1,
};
const snapshot = projectBoard({
    source: 'legacy',
    updatedAt: Date.now(),
    registry: {
        version: 1,
        tasks: [task],
        actions: [
            {
                id: 'U1',
                taskId: 'T1',
                kind: 'execution',
                executionWhere: 'devcontainer',
                text: '人工台帳の非機密printfだけを実行します。実DevContainer・実台帳ではありません。',
                command,
                done: false,
                needsOk: true,
                createdAt: 1,
            },
        ],
    },
    archive: { tasks: [] },
    state: {},
    events: [],
});
let running = false,
    done = false,
    exitCode: number | null = null;
const output: { terminal: string; text: string }[] = [];
const bridge = `
const board=Dashboard.mountBoard(document.getElementById('board'),async(message)=>{
 if(message.type!=='execute')return;
 if(!confirm('隔離検査で次のコマンド全文を実行しますか？\\n'+${JSON.stringify(command)}))return;
 const response=await fetch('/execute',{method:'POST',headers:{'x-fixture-token':${JSON.stringify(token)}}});
 if(!response.ok)throw Error('隔離検査を開始できません');
 board.update({type:'execution-status',id:message.id,blocked:true,message:'隔離検査を実行中です'});
 let cursor=0;
 const timer=setInterval(async()=>{const state=await(await fetch('/state')).json();
 for(const row of state.output.slice(cursor)){let pre=document.getElementById('terminal-'+row.terminal);if(!pre){const title=document.createElement('h3');title.textContent='専用ターミナル '+row.terminal;pre=document.createElement('pre');pre.id='terminal-'+row.terminal;document.getElementById('terminals').append(title,pre);}pre.append(document.createTextNode(row.text));}cursor=state.output.length;
 if(state.done){clearInterval(timer);document.getElementById('result').textContent='隔離検査の終了コード: '+state.exitCode;}
 },100);
},{getState:()=>undefined,setState:()=>{}});
board.update({type:'snapshot',snapshot:${JSON.stringify(snapshot).replaceAll('<', '\\u003c')}});
board.update({type:'execution-availability',available:true,reason:''});
document.querySelector('.card').open=true;
`;
const server = createServer((request, response) => {
    if (request.url === '/dashboard.js') {
        response.setHeader('content-type', 'application/javascript');
        response.end(bundle.outputFiles[0].text);
        return;
    }
    if (request.url === '/state') {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ output, done, exitCode }));
        return;
    }
    if (
        request.url === '/execute' &&
        request.method === 'POST' &&
        request.headers['x-fixture-token'] === token
    ) {
        if (running || done) {
            response.writeHead(409).end();
            return;
        }
        running = true;
        const child = spawn(
            process.execPath,
            [
                '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
                'test/terminal-integration.ts',
                resolve(canonical),
                '--preview-events',
            ],
            { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] },
        );
        let pending = '';
        child.stdout.on('data', (bytes: Buffer) => {
            pending += bytes.toString('utf8');
            while (pending.includes('\n')) {
                const index = pending.indexOf('\n');
                const line = pending.slice(0, index);
                pending = pending.slice(index + 1);
                if (line.startsWith('{')) {
                    const event = JSON.parse(line);
                    if (
                        typeof event.terminal === 'string' &&
                        typeof event.text === 'string'
                    )
                        output.push(event);
                }
            }
        });
        child.stderr.on('data', (bytes: Buffer) =>
            output.push({ terminal: '検査', text: bytes.toString('utf8') }),
        );
        child.on('error', () => {
            running = false;
            done = true;
            exitCode = null;
        });
        child.on('close', (code) => {
            running = false;
            done = true;
            exitCode = code;
        });
        response.writeHead(202).end();
        return;
    }
    if (request.url !== '/') {
        response.writeHead(404).end();
        return;
    }
    const html = boardHtml("'self'", nonce, '/dashboard.js', 'fixture').replace(
        "connect-src 'none';",
        "connect-src 'self';",
    );
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(
        html
            .replace(
                /<script[^>]*src="\/dashboard.js"[^>]*><\/script>/,
                `<script nonce="${nonce}" src="/dashboard.js"></script><script nonce="${nonce}">${bridge}</script>`,
            )
            .replace(
                '</body>',
                '<section id="terminals"><h2>隔離検査の専用ターミナル</h2><p id="result" role="status"></p></section></body>',
            ),
    );
});
server.listen(8876, '127.0.0.1', () =>
    console.log('専用ターミナルの隔離画面: http://127.0.0.1:8876'),
);
