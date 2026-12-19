import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

test.skipIf(process.platform !== 'win32')('浏览器会话 复用原生 CDP，清理隐藏管理页，结束时仅断开连接', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reload-session-'));
  const calls: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      if (new URL(request.url).pathname === '/devtools/browser/test' && server.upgrade(request)) return;
      return new Response('Not found', { status: 404 });
    },
    websocket: {
      open() { calls.push('connect'); },
      message(ws, data) {
        const { id, method, params } = JSON.parse(String(data));
        calls.push(method);
        let result: object = {};
        if (method === 'Extensions.getExtensions') result = { extensions: [{ id: 'id', path: 'D:/扩展' }] };
        if (method === 'Target.getTargets') result = { targetInfos: [] };
        if (method === 'Target.createTarget') result = { targetId: 'manager' };
        if (method === 'Target.attachToTarget') result = { sessionId: 'session' };
        if (method === 'Target.sendMessageToTarget') {
          const command = JSON.parse(params.message);
          let value: object = {};
          const emit = (message: object) => ws.send(JSON.stringify({
            method: 'Target.receivedMessageFromTarget',
            params: { sessionId: 'session', message: JSON.stringify(message) },
          }));
          if (command.method === 'Page.navigate') {
            value = { loaderId: 'loader' };
            emit({ method: 'Page.lifecycleEvent', params: { name: 'load', loaderId: 'loader' } });
          }
          if (command.method === 'Runtime.evaluate') value = { result: { value:
            command.params.expression.includes('async function reloadManagedExtension(') ? true : { views: [] }
          } };
          emit({ id: command.id, result: value });
        }
        ws.send(JSON.stringify({ id, result }));
      },
      close() { calls.push('disconnect'); },
    },
  });
  try {
    await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
    const profile = path.join(root, 'Microsoft/Edge/User Data');
    await mkdir(profile, { recursive: true });
    await writeFile(path.join(profile, 'DevToolsActivePort'), `${server.port}\n/devtools/browser/test\n`);
    await mkdir(path.join(root, 'node_modules'));
    await symlink(path.resolve('node_modules/ws'), path.join(root, 'node_modules/ws'), 'junction');
    const built = await Bun.build({ entrypoints: [path.resolve('src/lib/browser.ts')], target: 'node', outdir: path.join(root, 'dist'), external: ['ws'] });
    expect(built.success).toBe(true);
    // 用 Node.js 执行打包后的会话，验证真实 WebSocket 通信和连接释放。
    const child = spawn('node.exe', ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { withBrowserSession } from './dist/browser.js';
      await assert.rejects(withBrowserSession('edge', async run => {
        assert.equal((await run(['list_extensions'])).extensions.length, 1);
        assert.equal((await run(['reload_extension', 'id'])).reloaded, true);
        await run(['reload_extension', 'missing']);
      }), /not found/);
    `], { cwd: root, env: { ...process.env, LOCALAPPDATA: root }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let errors = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => code === 0 ? resolve() : reject(new Error(errors || `测试进程退出码 ${code}`)));
    });
    expect(calls).toEqual([
      'connect', 'Extensions.getExtensions',
      'Extensions.getExtensions', 'Target.createTarget', 'Target.attachToTarget',
      'Target.sendMessageToTarget', 'Target.sendMessageToTarget', 'Target.sendMessageToTarget', 'Target.sendMessageToTarget',
      'Target.getTargets', 'Target.sendMessageToTarget',
      'Target.closeTarget',
      'Extensions.getExtensions', 'disconnect',
    ]);
  } finally {
    server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 15000);
