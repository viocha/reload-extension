import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import WebSocket from 'ws';
import type { ProtocolMapping } from 'devtools-protocol/types/protocol-mapping.js';

type Commands = ProtocolMapping.Commands;
type Events = ProtocolMapping.Events;
export interface CDPSession {
  send<M extends keyof Commands>(method: M, ...params: Commands[M]['paramsType']): Promise<Commands[M]['returnType']>;
  on<E extends keyof Events>(event: E, listener: (...args: Events[E]) => void): void;
  off<E extends keyof Events>(event: E, listener: (...args: Events[E]) => void): void;
}

export async function readBrowserEndpoint(browser: string, localAppData = process.env.LOCALAPPDATA): Promise<string> {
  if (browser !== 'chrome' && browser !== 'msedge') throw new Error('不支持的浏览器：' + browser);
  if (!localAppData) throw new Error('缺少 LOCALAPPDATA 环境变量');
  const file = path.join(localAppData, browser === 'msedge' ? 'Microsoft/Edge' : 'Google/Chrome', 'User Data', 'DevToolsActivePort');
  const content = await readFile(file, 'utf8').catch(error => {
    throw new Error('无法读取浏览器调试端点，请确认浏览器正在运行且已启用远程调试：' + file, { cause: error });
  });
  const [portText, endpoint] = content.trim().split(/\r?\n/);
  const port = Number(portText);
  if (!/^\d+$/.test(portText ?? '') || !Number.isInteger(port) || port < 1 || port > 65535 ||
    !/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(endpoint ?? '')) {
    throw new Error('浏览器调试端点格式无效：' + file);
  }
  return `ws://127.0.0.1:${port}${endpoint}`;
}

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };

/** 仅连接浏览器级 WebSocket，不自动附加或发现页面及 Service Worker。 */
export class BrowserCDP implements CDPSession {
  private readonly events = new EventEmitter();
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private failure?: Error;

  private constructor(private readonly socket: WebSocket) {
    socket.on('message', data => {
      let message: any;
      try { message = JSON.parse(data.toString()); }
      catch (error) {
        this.fail(new Error('无效的 CDP 消息', { cause: error }));
        socket.terminate();
        return;
      }
      if (typeof message.id === 'number') {
        const request = this.pending.get(message.id);
        if (!request) return;
        this.pending.delete(message.id);
        clearTimeout(request.timer);
        if (message.error) request.reject(new Error(message.error.message || JSON.stringify(message.error)));
        else request.resolve(message.result);
      } else if (typeof message.method === 'string') {
        this.events.emit(message.method, message.params);
      }
    });
    socket.on('error', error => this.fail(error));
    socket.on('close', () => this.fail(new Error('浏览器 CDP 连接已断开')));
  }

  static async connect(browser: string, localAppData = process.env.LOCALAPPDATA): Promise<BrowserCDP> {
    const socket = new WebSocket(await readBrowserEndpoint(browser, localAppData));
    const connection = new BrowserCDP(socket);
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          failed(new Error('浏览器连接超时，请确认已在浏览器中允许远程调试。'));
        }, 10000);
        const cleanup = () => {
          clearTimeout(timer);
          socket.off('open', opened);
          socket.off('error', failed);
          socket.off('close', closed);
        };
        const opened = () => { cleanup(); resolve(); };
        const failed = (error: Error) => { cleanup(); reject(error); };
        const closed = () => failed(new Error('浏览器 CDP 连接建立前已关闭'));
        socket.once('open', opened);
        socket.once('error', failed);
        socket.once('close', closed);
      });
      return connection;
    } catch (error) {
      socket.terminate();
      throw error;
    }
  }

  private fail(error: Error) {
    this.failure ??= error;
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(this.failure);
    }
    this.pending.clear();
  }

  send<M extends keyof Commands>(method: M, ...params: Commands[M]['paramsType']): Promise<Commands[M]['returnType']> {
    if (this.failure || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(this.failure ?? new Error('浏览器 CDP 连接不可用'));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 命令超时：${method}`));
      }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params: params[0] ?? {} }), error => {
        if (!error) return;
        const request = this.pending.get(id);
        if (!request) return;
        this.pending.delete(id);
        clearTimeout(request.timer);
        request.reject(error);
      });
    });
  }

  on<E extends keyof Events>(event: E, listener: (...args: Events[E]) => void) {
    this.events.on(event, listener);
  }

  off<E extends keyof Events>(event: E, listener: (...args: Events[E]) => void) {
    this.events.off(event, listener);
  }

  /** 关闭 WebSocket，不发送 Browser.close，不关闭用户的浏览器。 */
  async close(): Promise<void> {
    this.fail(new Error('浏览器 CDP 连接已关闭'));
    if (this.socket.readyState === WebSocket.CLOSED) return;
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => this.socket.terminate(), 500);
      this.socket.once('close', () => { clearTimeout(timer); resolve(); });
      if (this.socket.readyState === WebSocket.OPEN) this.socket.close();
      else this.socket.terminate();
    });
  }
}
