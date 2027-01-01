---
name: beeftv-timeline-deliver
description: 当画布上已有就绪的镜头视频、图片或音频节点，需要编排多轨时间线、添加转场/多行字幕/音量淡变与响度归一、免费本地渲染成片或导出可编辑工程 ZIP 时使用。不适合口播长片自动去气口与 B-Roll 规划（走 talking-head-auto-edit）、单镜头生图生视频或单纯审片排查（走 beeftv-media-review）。
---

# BeefTV 时间线剪辑与一键成片交付

本技能负责把画布上已就绪的镜头与音轨素材，按准确时长编排为节奏干净、音画平衡、带规范字幕的可播放成片，并同步产出可继续二次编辑的工程 ZIP。

## 1. 排轨前的真实时长核对

- **把生成的原始片段当「毛片（Dailies）」先精剪再交付**：多段或长片合片前，内置助手应先调用只读独立剪辑师（`studio_editor_review`，不改画布、不扣生成费；外部 MCP 端则直接调用 `media.overview` / `media.check` 自行审片）。普通创作者在右侧助手框直接说「先请独立剪辑师审片精剪再合片」即可触发，审片后会给出修改建议：
  1. **画质硬伤把关**：凡存在漂浮 3D 残片/白模残留、剧本外凭空多出的路人、同场无故换装或变兵器、脸崩/黑屏，且裁不掉的片段，直接标为建议重拍（`REJECT`），绝不带伤交付；
  2. **按题材和目标精剪**：裁掉 AI 起手发呆与重复动作循环，同时保留刻意设计的氛围停顿或字幕阅读时间，并给出切点与声音过渡方案——绝不为了凑整时长无脑首尾硬拼。
  - **审完后怎么接手**：没有硬伤时直接回复助手「按方案精剪并合片」（想切掉中段废戏、加接缝声音过渡或循环雨声垫底，也直接用大白话吩咐助手，无需手写 JSON）；若有片段标出硬伤，只让助手定向重拍那一段即可。
- **挖掉单条毛片中段重复废戏的方法**：时间线允许把**同一个 `nodeId` 拆成多条 clip**（例如把 30 秒毛片拆成 `sourceStartMs: 0, durationMs: 9500` 与 `sourceStartMs: 13000, durationMs: 15000` 两段紧挨拼接），就能零成本精准切掉中间第 9.5–13 秒的重复出拳。
- **一律以已绑定节点的真实时长为准**：从节点 `metadata.durationMs` 读取每段视频与音频的实际毫秒时长，不要拿分镜表里的估算秒数直接硬填时间线，否则会出现末尾黑屏或提前截断。
- 若需要把旁白或音乐与画面精细对齐，先用 `media.overview` / `media.check` 查看 `silenceIntervals`：用 `sourceStartMs` 和 `durationMs` 裁掉首尾过长空白，同时在句间保留约 150–300ms 自然呼吸气口。
- 需要把某段视频的原生音频抽出来跨镜延展（J-cut / L-cut）、做环境底噪循环铺底或单独替换时，先调用 `canvas.video.separate_audio` 拆出独立音频节点与静音视频节点。

## 2. 时间线 v2 编排规范（毫秒单位）

构造 `timeline` 对象时遵循以下硬约束，确保一次通过校验：

- **必填顶层结构**：`version: 2`、`durationMs`（与主画面总时长一致）、`tracks`、`clips`、`output`（如 `{ width: 1080, height: 1920, fps: 30, burnSubtitles: true, normalizeLoudness: true }`；直接交付带字幕 MP4 成片时设 `burnSubtitles: true`，只导出无字幕母版或可编辑草稿时改设 `false`；`normalizeLoudness: true` 会将最终混音均衡到适合抖音/红果等手机端播放的 -15 LUFS / -1.5 dBFS）。
- **按片型把控首尾节奏与音效**：竖屏短剧/信息流通常直接进动态画面与钩子；纪录片、情绪片、片头/片尾卡按题材需要留足阅读时间，避免无意死黑或卡帧。有雨夜、开关、敲门等场景提示时，可按需配齐环境/动作音效轨。
- **轨道不重叠规则与轻叠画层（`overlay` 轨）**：同一时间点上，主画面轨道（`video` / `image`）上的可见片段不可重叠；如需在主画面上方叠加透明图片（PNG 卡片、角标、Logo）、透明动效视频或左下角圆形画中画（PiP），请放入 `kind: "overlay"` 轨并在片段上填写 `overlay: { x, y, width, height, shape: "rect" | "rounded" | "circle", opacity, borderWidth, borderColor }`（归一化 `0..1` 坐标，`circle` 自动按短边取正圆并支持白边描边，叠画层默认静音不干扰主轨人声）；音频片段（`audio`）允许跨轨叠加，用于原声、旁白与背景音乐分层混音。
- **素材必须已绑定**：每个 `video` / `image` / `audio` 片段引用的 `nodeId` 都必须是当前画布上已就绪且已绑定素材的节点。
- **混音与淡变**：
  - 复刻逐镜出片且各视频节点记录了原片单镜时长（`sourceDurationMs`）时，在**「剪辑」多轨时间线窗口顶部工具栏**「收紧空隙」右侧点 **`卡拍衔接`**，一键按原片单镜时长**从尾端裁剪**过长片段、收紧空隙，并为相邻视频接缝自动加上 **0.1 秒（100ms）声音淡入/淡出**（不覆盖已设更长淡变；没有 `sourceDurationMs` 的片段保持原长不动，支持 `⌘/Ctrl+Z` 撤销且不改原视频文件）。如需统一成片音量，请在右下角「输出设置」开启 **`响度均衡`**（对应下方 `normalizeLoudness: true`）。
  - 仅有原生视频声时，给首镜加 `fadeInMs: 200`、尾镜加 `fadeOutMs: 400–600`，避免切口爆音。
  - **硬切跨缝音频微叠化（`audioCrossfadeMs`，助手/JSON 配置）**：
    - 适用范围：**仅限主画面轨 `kind: "video"` 且紧邻前序画面片段的入场片段**（首镜 `startMs: 0`、与前段间有空隙、`image` / `audio` / `overlay` 片段均不可填，否则校验报错）。
    - 取值与互斥：合法范围 **`1..1000` 毫秒**（推荐 `100..250`），且必须严格小于相邻两段各自时长；**不改变 `startMs` 和全片总时长**（后段 `startMs` 照常紧接前段结尾）；**与 `transitionIn.type: "crossfade"` 互斥**（画面叠化已自带声音叠化，同传会报错；与 `dip_to_black` 可并存）；接缝处无须再额外叠 `fadeInMs`/`fadeOutMs`，避免中间音量塌陷（全片开头 `fadeInMs` 与结尾 `fadeOutMs` 照常可用）。若后段 `sourceStartMs > 0`，系统会自动向前借一点音频余量平顺过渡，画面保持帧精准硬切。
  - **跨段连续环境音循环铺底（`loop` / `loopDurationMs`，助手/JSON 配置）**：
    - 多段 AI 视频各有独立底噪，切段时耳朵极易听出断层。**实操做法**：主画面轨 `v1` **继续使用原带声视频节点**（保留拳脚、脚步与对白），另用 `canvas.video.separate_audio` 拆出其中一段音频，从中挑 `3000–5000ms` **无打斗、无对白的平稳环境声**（如纯雨声、风声、室内底噪），放到独立 `audio` 轨循环铺满全片并把 `volume` 压到 `0.25–0.38`（底噪轻微垫底即可，切勿开太高发闷）。
    - 字段区分与硬规则（**防填反！**）：**`loop: true` 仅限 `kind: "audio"` 片段**（视频/叠画开 `loop` 会报错）；**`durationMs`** 是铺在时间线上的**总时长**（如全片 `42000`），**`loopDurationMs`** 是**单次循环截取的素材窗口长度**（如 `4000`，可选——省略时自动取源素材剩余长度与 `60000` 的较小值；手填上限 `60000ms`，且 `sourceStartMs + loopDurationMs × speed` 不能超过源素材真实时长；未开 `loop: true` 时不要传 `loopDurationMs`）。可与 `fadeInMs` / `fadeOutMs` 同用做片头淡入/片尾淡出，建议选取平稳白噪段（系统按采样循环不加自动交叉淡化，挑平稳段即可无咔嗒声）。
  - 有旁白 + 背景音乐时，旁白轨 `volume: 1.0`，背景音乐或环境声压低到 `volume: 0.25–0.35`，避免盖过人声。
- **变速与转场**：
  - 视频或音频片段可设 `speed`（`0.25–4.0`，如 `0.5` 慢动作升格、`1.5` 加快节奏）；注意加快倍速时消耗的源素材时长为 `durationMs × speed`，不能超过源素材剩余长度。
  - 画面片段（`video` / `image`）可设入场转场 `transitionIn: { type: "crossfade" | "dip_to_black", durationMs: 300..2000 }`（`crossfade` 叠化需紧邻前序画面片段，不改变全片总时长、不会导致字幕和音轨错位；`dip_to_black` 黑场过渡适合场景切换或片头淡入）。
- **多行字幕写法**：
  - 全片样式写入 `output.subtitleStyle.preset`，可选经典白字 `classic-white`、电影黄字 `cinema-yellow`、黑底半透 `dark-box`、活力橙边 `warm-orange`、极简柔影 `minimal-shadow`、清透冰蓝 `ice-blue`。仅覆盖本次渲染时使用 `options.subtitleStyle.preset`。
  - 字幕片段放在 `subtitle` 轨，**优先使用 `lines` 字符串数组**（例如 `lines: ["第一行字幕", "第二行字幕"]`），由工具写入真实换行，不要把字面量 `\n` 塞进单行 `text`。
  - 按画幅控制单行字数（竖屏宜短、横屏可适当放宽），避免折行遮挡人物面部或 UI 安全区；片尾字幕或标题卡留足阅读时间。

## 3. 最小合法 Timeline v2 样例（含挖掉中段废戏、硬切音频叠化与雨声循环铺底）

调用 `canvas_timeline_deliver`（外部 MCP 为 `canvas.timeline.deliver`）时，直接套用下面经过校验的结构（注意：同一 `nodeId` 可拆两段挖掉中段重复动作，`audioCrossfadeMs` 与 `loop` / `loopDurationMs` 均平铺在 clip 顶层，字幕优先写 `lines` 数组）：

```json
{
  "version": 2,
  "durationMs": 12000,
  "output": {
    "width": 1280,
    "height": 720,
    "fps": 24,
    "burnSubtitles": true,
    "normalizeLoudness": true
  },
  "tracks": [
    { "id": "v1", "kind": "video" },
    { "id": "a1", "kind": "audio" },
    { "id": "s1", "kind": "subtitle" }
  ],
  "clips": [
    { "id": "c1a", "trackId": "v1", "kind": "video", "nodeId": "act1-video", "startMs": 0, "durationMs": 4000, "sourceStartMs": 0, "fadeInMs": 200 },
    { "id": "c1b", "trackId": "v1", "kind": "video", "nodeId": "act1-video", "startMs": 4000, "durationMs": 4000, "sourceStartMs": 7000, "audioCrossfadeMs": 150 },
    { "id": "c2", "trackId": "v1", "kind": "video", "nodeId": "act2-video", "startMs": 8000, "durationMs": 4000, "sourceStartMs": 500, "audioCrossfadeMs": 150, "fadeOutMs": 400 },
    { "id": "rain-bed", "trackId": "a1", "kind": "audio", "nodeId": "act1-audio", "startMs": 0, "durationMs": 12000, "sourceStartMs": 500, "loop": true, "loopDurationMs": 4000, "volume": 0.3, "fadeInMs": 300, "fadeOutMs": 500 },
    { "id": "sub1", "trackId": "s1", "kind": "subtitle", "startMs": 0, "durationMs": 4000, "lines": ["第一行字幕", "第二行字幕"] }
  ]
}
```

## 4. 一键成片交付（`canvas.timeline.deliver`）

用户手动操作时，在「剪辑」右下角点「导出成片」保存视频；点「导出成片」右侧下拉箭头可直接选「导出剪映专业版草稿」「导出 CapCut 草稿」（桌面端可用）或「导出剪辑工程（FCPXML ZIP）」只导出草稿/工程包。若需在保存成片后顺手再导出一份草稿或工程 ZIP，先到「输出设置」里的「附带导出」下拉框选择目标。若明确需要把成片放回画布，可使用下述交付操作。

- **桌面端导出剪映专业版 / CapCut 草稿**：先调只读工具 `canvas.timeline.draft_targets` 检测本机已安装软件与默认草稿目录，再调 `canvas.timeline.export_draft`（传 `canvasId`、`app: "jianying" | "capcut"`，可选 `title`）将当前画布时间线连同所需素材拷贝进软件默认草稿目录，保留视频/音频分轨、入出点裁切、变速与字幕；网页版不可用（`web_mode_disabled`），请引导改用桌面端或导出 FCPXML ZIP 工程包。

优先用 `canvas.timeline.deliver` 完成保存时间线、渲染并自动新建/绑定成片节点（内置助手与外部 MCP 均支持，桌面端默认走免费本地 FFmpeg 渲染，网页版通过云端极速合成服务渲染）：

- **首次交付**：传 `expectedRevision`、完整 `timeline`、清晰的成片 `title`（重名时服务端自动加序号）。
- **局部镜头重做后重新渲染**：若剪辑结构、字幕与音轨无需改动，只传 `expectedRevision` 和 `refreshNodeIds: [<重做后的节点ID>]`（不要同时传 `timeline`），服务端只刷新对应片段的素材引用并重新渲染。
- **内置助手（`canvas_timeline_deliver`）**：桌面端同步等待渲染完成并自动绑定成片节点，返回 `status: "delivered"`、`nodeId`；仅在用户需要工程包时传 `exportProject: true` 才会一并导出可编辑工程 ZIP 并返回 `project` 回执。若返回 `incomplete`，只继续 `failedStep`（如单独补调 `canvas_project_export`），绝不重复渲染。网页版调用会消耗当月云端处理分钟额度或算力余额，内置助手发起前需先由用户确认后再由网页端执行。
- **外部 MCP（`canvas.timeline.deliver`）**：发起异步渲染并返回 `renderTaskId` 与 `resultNodeId`；先用 `task.wait`（带 `canvasId` 与 `nodeId: resultNodeId`）等待渲染落盘绑定完成，再按需调用 `canvas.project.export` 导出可编辑工程 ZIP。

## 5. 交付前成片实检与汇报

1. **检查最终成片节点本身**：待渲染任务完成并绑定后，对交付返回的成片节点（内置助手为 `nodeId`，外部 MCP 为 `resultNodeId`）调用 `media.overview`（≤15 秒成片可直接带 `evidence: { startMs: 0, endMs: durationMs, modes: ["frames", "audio"], checks: true }`；更长成片分段抽帧 + `media.check`），确认：
   - 所有镜头按顺序平滑衔接，无黑屏、无静止卡帧、无意外裁切；
   - 字幕清晰可读、无错字和重叠；
   - 声音完整平衡，无突兀静音或截断。
2. **核对工程导出回执**：确认内置交付回执里的 `project` 或外部单独调用 `canvas.project.export` 返回了 `resourceId` 与 `bytes`。工具未返回工程文件时不要宣称已导出。
3. **简洁交付说明**：告诉用户成片在画布上的名称、总时长、画面与声音检查结论以及可编辑工程是否就绪，不暴露内部节点 ID 或工具名。
