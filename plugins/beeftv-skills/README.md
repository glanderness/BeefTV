# BeefTV Skills 官方接入包

提供 BeefTV 官方画布与创作技能组、两个技能市场工作流技能，以及只读的市场 MCP 连接。公共查询不需要模型 Key、投稿凭据或运行中的 BeefTV。投稿通过独立的 CLI 浏览器授权进行；MCP 不提供上传、审批或公开发布工具。

`skills/beeftv-canvas`、`skills/beeftv-canvas-guide`、`skills/14811816970252`、`skills/beeftv-director-stage`、`skills/beeftv-director-styles`、`skills/beeftv-h3-prompt`、`skills/beeftv-happywan-prompt`、`skills/beeftv-seedance25-prompt`、`skills/beeftv-seed-audio-prompt`、`skills/beeftv-seedream-prompt`、`skills/beeftv-wan3-prompt`、`skills/beeftv-kling3-prompt`、`skills/beeftv-kling4-prompt`、`skills/beeftv-climax-first`、`skills/viral-video-clone`、`skills/product-multilingual-ugc`、`skills/talking-head-auto-edit`、`skills/beeftv-media-review`、`skills/beeftv-timeline-deliver`、`skills/beeftv-drama-precheck`、`skills/beeftv-feishu-review`、`skills/beeftv-dcc-handoff`、`skills/beeftv-computer-use` 与 `skills/beeftv-ecosystem` 共 24 份技能是桌面版「一键接入 Claude Code / Codex / Antigravity」同步安装的同一套官方技能，其余 2 份（`find-beeftv-skill`、`publish-beeftv-skill`）供外部技能市场检索与投稿使用（全目录共 26 份技能）。这里的文件是唯一可编辑来源，后端嵌入副本与内置种子由 `scripts/sync-agent-skill.mjs` 同步。

此目录是待审查的接入包源码，不代表公共目录已上架或生产服务已开放。生产地址在后端和官网完成部署、联调后才可对用户宣传。

- `plugin.json`、`mcp.json`：Agent Plugins 1.0 格式，Codex 使用。
- `.claude-plugin/plugin.json`、`mcp.claude.json`：Claude Code 适配，复用同一份 Skill。
- 仓库 `.agents/plugins/marketplace.json` 与 `.claude-plugin/marketplace.json`：各宿主的仓库来源入口。
- `skills/`：
  - `beeftv-canvas`：BeefTV 画布工作方法、7 个能力命名空间与按需发现规范。
  - `beeftv-canvas-guide`：BeefTV 画布快捷键、界面入口、提示词增强与常见排障带路说明。
  - `14811816970252`：一句话创意或剧本从头制作完整短片的多镜编排与交付工作流。
  - `beeftv-director-stage`：V2 3D 导演片场与白模出片指南（本地色块胶囊/高幅人形、云端单图 3D 重建、WAND Previs、混元 3D 道具、一步直出 vs 两步法与主流视频模型配法）。
  - `beeftv-director-styles`：5 套旗舰导演风格模板（电影实拍、暗黑奇幻、自然科技纪录、皮克斯 3D 反转、人物微纪录）与去 AI 味守则。
  - `beeftv-h3-prompt`：MiniMax H3 / H3 Max 英文结构化音视频提示词与五种模式配法。
  - `beeftv-happywan-prompt`：HappyWan（`happywan` / `happywan-prime`）2–45s 长镜、`replace_element` 换角与多模态参考配法。
  - `beeftv-seedance25-prompt`：Seedance 2.5（`seedance-2.5` / `seedance-2.5-flash`）480p 试样升清与原生音频开关契约。
  - `beeftv-seed-audio-prompt`：Seed Audio 1.5 全能音频、视频配音（禁写 `@视频`）、分轨与视频翻译契约。
  - `beeftv-seedream-prompt`：Seedream 5.0 / 5.5 自然语言出图、引号锁字、单轮单改、透明底与图层拆分契约。
  - `beeftv-wan3-prompt`：阿里云万相 Wan 3.0 音视频分镜契约（图/视/音分开编号、负向写正文、无台词无 BGM 显式声明）。
  - `beeftv-kling3-prompt`：可灵 Kling 3.0 单镜与自定义多镜（`multi_prompt`）互斥契约及主体音色绑定（Kling Video v3 官方算力已下架，仅 BYOK/旧画布保留）。
  - `beeftv-kling4-prompt`：可灵 Kling 4.5 Preview（`kling-4.5-preview`）3–45s 连续长镜、首尾关键帧图生、480p 样片转 1080p 正片与常驻原生声效契约。
  - `beeftv-climax-first`：高潮优先与双向接镜（抽首尾帧 + L2V/FL2V/I2V）。
  - `viral-video-clone`：参考爆款视频分流复刻路线（换角/换品、风格动作迁移与结构重拍）。
  - `product-multilingual-ugc`：基于商品实拍图制作真人手持首帧、480p 钩子试样与多语种带货矩阵。
  - `talking-head-auto-edit`：真人干口播自动静音去气口、词级转写字幕与无声 B-Roll 升级节奏。
  - `beeftv-media-review`：最低必要媒体审片与单镜原地修复。
  - `beeftv-timeline-deliver`：按真实时长排轨、旁白精剪、多行字幕与一键交付。
  - `beeftv-drama-precheck`：微短剧上线前红线/同质化/穿帮预检、免费本地合规标识补加与分级整改报告导出。
  - `beeftv-feishu-review`：飞书文档与多维表格审片意见联动改稿，经外部工具确认卡批准后再回写评论。
  - `beeftv-dcc-handoff`：Blender 3D 预演与 DaVinci Resolve 剪辑调色交接及产物回收核验。
  - `beeftv-computer-use`：通过本机可选安装的开源 Cua Driver 后台观察并操作无接口桌面软件（如剪映、AE、PS、Keynote）。
  - `beeftv-ecosystem`：第三方模型渠道配置、自定义协议插件、插件/技能市场安装与联网搜索。
  - `find-beeftv-skill`、`publish-beeftv-skill`：寻找技能与整理投稿工作流。

本地构建 CLI：在仓库根目录执行 `go -C backend build -o ../.local/bin/beeftv ./cmd/beeftv`，然后运行 `.local/bin/beeftv skills help`。只读 MCP 位于 `/api/beeftv/skillhub/v1/mcp`；默认远程 HTTPS，测试时可显式指定本机市场。安装包不运行 shell hook 或 npm 生命周期脚本。

宿主校验使用其实际提供的命令：Claude Code 为 `claude plugin validate ./plugins/beeftv-skills --strict`；Codex 的清单以官方 Agent Plugins schema 和实际宿主版本为准。清单校验不等于已安装、已启用或进入官方精选目录。

规范来源：[OpenAI 插件打包](https://developers.openai.com/plugins/build/plugins)、[Claude 插件清单](https://code.claude.com/docs/en/plugins-reference)。
