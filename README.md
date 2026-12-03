# SyncClipboard WebUI

独立部署的 SyncClipboard 剪贴板历史管理界面。连接现有 SyncClipboard 服务端后，可在浏览器中查找、预览和管理已同步的内容。支持 Docker、Dockge 和手机 PWA，按 [MIT 许可证](LICENSE) 免费开源。

![桌面端瀑布流展示图片、文档和文件组，以及悬停时的快捷操作](docs/images/desktop.png)

<details>
<summary>查看手机深色界面</summary>

<img src="docs/images/mobile.png" alt="手机端瀑布流预览、点按后显示的操作按钮和底部导航" width="360">

</details>

## 功能

- 浏览文本、图片、文件和文件组，按日期分组，支持关键词搜索、类型筛选和滚动加载。
- 手机端底部可直接打开搜索。桌面端用顶部导航，也可按 `Ctrl/⌘ + K`。记录区使用窗口的可用宽度，卡片列数随窗口变化。
- 打开记录预览后可左右滑动，在桌面也可使用方向键或在预览处滚轮切换。切换顺序与当前筛选和置顶排序一致，长文或 PDF 页面可照常滚动阅读。
- 在「设置 → 首页记录」选择紧凑、适中、详细或瀑布流。瀑布流混排各类型记录，卡片按内容调整高度，列数随可用宽度变化，下滑继续加载。详细布局提供大封面，电脑鼠标悬停时会显示预览提示。选择保存在当前浏览器。
- 紧凑布局也显示视频缩略图。点击视频记录后直接在详情里播放，可随时用播放器暂停。
- 「设置 → 外观 → 页面最大宽度」默认 1440 px，支持自定义。点击旁边的「全屏」可切换为占满窗口的宽度，窄窗口会自动适应。
- 「筛选」可按文本、图片、文件或文件组查看，选择后立即生效，点筛选按钮角上的「×」可恢复全部。手机端底栏提供历史、收藏、筛选、发送和独立搜索，文件管理和设置在右上角。
- 瀑布流封面标出 PNG、MD、ZIP 等格式。电脑悬停或手机点按卡片可显示操作，进入详情后可查看文件名。手机点按第二次即可打开预览。
- 封面随滚动按需加载，可显示图片、PDF 首页、可解码的视频帧、文档片段或文件组清单。慢速网络会延后请求并降低并发。
- 文件组详情列出压缩包内的文件与目录。点击每行的「预览」可打开该文件。支持字节范围的上游按需传输目录和所选文件，旧服务器最多完整读取 24 MB 的压缩包，超出范围时显示历史记录提供的名称。
- 已生成的缩略图保存在当前浏览器，刷新页面或切换卡片布局时可以复用。缓存最多保留 512 项，有效期为 30 天，主动退出时会清除本次登录的缩略图。
- 预览图片和长文本。HTTPS 下可以从记录直接复制图片，并粘贴到支持图片粘贴的应用。支持复制文本、下载原始附件和文件组压缩包。
- 在浏览器预览 DOCX 正文和表格、TXT 等纯文本、PDF、常见图片及 MP4、WebM、MP3 等音视频。DOCX 预览上限为 12 MB，纯文本预览显示前 512 KB。音视频由浏览器流式读取，是否播放取决于浏览器支持的编码，首次拖动进度也取决于上游的字节范围支持。HTTPS 下，完整收到且不超过 32 MB 的媒体响应会尝试保存在浏览器，最近两条可在 24 小时内复用。
- 收藏、置顶和删除历史项，在受支持的服务端上编辑标题和标签。
- 列表里的「更多操作」可以复制图片、文件和文件组的免登录下载链接。任何能访问该 WebUI 地址并持有链接的人可在 7 天内下载对应附件。浏览器支持时也可以调用系统分享发送原始附件。
- 发送文本、图片或文件，也可以把历史项重新同步为当前剪贴板。
- 发送面板的「文本」「图片」「文件」页都支持从剪贴板粘贴。HTTPS 下可以点按钮读取。浏览器需要手动粘贴时，在提示区域使用系统的「粘贴」菜单。文件粘贴取决于浏览器能否提供文件本身，也可直接使用「选择文件」。

## Docker 部署

需要一个已运行的 [SyncClipboard 官方服务端](https://github.com/Jeric-X/SyncClipboard)。推荐服务端 3.3.4 或更新版本，以使用标题和标签功能。

```bash
git clone https://github.com/lincolnpark2000/syncclipboard-webui.git
cd syncclipboard-webui
docker compose up -d --build
```

打开 `http://<Docker 宿主机>:5034`，在登录页填写 SyncClipboard 的**服务端地址、账号和密码**。服务端地址使用 WebUI 容器能访问的域名、局域网 IP 或共享 Docker 网络中的服务名。可选设置 `SYNC_DEFAULT_SERVER` 来预填地址。成功连接后，浏览器会记住上次使用的服务端地址。

### 在 Dockge 中部署

把项目检出或解压到 Dockge 的栈根目录下，例如 `/opt/stacks/syncclipboard-webui`。在 Dockge 扫描栈目录并启动这个栈，Compose 会从此目录的 Dockerfile 构建镜像。按需复制 `.env.example` 为 `.env` 调整端口和网络。

默认部署适合私有网络。对公网开放 WebUI 时，请使用 HTTPS，并通过 `SYNC_SERVER_URLS` 限定允许连接的上游地址。上游也建议使用 HTTPS 或 Docker 内网。此前如果已设置 `SYNC_SERVER_URLS`，清空它即可在登录时自由填写地址。

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `SYNC_SERVER_URLS` | 空 | 可选的服务器地址限制，以逗号分隔 |
| `SYNC_DEFAULT_SERVER` | 空 | 可选的登录页预填地址。填写 WebUI 根地址时也会使用这个服务端 |
| `WEBUI_PORT` | `5034` | WebUI 对外端口 |
| `WEBUI_BIND` | `0.0.0.0` | Docker 宿主机绑定地址 |
| `WEBUI_SHARE_ORIGIN` | 当前 WebUI 地址 | 可选的访客下载地址，例如 `https://clipboard.example.com` |
| `WEBUI_NETWORK` | Compose 项目默认网络 | WebUI 连接的 Docker 网络 |
| `WEBUI_NETWORK_EXTERNAL` | `false` | 使用已有网络时设为 `true` |
| `MAX_UPLOAD_MB` | `128` | WebUI 单文件上传上限，单位为 1024 × 1024 字节。设为 `0` 取消 WebUI 的大小限制 |

### 不限单文件大小

在 Dockge 的 `syncclipboard-webui` 栈中编辑 `.env`，加入或修改这一行，再保存并重新部署。

```dotenv
MAX_UPLOAD_MB=0
```

部署后，「设置 → 数据与存储」会显示「不限大小」。也可以填入正整数保留自己的单文件上限，例如 `MAX_UPLOAD_MB=4096`。WebUI 会流式转发文件，实际上传仍取决于浏览器、反向代理和 SyncClipboard 服务端的大小限制、超时及可用存储。

## 手机 PWA

给 WebUI 配置 HTTPS 反向代理，使用域名根路径并透传 `X-Forwarded-Proto: https`。

- iPhone 在 Safari 的分享菜单选择「添加到主屏幕」。
- Android 在 Chrome 菜单选择「安装应用」或「添加到主屏幕」。
- 桌面本机可用 `http://localhost:5034` 验证安装。局域网 IP 的普通 HTTP 页面可用来浏览，但手机安装需要 HTTPS。

## 文件管理

在「文件管理」里可以按类别、扩展名和大小筛选图片、文件及文件组。可以逐个删除、勾选多个文件，或选中全部筛选结果。清除全部文件会处理当前列表中的全部可删除文件，包括筛选结果外的文件。确认后由 SyncClipboard 服务端同步删除并回收附件。当前剪贴板附件和纯文本历史会保留。

## 去重

在「设置 → 去重」打开「自动清理」后，WebUI 在后台匹配十秒内上传的同画面静态 PNG，并删除符合条件的新副本和附件。设置按服务器和账号保存，关闭浏览器后继续运行。

「手动去重」扫描文本、图片、文件和文件组。快速扫描按大小筛选候选附件，再核对服务器提供的内容 SHA-256。深度扫描也会比较 PNG 像素，并读取缺少校验值的候选附件。文件和文件组按完整附件内容匹配，文件组按整包匹配。逐组选择保留的记录，再点「清理所选」，或用「一键清理」按推荐结果处理全部重复组。两种清理方式都需要确认。

PNG 像素比较核对尺寸、RGB 与主体透明度，兼容截图四角的透明圆角差异，支持最大 20 MiB、2,000 万像素的静态 8 位非隔行 PNG。当前剪贴板、收藏、置顶、已有分享链接，以及带标题或标签的记录会保留。图片及副本先上传再清理，微信输入法的跨设备粘贴照常使用。

## 数据与兼容性

- WebUI 使用 SyncClipboard 官方历史 API，能查看的范围以服务端实际保存的记录为准。桌面端本地历史需先由客户端同步。
- 如果上游根路径只返回 `Server is running.`，该提示本身无法判断历史是否可用。登录时会探测 `POST /api/history/query`。官方历史同步从 3.1.1 系列开始提供。标题和标签取决于服务端能力。
- WebUI 把登录会话加密保存在独立 Docker 数据卷中，容器重启和重新构建后可以继续登录状态。默认选中「保持登录」，持续使用时会续期，闲置 30 天后过期。退出连接会注销当前会话。PWA 缓存用于断网提示页及样式。
- 上游接口适配集中在 [server/syncclipboard.mjs](server/syncclipboard.mjs)。部署升级时保留现有 SyncClipboard 的 `/app/data` 持久化映射，以及 WebUI 栈目录中的 `.env`。

## 升级与开发

如果部署目录是 Git 检出，在栈目录拉取更新并重新构建。通过发行版源码包部署时，解压新版本的源码覆盖原栈目录，保留 `.env`，再重新构建。

升级时保留 `webui-sessions` 数据卷，登录会话与未过期的分享链接均保存在该卷。旧版本只存在容器内存中的会话需要在升级后重新登录一次。直接用 Node 运行时，数据默认保存在项目的 `.session-data`，也可用 `SESSION_DIR` 指定持久目录。

```bash
git pull --ff-only origin main
docker compose up -d --build
```

本地开发需要 Node.js 22.13 或更新版本。运行 `npm ci`，在一个终端执行 `npm run dev:api`，在另一个终端执行 `npm run dev`。用 `npm test` 运行测试。生产构建可运行 `npm run build` 后执行 `npm start`，默认访问 `http://localhost:8080`。

日常更新提交到 `main`。准备发行版时，更新 `package.json` 和 lockfile 中的版本，完成构建验证后提交并推送对应的版本标签。提交前使用 `git status` 和 `git diff --cached` 检查改动，部署参数使用 Git 忽略的 `.env`。

## 参考

- [SyncClipboard](https://github.com/Jeric-X/SyncClipboard) 提供历史和同步协议。
- [SyncClipboardCfServer](https://github.com/leeefun/SyncClipboardCfServer) 提供历史管理流程参考。
- [MoviePilot](https://github.com/jxxghp/MoviePilot) 提供深色主题和组件布局参考。
