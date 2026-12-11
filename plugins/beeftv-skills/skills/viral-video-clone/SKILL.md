---
name: viral-video-clone
description: 当用户提供一条参考爆款视频，需要按诉求分流三条复刻路线（路线 C 原片换角/换商品直出、路线 B 风格/动作迁移、路线 A 借壳重拍）并控制跨语种防串外语与 480p 试样交付时使用。不适合无参考片的原创短片（走 14811816970252）或单纯口播去气口剪辑（走 talking-head-auto-edit）。
---

# 爆款视频复刻工作流

本技能把「爆款复刻」按用户真实诉求严格分流到 **三条复刻路线**，绝不把「保留原片只换主角/商品」错当成「从零拆镜重拍」，也不把「换世界观借壳重拍」糊成几条孤立静态首帧拼接。全流程遵循 **先定路线再拆解、跨语种必喂无声原片防串外语、4 句替换公式直出、共享场景/群像锚点多图连续出片、先 480p 试样再升清**。

## 1. 先按诉求分流三条路线 + 核对输入素材与模型目录

动手前先判断用户到底要复刻哪一层（必要时按镜头混用）：

- **路线 C｜换皮复刻（原片直接换主角 / 换脸 / 换装 / 换商品 / 换道具，保留原片环境、群像怪兽、特效、运镜与切镜节奏）**：
  - **这是最常见、像素级还原度最高的路线。严禁把路线 C 硬拆成一堆静态首帧 I2V 重拍或堆砌无意义的空分镜表！**
  - **模型分工**：
    - **15–45 秒一镜直出**：首选 **`happywan`**（`replace_element` 最长 45s、一次锁死全片环境/群像/转场与动作；`480p` 试样约 10–15 分钟，先试样再升 720p/1080p）或 **`seedance-2.5`**（`replace_element` 最长 30s）；
    - **≤15 秒快跑 / 强口型**：首选 **`seedance-2.0-fast`**（`reference_to_video`，速度快、动作与口型贴合强）或 **`wan3.0-video`**（`reference_to_video`，性价比高且跨语种改配中文天然不串原外语）；低价快速筛样可用 **`seedance-2.0-mini`**。
  - **直接连线出片**：确认参考视频与目标角色/商品图在画布就位后，直接按第 3 节「跨语种无声参考铁律」与「4 句替换公式」起 480p 试样节点，无需先做多余首帧图。
- **路线 B｜风格迁移 / 运镜动作迁移（保留原片动作编排、构图与剪辑节奏，换整体画风或局部改戏）**：
  - 换整片画风首选 **`style_transfer`**（`happywan` ≤45s / `seedance-2.5` ≤30s）或 `reference_to_video`；
  - 若原片超过所选模型单段参考视频时长上限（例如 30s 原片用 15s 模型），先调用免费本地 **`canvas.video.split_shots`** 按切点拆成 ≤14.8s 分段，再逐段参考生成。
- **路线 A｜借壳重拍（换世界观、换故事、换全新场景，或 16:9↔9:16 跨画幅改拍）**：
  - 只复用原片的时长结构、切镜密度、情绪曲线与环境压迫密度，**不把原片整段喂给视频模型**（防原角色/原建筑渗入）。
  - **必须先做完整视听拆解 + 结构化分镜表（`canvas.script.prepare`）+ 共享资产锚点（主角卡 + 共享场景卡 + 共享对手/怪兽群像卡）**，再走多图 `reference_to_video` 连续生成（15–30s 旗舰段如 `seedance-2.5`、`wan3.0-video` 或 `happywan`），**严禁把连续打斗拆成多段互不认识的孤立首帧 `image_to_video` 拼接**（必然导致地形、怪兽群像和机位段间跳变）。

### 输入素材、主体卡放上画布与模型目录核对

1. **确认原片与用户参考资产**：
   - 确认参考爆款视频已位于当前画布节点（或已通过本轮附件/素材库传入），调用 `media.overview` 读取真实 `version` 与 `durationMs`。
   - 优先直接复用用户通过聊天框 `+ → 资产库`、`@` 提及（`@[asset:<id>]`）或画布主体卡传入的角色卡、场景卡、服装/商品图与参考音频，不要求用户下载本地后重传。
   - **区分放上画布的方式（防留空幽灵节点）**：普通图片/视频/音频素材用 `canvas.node.bind_asset` 绑定到同类型参考节点；**主体卡（角色卡/场景卡/道具卡 `entity`）必须直接用 `asset.entity.upsert(id=..., placeOnCanvas=true, expectedRevision=...)`（可选 `expectedVersion` 取自 `asset.get` 正整数版本，勿传 64 位 sha256）放上画布**，严禁先建普通图片节点再试图用 `canvas.node.bind_asset` 绑定主体卡。
2. **读取工作区真实模型目录（`model.catalog`）**：
   - 核对可用视频与生图模型的真实 `operations`（`replace_element`、`style_transfer`、`inpaint`、`reference_to_video`、`image_to_video`）、分辨率档位（`480p` / `720p` / `768p` / `1080p`）、单段参考视频时长上限（注意 15s 模型输入须 ≤14.8s 防临界拒单）与价格，不凭记忆假设能力。

## 2. 按路线深度拆解原片：动态看片 + 真听原声（严禁盲拆/聋拆）

- **路线 C（轻量直出）** 也必须先看清原片细节再写替换词：优先对 ≤60 秒原片直接调用 **`media.analyze_facts`**（一次并发完成本地 FFmpeg 切点测量 + 多模态 Omni 视听拆解，返回完整 `MediaFactIR` 与目标模型方言提示词，后续可用零成本 `media.compile_facts` 即时在 HappyWan / Seedance 2.5 / Seedance 2.0 / 风格 DNA / 分镜表间切换而不重看视频）；或按需调用 `media.overview` + 分段 `media.review(mode="video")`（每段 ≤15 秒）摸清原主角待清除的外貌服饰特征、必须锁死的环境地标/怪兽群/特效与转场白闪，并确认原片语种与喊招/台词落点，判断是否需要做无声分离。
- **路线 A / 路线 B（需拆镜或重拍）** 必须跑全套客观与视听拆解：
  1. **程序化自动拆镜与客观检测（免费，本地 FFmpeg）**：
     - 调用 `media.check`（传入 `expectedVersion` 与 `detectScenes: true`，动作快切可设 `sceneThreshold: 0.25–0.3`）拿到 `sceneCutsMs` 切点时间表、`silenceIntervals`、`blackIntervals` 与 `loudnessLufs` / `meanDb`。
     - 对 10 秒以上多镜原片，优先直接调用 **`canvas.video.split_shots`**（本地免费，自动对闪白连帧做 `minShotMs` 去抖合并，一键切出各段子视频、代表关键帧并自动生成结构化分镜表）；需补充单帧时调用 `canvas.video.extract_frames`；需去硬字幕或水印作干净参考时按需调用付费 `canvas.video.smart_erase`（先 `estimateOnly: true` 询价）。
  2. **逐字台词提取（`media.transcribe`，本地默认免费）**：提取带时间码的 `segments` 与 `srt`，标出前 3 秒钩子句、喊招/情绪爆点、冲突转折与结尾 CTA。
  3. **动态看片（分段 `media.review(mode="video")`，每段 ≤15 秒）**：重点记录每一拍的**真实连续动作、机位运镜、快切密度、特效演进、人物表情与口型张合**，以及 **空间三层环境密度**——**前景**（遮挡/飞溅/触手/武器/尘石侵入物）、**中景**（对手/怪兽群/群演/人群/载具/互动道具及与主角对抗）、**背景**（建筑地标/地形/天象氛围）——绝不只看稀疏静态帧脑补剧情，也绝不漏掉环境里的对手或群体元素。
  4. **真听原声（`media.review(mode="audio")`）**：**若 `media.transcribe` 未配置/失败/结果为空，或 `media.review(mode="video")` 未读到内嵌音轨，必须分段调用 `media.review(mode="audio")` 听取 WAV 音轨**，如实记录台词原语种、呐喊情绪、音效与鼓点高潮。**铁律：未通过 `media.transcribe` 或 `media.review(mode="audio")` 听过音轨前，严禁断言「原片无台词 / 无对白」。**
  5. **输出《原片拆解》**：写清真实时长与切镜密度、前 3 秒钩子、台词/喊招时间表与语种、动作特效升级路径、**空间三层与对手/环境密度清单**，以及核心视听套路。

## 3. 确认「保留 / 替换清单 + 素材分工表」与路线 C 实测高胜率规则

花钱生成前，先向用户明确 **保留 / 替换清单** 与 **参考素材职责映射表**（例如：`无声原视频` 只管环境/群像/动作/运镜与切镜、`角色主体卡` 只管主角外貌与服饰、`5 秒干净音频` 只管音色锚点），**默认对齐原片完整时长与环境密度**（严禁擅自把 30 秒缩水成 15 秒，严禁把多怪兽大战变成单人空场地摆拍缩水）。

### 跨语种无声参考铁律（实测根治外语串声）

- 当 **目标配音语种 ≠ 原片人声语种**（如韩语/英语原片改中文呐喊），且选用 **`happywan`**、**`seedance-2.0-fast`**、**`seedance-2.0-mini`** 或 **`seedance-2.5`** 作参考视频输入时：
  - **必须先调用本地免费 `canvas.video.separate_audio` 拆出「无声视频」节点，再把无声视频连入下游生成节点**（而非直接连带原外语人声的视频）；
  - 实测证明：直接喂带外语原声的视频会导致模型沿用或混入原片外语人声；喂无声视频后，画面动作/群像/特效仍 1:1 锁定，同时输出 100% 纯正目标语种台词与配乐。
- 仅当**同语种换皮且明确要保留原声/原口型**，或选用 `wan3.0-video` 单独做 15s 跨语种改配时，才可直接连接原视频。

### 路线 C「4 句替换公式」（`replace_element` / `reference_to_video` 通用）

1. **换谁 + 点名清原特征**：写清「将 `@视频1` 中的原主角完整替换为 `@图片1` 的新主体」，并**逐项点名清除原主角发型、服饰、武器/配件**，防止模型把原主角和目标角色融合成半人半兽或保留原装束；
2. **锁住环境与动效**：显式点名严格保留 `@视频1` 里的具体地标建筑、前景/中景怪兽群或群演数量与围攻互动、法术/光影特效、镜头推拉轨迹、白闪转场与动作节奏；
3. **声音台词落点与配乐**：配合无声参考视频，按大概秒数段写明目标语种呐喊/对白原句、音色情绪、招式音效与配乐氛围（若后续另配独立 BGM 则写明 `NO background music`）；
4. **负向兜底**：明确写出「不出现原主角残留外貌、不把周围怪兽和场景替换为空旷草地、画面零字幕、零水印（no subtitles, no captions, no on-screen text）」。

## 4. 路线 A 锁共享资产锚点 + 结构化分镜表（`canvas.script.prepare`）

路线 A（以及需要重写多段脚本的路线 B）必须做足前期锚点，避免段间跳变：

1. **固化设定集与三类共享视觉母卡**：
   - 调用 `project.bible.update` 固化主角、**对手/怪兽群像**、场景光影与声音规范；
   - **路线 A 必建三类共享参考卡**（同一批一手母图贯穿全片）：① 主角定妆/主体卡；② **共享场景卡**（锁定全片统一地标、地形与光影氛围）；③ **共享对手/怪兽群像卡**（锁定压迫感与数量密度）。
2. **结构化分镜表与多图连续出片**：
   - 直接复用 `canvas.video.split_shots` 生成的初始分镜表做 `canvas.script.row.update` / `canvas.script.row.remove` 收拢，或调用 `canvas.script.prepare` / `canvas.script.rows.append` 新建（通过 `assetBindings: [{ nodeId, role }]` 绑定资产），写清镜号、原片时间码、目标秒数、景别运镜、**空间三层与对手受击反馈**、台词语气与音效职责。
   - **用多图 `reference_to_video` 连续生成替代孤立首帧 I2V**：每段 10–15s 节点同时连入主角卡 + 共享场景卡 + 共享对手卡（跨段衔接时再用 `canvas.video.extract_frames(preset="first_last")` 抽上段尾帧作桥接），严禁每段重新抽互不连贯的孤立单图首帧。
3. **独立 5 秒干净音色锚点与音画解耦**：
   - 涉及固定角色配音时锁定 1 份约 **5 秒** 无 BGM 干净参考音频；若画面表演已过关但声音不满意，用 `canvas.video.separate_audio` 拆轨只重配音频，绝不重抽好画面。

## 5. 480p 低成本试样验收（未过试样不批量烧钱）

1. **先试最关键的 1 段（480p 试样验证）**：
   - 路线 C：直接用 `replace_element`（编辑模式自动锁定 `size: "adaptive"` 与 `seconds: "-1"`）或 `reference_to_video` 跑 1 条 **480p** 试样（长片可先用本地拆镜截前 14.8s 试样确认换角与中文配音，再跑整段 30–45s）；
   - 路线 A：先出 **开场高能钩子段** 与 **核心高潮动作/喊招段** 480p 试样。
2. **按模型提示词规范写作并防私自印字**：
   - 按 `seedance-clip-writer`、`beeftv-wan3-prompt`、`beeftv-h3-prompt`、`beeftv-kling3-prompt` 或 `model.catalog` 目录指引编写提示词；由时间线统一烧录字幕时明确写清 `no subtitles, no captions, no on-screen text`。
3. **提议波次干净无冗余**：调用 `generation.estimate` 展示透明预估费用，经 `canvas.generation.propose` / `canvas.generation.submit` 提交并 `task.wait`。普通提议的 `productionNodeIds` 只包含本次新生成的未完成节点；原地升清或返修已完成节点必须单独设 `regenerate: true`。
4. **声画与密度双验收**：用 `media.overview`、`media.check` 与 `media.review(mode="video")`（未读到音轨时补调 `mode="audio"`）核对换角彻底度、无外语串声、环境/怪兽密度是否退化、口型清晰度与无乱印文字。局部不满意原地 `canvas.generation.regenerate`。

## 6. 高清成片、音画互斥混音、实测字幕对齐与时间线交付

1. **复用已通过成果并升清（优先 480p 锁表演 + AI 超分）**：试样验收通过后保留锚点与通过片段；若 480p 试样的表演、动作与构图已完全达标，优先用 **`canvas.media.upscale`**（默认自动选用高性价比自部署 `FlashVSR+` 2× 超分至 1080p，图片超分默认 `SeedVR2` 2×）原地保表演升清，成本远低于重新高清抽卡；需要原生重绘更高纹理细节时再切高清档（`720p` / `768p` / `1080p`）。需要清理原片角标水印作参考时，调用 `canvas.video.smart_erase(eraseType="watermark", eraseMethod="custom", watermarkModel="basic")` 框选擦除；需要一键出海多语种配音时，可直接走 `seed-audio-1.5-video-translation`（30 语种）或先用 `seed-audio-1.5-stem-separation` 拆轨保留干净原声特效再单独叠加新配音。相邻段需要桥接时用 `canvas.video.extract_frames(preset="first_last")` 免费抽首尾帧。
2. **音画绝对互斥铁律（严禁双配乐打架）**：
   - **方案一（独立 BGM + 干声视频）**：另配独立 BGM 时，视频提示词必须显式写清 `无背景音乐（无BGM），仅保留对白与现场拟音` / `dialogue and foley SFX only, NO background music, NO score`；独立 BGM 生成后先 `media.review(mode="audio")` 听审找准高潮段，在时间线用 `sourceStartMs` + `durationMs` 裁取高潮段对齐终片爆点；
   - **方案二（视频原生一体音画）**：若由视频模型原生输出对白、音效与史诗配乐，不再叠加第二条独立 BGM。
3. **成片字幕时间戳以实测音频为准（防字幕抢跑）**：
   - 写入时间线字幕轨前，**必须对最终渲染/生成的视频成片先做一次本地免费 `media.transcribe`**（或用 `media.review(mode="audio")` 核对每句台词真实起止毫秒），按真实出声时间填写字幕 `startMs` / `endMs`，严禁直接套用脚本估算秒数。
4. **时间线合片、本地免费渲染与交付**：
   - 严格按真实 `metadata.durationMs` 与 `beeftv-timeline-deliver` 规范编排时间线，路线 C 局部替换镜头按 `[startMs, endMs]` 无损回插原片；按需开启 `burnSubtitles: true` 与 `normalizeLoudness: true`，调用 `canvas.timeline.deliver` 免费本地渲染成片 MP4 并绑定到画布节点；按需用 `canvas.project.export` 导出工程 ZIP 或 `file.export` 导出 `.srt` 与分镜脚本。
   - 交付前对终片做 `media.check` + `media.review(mode="video")`（及必要的 `mode="audio"`），确保画面、密度、台词无串语种、字幕精准同步后再交付。
