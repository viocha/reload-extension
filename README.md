# reload-extension

在 Windows 上按名称或 ID 重新加载 Chrome 或 Edge 中已解压的扩展。

## 安装与准备

需要 Node.js 20.19+、22.12+ 或 23 及以上版本。

全局安装

```powershell
npm i -g reload-extension
```

也可以在项目目录中安装为开发依赖，通过 `npx` 运行。

```powershell
npm i -D reload-extension
npx reload-extension "Example Extension"
```

启动目标浏览器并启用远程调试。若浏览器弹出授权窗口，请在 10 秒内点击「允许」，也可由独立运行的外部工具处理。

## 使用

默认操作 Edge：

```powershell
reload-extension "Example Extension"
```

按名称重载成功后，名称与 ID 的映射保存到 `%LOCALAPPDATA%\reload-extension\cache`，有效期为 30 天。缓存按浏览器隔离，后续调用直接使用缓存 ID，跳过扩展列表查询。缓存 ID 不存在时自动重新按名称查找并更新映射；连接或权限错误直接报告。删除缓存目录可清除全部映射。

跳过缓存读取，重新按名称查找并在重载成功后更新缓存：

```powershell
reload-extension "Example Extension" --no-cache
```

清空 Chrome 和 Edge 的全部名称映射缓存并退出，不连接浏览器：

```powershell
reload-extension --clear-cache
```

`--clear-cache` 单独执行，不能与扩展名称、`--id`、`--list` 或 `--no-cache` 同时使用。

指定 Chrome：

```powershell
reload-extension "Example Extension" --browser chrome
```

列出扩展：

```powershell
reload-extension --list
reload-extension --list --browser chrome
```

已知 ID 时可以跳过名称查找：

```powershell
reload-extension --id aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
```

重载保留扩展的安装方式、配置和启用状态。已禁用的扩展也可以重载，重载后保持禁用。命令结束后浏览器保持运行。

### 恢复扩展界面

重载成功后，工具会自动恢复扩展页面和正在显示的侧边栏。

- 扩展标签页保留完整网址、顺序、固定、静音和选中状态。同一网址打开多次时，保留标签页数量。原窗口已关闭时，标签页会恢复到其他窗口。
- 由扩展接管的新标签页保留浏览器新标签页的地址栏行为。
- 侧边栏在原窗口或原标签页重新打开，保留配置的页面路径。

未保存的表单内容和滚动位置可能丢失，建议先保存编辑内容。重载失败时不会执行恢复。若重载成功但部分界面未能恢复，命令会列出失败项。

## API

```js
import { listExtensions, reloadExtension } from 'reload-extension';

const extensions = await listExtensions({ browser: 'edge' });
await reloadExtension({ name: 'Example Extension', browser: 'edge' });
```

`browser` 支持 `edge`、`msedge` 和 `chrome`，默认 `edge`。

API 传入 `cache: false` 可重新查询并更新缓存；`clearExtensionCache()` 清空全部名称映射缓存。

## 开发

安装依赖：

```powershell
bun install
```

直接运行 TypeScript CLI：

```powershell
bun run dev -- "Example Extension"
```

构建 npm 产物：

```powershell
bun run build
```

构建后的 CLI 和库入口位于：

```text
dist/cli.js
dist/index.js
dist/index.d.ts
```

## 发布

推送到 `main` 后，GitHub Actions 会测试、构建并查询 npm 上的最新版本。本地 `package.json` 版本与线上版本一致时跳过发布；版本不同或包尚不存在时执行 `npm publish`。

在仓库的 Actions Secrets 中设置 `NPM_TOKEN`，供工作流发布 npm 包。
