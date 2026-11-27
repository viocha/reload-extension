import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { syncPlaywright } from '../scripts/sync-playwright';

test.skipIf(process.platform !== 'win32')('浏览器 worker 复用原生 CDP，清理隐藏管理页，结束时仅断开连接', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reload-worker-'));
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
    const scripts = path.join(root, 'scripts/playwright');
    await mkdir(scripts, { recursive: true });
    await copyFile(new URL('../scripts/playwright/browser-session.ps1', import.meta.url), path.join(scripts, 'browser-session.ps1'));
    const upstream = process.env.SKILLS_REPO_DIR?.trim();
    if (!upstream) throw new Error('必须配置 SKILLS_REPO_DIR 以验证上游共享逻辑');
    await syncPlaywright(path.resolve(upstream), root);
    const shared = await readFile(path.join(scripts, 'chromium-connect.ps1'), 'utf8');
    await writeFile(path.join(scripts, 'chromium-connect.ps1'), shared + `
function Initialize-ChromiumRemoteDebuggingAuthorization { param($Browser) }
function Invoke-ChromiumRemoteDebuggingAllow { return $false }
function Stop-ChromiumBrowserWindowFlashing {}
function Restore-ChromiumMinimizedWindows {}
function Stop-ChromiumProcessTree { param($Process); $Process.Kill($true) }
`);
    const profile = path.join(root, 'Microsoft/Edge/User Data');
    await mkdir(profile, { recursive: true });
    await writeFile(path.join(profile, 'DevToolsActivePort'), `${server.port}\n/devtools/browser/test\n`);
    await mkdir(path.join(root, 'node_modules'));
    await symlink(path.resolve('node_modules/ws'), path.join(root, 'node_modules/ws'), 'junction');
    const built = await Bun.build({ entrypoints: [path.resolve('src/browser-worker.ts')], target: 'node', outdir: path.join(root, 'dist'), external: ['ws'] });
    expect(built.success).toBe(true);
    // 发布产物由 Node 执行，验证真实 WebSocket 帧、PowerShell 双向通信及退出事件。
    const child = spawn('node.exe', ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { spawn } from 'node:child_process';
      import { createCommandSession } from ${JSON.stringify(new URL('../src/lib/browser-session.ts', import.meta.url).href)};
      const session = createCommandSession(spawn('pwsh.exe', ${JSON.stringify(['-NoLogo', '-NoProfile', '-File', path.join(scripts, 'browser-session.ps1'), '-Browser', 'msedge'])}, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, LOCALAPPDATA: ${JSON.stringify(root)} } }));
      try {
        assert.equal(JSON.parse((await session.run(['list_extensions'])).stdout).extensions.length, 1);
        assert.equal(JSON.parse((await session.run(['reload_extension', 'id'])).stdout).reloaded, true);
        await assert.rejects(session.run(['reload_extension', 'missing']), /not found/);
      } finally { await session.close(); }
    `], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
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
