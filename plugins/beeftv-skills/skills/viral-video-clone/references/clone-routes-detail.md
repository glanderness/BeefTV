# 爆款视频复刻实操细则（路线 A/B/C 拆解、试样与交付）

本文件为 `viral-video-clone` 的细则附录，在做深度视听拆解、路线 A 四卡（主角四视图拆格 + 场景 + 对手 + 道具）建表、480p 试样验收或音画互斥交付时按需查阅。

## 1. 输入素材核对与主体卡放上画布

1. 调用 `media.overview` 读取原片真实 `version` 与 `durationMs`；优先直接复用用户通过聊天框 `+ → 资产库`、`@` 提及（`@[asset:<id>]`）或画布主体卡传入的角色/场景/商品素材，不要求用户下载重传。
2. **区分放上画布的方式（防留空幽灵节点）**：
   - 普通图片/视频/音频素材用 `canvas.node.bind_asset` 绑定到同类型参考节点；
   - **主体卡（角色卡/场景卡/道具卡 `entity`）必须直接用 `asset.entity.upsert(placeOnCanvas=true, canvasId=..., expectedRevision=...)`**（**新建卡片时省略 `id` 与 `expectedVersion`**；更新已有卡片时才传入 `id` 及 `asset.get` 返回的正整数版本号 `expectedVersion`），严禁建普通图片节点后试图 `bind_asset` 绑定主体卡。
3. 调用 `model.catalog` 核对真实 `operations`（`replace_element`、`style_transfer`、`inpaint`、`reference_to_video`、`image_to_video`）、分辨率档位、最大参考图张数与单段参考视频时长上限（15s 模型输入参考视频须 ≤14.8s 防临界拒单）。

## 2. 路线 A / 路线 B 深度视听拆解（严禁盲拆/聋拆）

1. **客观检测与自动拆镜（免费本地 FFmpeg）**：
   - 调用 `media.check(expectedVersion=..., detectScenes=true)`（动作快切设 `sceneThreshold: 0.25–0.3`）取得 `sceneCutsMs`、`silenceIntervals`、`blackIntervals` 与响度。
   - 对 10 秒以上多镜原片，优先直接调用 **`canvas.video.split_shots`**（本地免费，自动去抖闪白连帧，一键切出子视频、代表关键帧并生成初始分镜表）；补抽单帧用 `canvas.video.extract_frames`；去硬字幕或水印作干净参考用 `canvas.video.smart_erase`（先 `estimateOnly: true` 询价）。
2. **逐字台词提取（`media.transcribe`，本地默认免费）**：提取带时间码的 `segments` 与 `srt`，标出前 3 秒钩子句、喊招/情绪爆点、冲突转折与结尾 CTA。
3. **动态看片（分段 `media.review(mode="video")`，每段 ≤15 秒）**：记录连续动作、机位运镜、快切密度、特效演进、人物表情口型，以及 **空间三层环境密度**——前景（遮挡/飞溅/武器/尘石侵入物）、中景（对手/怪兽群/群演/载具及互动对抗）、背景（建筑地标/地形/天象氛围）。
4. **真听原声（`media.review(mode="audio")`）**：若 `media.transcribe` 未配置/为空，或 `media.review(mode="video")` 未读到内嵌音轨，必须分段补调 `media.review(mode="audio")` 听 WAV 音轨。**未听过音轨前，严禁断言「原片无台词 / 无对白」**。
5. **交付《原片拆解》+「保留 / 替换清单 + 参考素材职责映射表」**：默认对齐原片完整时长与环境密度，严禁擅自把 30 秒缩水成 15 秒或把群战变成单人空场地摆拍缩水。

## 3. 路线 A 统一主体卡锚点、四视图拆格与多图连续出片

1. 调用 `project.bible.update` 固化全片**文字设定集**（主角、对手/怪兽群像、核心道具、场景光影与声音规范），避免与下面的**视觉图片卡**混为一谈。
2. **路线 A 建卡严格按「先出图 → 再拆格 → 最后建卡上画布」顺序执行**，全部通过 `asset.entity.upsert(placeOnCanvas=true, canvasId=..., expectedRevision=...)` 入库并放在**视频分组框外左侧**（方便日后存为模板直接替换槽位；不要把未拆格拼图存进主体卡）：
   - **① 主角角色卡（`category="character"`）**：
     - 多段全身、转身或高动态动作戏：**第一步**先调用内置技能 `ai-drama-reference-art`（配 `gpt-image-2.6` / `gpt-image-2.5`）生成 **2×2 角色四视图**（要求干净切线、无边框文字）；**第二步**调用免费本地 **`canvas.image.split_grid(rows=2, columns=2, trimBorderPx=12)`**（`trimBorderPx=12` 会自动裁掉每格四周 12 像素白边；留白就调大、切进人物就调小或设为 `0`）拆出 4 张独立单视角图片，逐张目检确认无畸变（哪格画崩就只重出那一格）；**第三步**再新建角色卡，把拆好的 4 个 `resourceId` 严格按格子位置写入 `representations` 数组：
       - **左下格** → `role: "primary"`（正面全身定妆）
       - **左上格** → `role: "front"`（正面脸部特写）
       - **右上格** → `role: "side"`（侧面轮廓）
       - **右下格** → `role: "back"`（背面全身）
     - 单镜局部换脸或路线 C 元素替换只需 1 张高清定妆照，不必强做四视图。
   - **② 共享场景主体卡（`category="environment"`）**：锁全片地标、地形与光影主色调。若有多角度需求，可用 `ai-drama-reference-art` 出 3×3 九宫格，再调 `canvas.image.split_grid(rows=3, columns=3, trimBorderPx=12)` 拆格后挑选最关键的 1–3 张入卡（不要盲目塞满 9 张，以免挤占其他主体卡的参考图名额）。
   - **③ 共享对手 / 群像主体卡（`category="character"`）**：锁压迫感、体形轮廓与数量密度。
   - **④ 跨镜高频核心道具卡（`category="prop"`）**：当某个关键道具在多段镜头里反复出现（如能量核心、信物、商品主包装），单独建道具卡锁死几何形态与材质，防止跨段变形变色。
3. 复用 `canvas.video.split_shots` 初始分镜表精修，或调用 `canvas.script.prepare` / `canvas.script.rows.append` 新建（用 `assetBindings: [{ nodeId, role }]` 绑定主体卡，如 `role: "character"` / `"environment"` / `"prop"`）。**注意：路线 A 切出的原片子视频与关键帧仅作节奏参考，严禁连给新世界观视频节点。**
4. **多图 `reference_to_video` 替代孤立首帧 I2V**：
   - 每段按目标模型输出时长上限分段（如 `happywan` 最长 45s，常用 10–15s 一段；纯多图生成不受“参考视频 ≤14.8s”约束，下单前先核对 `model.catalog` 的参考图总张数上限，避免 4 张主体卡展开多视角后被截断）。
   - 同时连入主角角色卡 + 共享场景卡 + 共享对手卡（+ 核心道具卡），在提示词里用 **`@[node:<主体卡节点ID>]`** 引用。在支持全能多模态参考的 `reference_to_video` 视频模型上，后端会按模型参考图上限自动展开主体卡内的多视角图片，并注入 `@角色N` / `@场景N` / `@道具N` 绑定说明（纯图文参考视频模型则退化为 `@图片N`）。
   - **防误连硬禁忌**：严禁把未拆格的 2×2 / 3×3 宫格原图直接连给 `image_to_video` 或 `reference_to_video` 视频节点（容易直接生成拼图分屏画面）；跨段衔接可用 `canvas.video.extract_frames(preset="first_last")` 抽**上一镜新生成视频的尾帧**接下一镜，严禁每段重抽互不认识的孤立单图首帧。
5. 固定角色配音锁 1 份约 **5 秒** 无 BGM 干净参考音频；画面过关但声音不满时用 `canvas.video.separate_audio` 拆轨只重配音频，不重抽好画面。

## 4. 480p 试样验收、升清与音画互斥交付

1. **480p 低成本试样**：
   - 路线 C：`videoEditOperation: "replace_element"` + `size: "adaptive"`（编辑模式时长自动沿用源视频，勿传负数 `seconds`）或 `reference_to_video` 跑 1 条 `480p` 试样（长片可先本地拆镜截前 14.8s 试样验证换角与配音，再跑整段 30–45s）。
   - 路线 A：先出开场高能钩子段与核心高潮动作/喊招段 `480p` 试样。
   - 按目标模型当前生效的专属提示词技能（如 `beeftv-happywan-prompt`、`beeftv-seedance25-prompt`、`seedance-clip-writer`、`beeftv-kling4-prompt`、`beeftv-wan3-prompt`、`beeftv-h3-prompt`）写作，需要时间线统一烧录字幕时显式写 `no subtitles, no captions, no on-screen text`（中文词写 `无字幕无水印`）。
2. **提议波次干净与双验收**：
   - 查 `generation.estimate` 后直接调 `canvas.generation.submit`（新节点）或 `canvas.generation.regenerate`（原地升清或返修已完成节点；外部 MCP 在 `ask` 模式下先走 `canvas.generation.propose` 批准后再提交并 `task.wait`）。
   - 用 `media.overview`、`media.check` 与 `media.review(mode="video")`（未读到音轨补 `mode="audio"`）核对换角彻底度、无外语串声、环境密度无退化、口型清晰与无乱印字。
3. **保表演升清与出海处理**：
   - `480p` 表演与构图达标后，优先 `canvas.media.upscale`（视频默认 `FlashVSR+` 2× 升 1080p，图片默认 `SeedVR2` 2×）原地升清；需重绘高纹理再切高清档（`720p` / `768p` / `1080p`）。
   - 清原片角标水印用 `canvas.video.smart_erase(eraseType="watermark", eraseMethod="custom", watermarkModel="basic")`；出海多语种译配走 `seed-audio-1.5-video-translation`（30 语种，空 prompt）或先 `seed-audio-1.5-stem-separation` 保留原 SFX 再叠配音。
4. **音画互斥与实测字幕对齐**：
   - **另配独立 BGM 时**，视频提示词必须显式写 `无背景音乐（无BGM），仅保留对白与现场拟音`；BGM 生成后先 `media.review(mode="audio")` 找高潮段并用 `sourceStartMs` + `durationMs` 对齐终片爆点。若视频已原生输出完整配乐，不再叠第二条 BGM。
   - **字幕时间戳以实测音频为准**：写入字幕轨前必须对最终成片先做一次本地免费 `media.transcribe`（或 `media.review(mode="audio")`）取真实出声毫秒，严禁套用脚本估算秒数。
   - 严格按 `metadata.durationMs` 与 `beeftv-timeline-deliver` 编排交付（路线 C 局部替换按 `[startMs, endMs]` 无损回插原片），终片过 `media.check` + `media.review` 后交付。
