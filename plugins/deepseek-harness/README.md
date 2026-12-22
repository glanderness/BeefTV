# BeefTV for DeepSeek Harness

面向 AI 视频创作的 DeepSeek Harness（DSH）插件：左侧打开 BeefTV 3.0 创作工作台（画布、分组模板、3D 导演片场、项目、素材、技能、插件与自定义渠道设置），右侧直接用 DSH 对话协助创作。**无需单独下载 BeefTV 客户端，安装本插件后即可使用。**

## 安装

本插件面向 **DSH 桌面版（`desktop` 配置）**，支持 macOS（Apple Silicon / Intel）、Windows x64 与 Linux x64。

### 方式一：在 DSH 内安装（推荐，跨平台通用）

1. 打开 DeepSeek Harness 桌面版，进入左侧「插件」页面。
2. 点击「+ 添加插件」，输入包名 `dsh-beeftv`（或若已接入社区插件市场，直接搜索 `BeefTV` / `dsh-beeftv`）确认安装。
3. 按提示重启 DeepSeek Harness，左侧栏会出现 **BeefTV** 图标。

### 方式二：命令行安装

> **执行前必看**：首次安装前，请先打开一次 DeepSeek Harness 桌面版完成初始化，然后**完全退出** DeepSeek Harness，再执行下面的命令；安装完成后重新打开即可。

- **macOS**：
  ```sh
  "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add dsh-beeftv
  ```
- **Windows（PowerShell）**：
  ```powershell
  & "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.exe" plugin --profile desktop add dsh-beeftv
  ```
- **Linux**（若 `dsh` 已在 `PATH` 中，直接运行）：
  ```sh
  dsh plugin --profile desktop add dsh-beeftv
  ```
  Linux 独立运行模式需要系统已安装 `libgtk-3`、`libwebkit2gtk-4.1` 和解压工具 `unzip`（无 `unzip` 时会自动尝试 `bsdtar`）。

> 国内网络可追加 `--registry=https://registry.npmmirror.com` 加速安装。

## 3 步快速开始

1. **打开工作台**：在 DSH 左侧栏点击 **BeefTV** 图标。
2. **选择工作区**：
   - **连接本机 BeefTV**：如果你已安装 BeefTV 桌面端，直接复用本机画布、素材、配置与账号（基础连接需 macOS / Linux `2.2.0+`、Windows `2.4.3+`；**完整体验分组模板、3D 导演片场、多模态审片等 3.0 能力请升级到 BeefTV `3.0.0+`**）。
   - **使用独立工作区**：没装过 BeefTV 时选这一项。首次点击会自动从国内镜像优先（海外官方源兜底）下载并校验官方运行包（解压后约 400–700 MB），数据保存在插件私有目录（macOS / Linux 为 `~/.dsh/storages/beeftv/workspace`，Windows 为 `%USERPROFILE%\.dsh\storages\beeftv\workspace`），不会改动系统应用目录。
3. **配置算力并开始创作**：
   - **右侧对话**使用你在 DSH 里配置的文本模型；
   - **左侧出图、生视频、配音与审片**使用你在左侧 BeefTV 里登录的 BeefTV 账号，或在左侧「设置」里配置的自定义渠道 API Key；
   - 选好或新建画布后，直接在右侧对 BeefTV Agent 说一句话即可开始分镜、出图、生视频与剪辑成片。

## 协作与更新体验

- **花钱与敏感操作先确认**：提交出图/视频生成前会先给出方案和费用估算请你确认；AI 看片审片、提取视频信息、云端混元 3D 道具生成、修改敏感设置、清理本地缓存、云同步敏感写入（如上传到团队空间、强制覆盖本地、拉取云端偏好、恢复/移除/清空回收站或切换空间）以及安装插件/技能都会先弹窗请求确认（若你在 DSH 切换为「完全权限」，则会直接执行不再弹窗）。
- **选中节点直接问**：在左侧画布选中节点后点「问助手」，节点信息会自动填进右侧输入框，等你补充要求后再发送。
- **生成完自动接着做**：提交生成后插件会自动等待完成并在对话里接着推进下一步；可在右上角工作台菜单里关闭「生成完自动继续」或调整每轮步数上限（默认不限）。点停止后本轮不会再自动继续；离开 DSH 期间完成的生成会在下次打开时提示。
- **工作台内一键升级**：独立运行环境会在工作台菜单中检查更新，空闲时后台下载并校验新版本，确认新版本能正常启动后再切换生效并清理旧版；若新版本启动失败会自动回滚，画布和素材完整保留。后续如果你又安装了本机 BeefTV 桌面端，会提示一次是否切换共享本机数据，点「暂不」后不再重复打扰。

## 权限与隐私

- 你的 BeefTV 账号与模型密钥始终留在本机原有存储中，不会上传到第三方或暴露给无关网页。
- 左侧工作区只能通过本机临时地址访问，切换连接后旧连接会自动失效；插件只会关闭由自己启动的独立运行进程，不会误关你单独打开的 BeefTV 桌面应用。

<details>
<summary>离线预装、源码调试与开发者技术细节</summary>

### 离线 / 预装支持

- **方式一（环境变量）**：设置 `BEEFTV_HARNESS_RUNTIME_DIR` 指向官方运行包解压后的根目录（如从 BeefTV 官方下载页或发布包获取）：
  - macOS：包含 `BeefTV.app/Contents/MacOS/BeefTV`（或 `Contents/MacOS/BeefTV`）与对应 `cli/beeftv`；
  - Windows：包含 `BeefTV.exe` 与 `cli\beeftv.exe`；
  - Linux：包含 `BeefTV-linux/BeefTV`（或 `BeefTV`）与对应 `cli/beeftv`。
- **方式二（插件托管目录预置）**：将运行包放入 `~/.dsh/storages/beeftv/runtimes/<目录名>/`（Windows 为 `%USERPROFILE%\.dsh\storages\beeftv\runtimes\<目录名>\`），并在 `runtimes/current.json` 中写入：
  ```json
  { "version": "v3.0.1", "dir": "v3.0.1-darwin-arm64", "platform": "darwin-arm64" }
  ```
  托管更新只会清理带插件归属标记的旧版目录，不会删除你手动预置的目录。
- 如本机 BeefTV 为自定义路径便携版，可通过环境变量 `BEEFTV_LOCAL_APP_DIR` 指定目录。

### 本地源码调试安装

执行前同样需先完全退出 DeepSeek Harness：

- 在 `BeefTV-DSH` 仓库根目录：
  ```sh
  "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add "file:$(pwd)"
  ```
- 在 `BeefTV` 主仓库根目录：
  ```sh
  "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add "file:$(pwd)/plugins/deepseek-harness"
  ```

标准发布包为纯 JS 跨平台轻量包，不含平台二进制。如确需制作单平台离线预装包（体积增加约 150 MB+），可在 `BeefTV-DSH` 根目录运行 `node package-runtime.mjs`（或在 `BeefTV` 主仓库运行 `node plugins/deepseek-harness/package-runtime.mjs`）准备 `runtime/` 目录，再按离线预装流程打包。每次改源码后重新执行安装命令并重启 DeepSeek Harness 即可生效。

### 通信与 MCP 协议边界

Host 通过本机私有 IPC（macOS/Linux 使用 `0600` 权限 Unix Domain Socket + 对端 UID 校验；Windows 使用当前用户 SID 独占的 Named Pipe）与 BeefTV 交互，并校验下载运行包的 Ed25519 签名、SHA256 与压缩包安全边界。

Agent 通过 BeefTV MCP（下划线直连核心工具含 `media_review`，以及 `beeftv_discover` / `beeftv_call` 统一网关，向下兼容旧点号调用）访问工作区。所有付费生成（含 `director.prop.generate_3d`、画质超分/智能擦除正式提交）、付费只读分析（`media.review`、`media.analyze_facts`、云端 `media.transcribe`）以及工作区敏感写入（`workspace.channel.upsert`、`workspace.web_search.configure`、`workspace.settings.update` 敏感项、`workspace.storage.cleanup`、`workspace.cloud_sync.*` 中的敏感写入项、`plugin.protocol.install`、`plugin.install`、`skill.market.install`、`skill.github.install`）和未识别/非规范参数调用均按 fail-closed 请求确认，批准后以 `caller` 模式提交。画布视图上下文仅传路由、画布标识与已选节点。

</details>

托管运行包与随包运行包均遵循 BeefTV LICENSE 与 NOTICE，第三方资源保留各自许可。
