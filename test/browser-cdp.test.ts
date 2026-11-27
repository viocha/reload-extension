import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BrowserCDP, readBrowserEndpoint } from '../src/lib/browser-cdp';

async function writeEndpoint(root: string, browser: 'chrome' | 'msedge', content: string) {
  const dir = path.join(root, browser === 'msedge' ? 'Microsoft/Edge' : 'Google/Chrome', 'User Data');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'DevToolsActivePort'), content);
}

test('根据浏览器选择本地调试端点，拒绝缺失或无效的端点文件', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reload-cdp-endpoint-'));
  try {
    await writeEndpoint(root, 'msedge', '1234\r\n/devtools/browser/edge-id\r\n');
    expect(await readBrowserEndpoint('msedge', root)).toBe('ws://127.0.0.1:1234/devtools/browser/edge-id');
    await expect(readBrowserEndpoint('chrome', root)).rejects.toThrow('无法读取浏览器调试端点');
    await writeEndpoint(root, 'chrome', '5678\n/devtools/browser/chrome-id\n');
    expect(await readBrowserEndpoint('chrome', root)).toBe('ws://127.0.0.1:5678/devtools/browser/chrome-id');
    for (const invalid of ['65536\n/devtools/browser/id', '1234\nhttps://example.com', '0\n/devtools/browser/id']) {
      await writeEndpoint(root, 'chrome', invalid);
      await expect(readBrowserEndpoint('chrome', root)).rejects.toThrow('调试端点格式无效');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('原生 CDP 按请求 ID 匹配乱序响应、传递事件及协议错误，断开后拒绝待处理请求', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reload-cdp-transport-'));
  const ids: number[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      if (server.upgrade(request)) return;
      return new Response('Not found', { status: 404 });
    },
    websocket: {
      message(ws, data) {
        const { id, method } = JSON.parse(String(data));
        const reply = (id: number, result: object) => ws.send(JSON.stringify({ id, result }));
        if (method === 'Extensions.getExtensions') {
          ids.push(id);
          if (ids.length === 2) {
            reply(ids[1]!, { extensions: [{ id: 'second' }] });
            reply(ids[0]!, { extensions: [{ id: 'first' }] });
            ws.send(JSON.stringify({ method: 'Target.receivedMessageFromTarget', params: { sessionId: 'child', message: '{}' } }));
          }
        } else if (method === 'Target.getTargets') {
          ws.send(JSON.stringify({ id, error: { code: -32000, message: 'target error' } }));
        } else if (method === 'Target.closeTarget') {
          ws.close();
        }
      },
    },
  });
  let cdp: BrowserCDP | undefined;
  try {
    await writeEndpoint(root, 'msedge', `${server.port}\n/devtools/browser/test\n`);
    cdp = await BrowserCDP.connect('msedge', root);
    const event = Promise.withResolvers<object>();
    const listener = (value: object) => event.resolve(value);
    cdp.on('Target.receivedMessageFromTarget', listener);
    const [first, second] = await Promise.all([cdp.send('Extensions.getExtensions'), cdp.send('Extensions.getExtensions')]);
    expect(first.extensions[0]!.id).toBe('first');
    expect(second.extensions[0]!.id).toBe('second');
    expect(await event.promise).toEqual({ sessionId: 'child', message: '{}' });
    cdp.off('Target.receivedMessageFromTarget', listener);
    await expect(cdp.send('Target.getTargets')).rejects.toThrow('target error');
    await expect(cdp.send('Target.closeTarget', { targetId: 'child' })).rejects.toThrow('连接已断开');
    await expect(cdp.send('Extensions.getExtensions')).rejects.toThrow('连接已断开');
  } finally {
    await cdp?.close();
    server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});
