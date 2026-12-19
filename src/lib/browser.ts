import { BrowserCDP } from './browser-cdp.js';
import { executeExtensionCommand } from './extension-command.js';

export type RunBrowser = (args: string[]) => ReturnType<typeof executeExtensionCommand>;

/** 查询和重载共用一条 CDP 连接，授权由浏览器外部处理。 */
export async function withBrowserSession<T>(
  browser: 'edge' | 'chrome',
  operation: (run: RunBrowser) => Promise<T>,
): Promise<T> {
  if (process.platform !== 'win32') throw new Error('reload-extension 当前仅支持 Windows');
  const cdp = await BrowserCDP.connect(browser === 'edge' ? 'msedge' : 'chrome');
  try {
    return await operation(args => executeExtensionCommand(cdp, args));
  } finally {
    await cdp.close();
  }
}
