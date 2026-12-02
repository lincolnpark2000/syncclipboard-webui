# SyncClipboard WebUI

独立部署的 SyncClipboard 剪贴板历史管理界面。连接现有 SyncClipboard 服务端后，可在浏览器中查找、预览和管理已同步的内容。支持 Docker、Dockge 和手机 PWA，按 [MIT 许可证](LICENSE) 免费开源。

![桌面端剪贴板历史，显示搜索、类型筛选和多种记录卡片](docs/images/desktop.png)

<details>
<summary>查看手机界面</summary>

<img src="docs/images/mobile.png" alt="手机端历史列表、筛选和底部导航" width="360">

</details>

## 功能

- 浏览文本、图片、文件和文件组，按日期分组，支持关键词搜索、类型筛选和分页。
- 预览图片和长文本，复制文本和受浏览器支持的图片，下载原始附件和文件组压缩包。
- 收藏、置顶、删除历史项，在受支持的服务端上编辑标题和标签并按标签筛选。
- 发送文本、图片或文件，也可以把历史项重新同步为当前剪贴板。

## Docker 部署

需要一个已运行的 [SyncClipboard 官方服务端](https://github.com/Jeric-X/SyncClipboard)。推荐服务端 3.3.4 或更新版本，以使用标题和标签功能。

```bash
git clone https://github.com/lincolnpark2000/syncclipboard-webui.git
cd syncclipboard-webui
cp .env.example .env
```

在 `.env` 设置 `SYNC_SERVER_URLS`。地址应能从 **WebUI 容器内部** 访问，可以填写局域网地址或 HTTPS 地址。若两个栈共享 Docker 网络，可填写原服务的容器服务名，并添加网络设置。

```dotenv
SYNC_SERVER_URLS=http://syncclipboard-server:5033
WEBUI_NETWORK=syncclipboard_default
WEBUI_NETWORK_EXTERNAL=true
```

将示例中的服务名和网络名改为自己的实际值。使用局域网或公网地址时，可以保留 `.env.example` 中的默认网络设置。

```bash
docker compose up -d --build
```

打开 `http://<Docker 宿主机>:5034`，使用原 SyncClipboard 的账号和密码登录。若通过公网反向代理访问，请使用 HTTPS，并通过 Docker 内网或 HTTPS 连接上游服务。

### 在 Dockge 中部署

把项目检出或解压到 Dockge 的栈根目录下，例如 `/opt/stacks/syncclipboard-webui`。在该目录中创建 `.env` 后，在 Dockge 扫描栈目录并启动这个栈。Compose 会从此目录的 Dockerfile 构建镜像。

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `SYNC_SERVER_URLS` | `http://syncclipboard-server:5033` | 服务器地址清单，以逗号分隔 |
| `WEBUI_PORT` | `5034` | WebUI 对外端口 |
| `WEBUI_BIND` | `0.0.0.0` | Docker 宿主机绑定地址 |
| `WEBUI_NETWORK` | Compose 项目默认网络 | WebUI 连接的 Docker 网络 |
| `WEBUI_NETWORK_EXTERNAL` | `false` | 使用已有网络时设为 `true` |
| `MAX_UPLOAD_MB` | `128` | WebUI 上传上限。实际限制还取决于反代和 SyncClipboard |

## 手机 PWA

给 WebUI 配置 HTTPS 反向代理，使用域名根路径并透传 `X-Forwarded-Proto: https`。

- iPhone 在 Safari 的分享菜单选择「添加到主屏幕」。
- Android 在 Chrome 菜单选择「安装应用」或「添加到主屏幕」。
- 桌面本机可用 `http://localhost:5034` 验证安装。局域网 IP 的普通 HTTP 页面可用来浏览，但手机安装需要 HTTPS。

## 数据与兼容性

- WebUI 使用 SyncClipboard 官方历史 API，能查看的范围以服务端实际保存的记录为准。桌面端本地历史需先由客户端同步。
- 如果上游根路径只返回 `Server is running.`，该提示本身无法判断历史是否可用。登录时会探测 `POST /api/history/query`。官方历史同步从 3.1.1 系列开始提供。标题、标签和已删除记录的保留取决于服务端能力。
- WebUI 在容器内存保存登录会话。选中「保持连接 7 天」后可跨浏览器重启，WebUI 容器重启后需重新登录。PWA 只缓存断网提示页及样式。
- 上游接口适配集中在 [server/syncclipboard.mjs](server/syncclipboard.mjs)。部署升级时保留现有 SyncClipboard 的 `/app/data` 持久化映射，以及 WebUI 栈目录中的 `.env`。

## 升级与开发

如果部署目录是 Git 检出，在栈目录拉取更新并重新构建。通过发行版源码包部署时，解压新版本的源码覆盖原栈目录，保留 `.env`，再重新构建。

```bash
git pull --ff-only origin main
docker compose up -d --build
```

本地开发需要 Node.js 22.12 或更新版本。运行 `npm ci`，在一个终端执行 `npm run dev:api`，在另一个终端执行 `npm run dev`。生产构建可运行 `npm run build` 后执行 `npm start`，默认访问 `http://localhost:8080`。

日常更新提交到 `main`。准备发行版时，更新 `package.json` 和 lockfile 中的版本，完成构建验证后提交并推送对应的版本标签。提交前使用 `git status` 和 `git diff --cached` 检查改动，部署参数使用 Git 忽略的 `.env`。

## 参考

- [SyncClipboard](https://github.com/Jeric-X/SyncClipboard) 提供历史和同步协议。
- [SyncClipboardCfServer](https://github.com/leeefun/SyncClipboardCfServer) 提供历史管理流程参考。
- [MoviePilot](https://github.com/jxxghp/MoviePilot) 提供深色主题和组件布局参考。
