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
   - 调用 `media.check(expectedVersion=..., detectScenes=true)`（默认切镜阈值 `sceneThreshold: 0.15`——**数值越小越敏感，漏切就调低如 `0.08–0.10`，误切多就调高如 `0.25–0.30`**；自动过滤闪白/纯黑假切点，仅返回切点时间 `sceneCutsMs`、`silenceIntervals`、`blackIntervals` 与响度，**不负责抽帧选帧**）。
   - 对多镜原片（通常 ≥5–10 秒），优先直接调用 **`canvas.video.split_shots`**（桌面版免费本地执行，默认 `sceneThreshold: 0.15`、自动过滤闪白/纯黑假切点并按清晰度挑选每镜代表帧，一键切出子视频、代表关键帧并生成初始分镜表；网页版请传 `createKeyframes: false, extractEndFrames: false`）。若高速动作镜整镜仍发糊，可指定更清晰的毫秒时间戳调 `canvas.video.extract_frames` 补抽，或对该帧跑 `SeedVR2` 2× 图片超分；去硬字幕或水印作干净参考用 `canvas.video.smart_erase`（先 `estimateOnly: true` 询价）。
   - 多段长片跑 `media.analyze_facts` 时会自动对齐跨段角色 ID，避免同一角色在不同分段中被拆成两个编号（`MediaFactIR` 即「原片视听拆解卡」）。
2. **逐字台词提取（`media.transcribe`，本地默认免费）**：提取带时间码的 `segments` 与 `srt`，标出前 3 秒钩子句、喊招/情绪爆点、冲突转折与结尾 CTA。
3. **动态看片（分段 `media.review(mode="video")`，每段 ≤15 秒）**：记录连续动作、机位运镜、快切密度、特效演进、人物表情口型，以及 **空间三层环境密度**——前景（遮挡/飞溅/武器/尘石侵入物）、中景（对手/怪兽群/群演/载具及互动对抗）、背景（建筑地标/地形/天象氛围）。
4. **音画分离、真听原声与纯音效判定**：
   - 若 `media.transcribe` 未配置/为空，或 `media.review(mode="video")` 未读到内嵌音轨，必须分段补调 `media.review(mode="audio")` 听 WAV 音轨；**未听过音轨前，严禁断言「原片无台词 / 无对白」**。
   - 若 **目标语种 ≠ 原片人声语种**，或 **新角色性别/年龄/声线与原片说话人不一致**，喂入 `happywan`、`happywan-prime`、`seedance-*` 或 `minimax-h3-beeftv` 参考视频前，必须先跑免费本地 `canvas.video.separate_audio` 拆出无声视频（网页版建议切桌面版或改用云端 `seed-audio-1.5-stem-separation`）。想保留原片打斗/环境音效只换人声（含男转女），先用 `seed-audio-1.5-stem-separation` 抽独立 SFX 轨并在时间线叠回。
   - 若经 `media.review(mode="audio")` 确认原片是**纯音效/纯环境声且无 BGM 无人声对白**，保留或剥离原声按目标风格决定；若含原片旧 BGM 且打算另配新 BGM，须先剥轨避免撞音画互斥。
5. **跨画幅改拍与多模型选型速查**（实时可用性、默认声音开关与价格以下单前 `model.catalog` / `generation.estimate` 为准；**下表复刻结论严格限定 ≤45 秒短片实测，`>45s` 长剧/多集长片跨段衔接尚待实测**）：

| 场景定位 | 推荐模型与档位 | 参考能力、声音与限制 | 选型要点 |
| --- | --- | --- | --- |
| **≤45s 高保真逐镜复刻首选（防尾段回漏）** | `happywan` `720p` 单条整段直出（不拆段，输出时长 = 原片时长，最长 45s；`reference_to_video` 全能参考 / `style_transfer` 风格迁移） | 支持参考视频 ≤45s；`replace_element` 与 `style_transfer` 主力；默认带声（换语种/性别须先拆音） | 整条共享同一上下文，≤45s 强动作换世界观时 1:1 分镜还原度高且本轮实测尾段未见原片背景/特效回漏；代价是 **45s 单条排队+渲染实测可达约 1–2 小时**，下单前须告知用户等待预期。`720p` 为默认及本次实测档（`1080p` 直出本轮未测，可能更慢更贵；如需 `1080p`+ 建议先 `720p` 再超分或先查估价）；`happywan-prime` 景别层次更丰富但价格更高。**`>45s` 长剧仍需拆段，待实测** |
| **极速高清 / 强跟拍主力（R2V 全能参考）** | `seedance-2.5-flash` `1080p` | 支持参考视频 ≤30s；**默认静音，需显式 `generateAudio: "true"`**；不支持原生 `draft_to_final` | ≤45s 拆 2–3 段并行几分钟出片、原生 `1080p` 锐度出色且 1:1 跟拍扎实；注意复核跨段道具/背景细节。预算更紧可改用 `720p` |
| **时效优先的拆段参考方案** | `happywan` `720p` 拆 2–3 段并行 | 支持参考视频 ≤45s；默认带声（换语种/性别须先拆音） | 并行耗时约为单条 45s 的 **1/5**（费用相近），但后段易丢失前段世界观上下文漏回原片背景/特效，仅在赶时间且后段场景差异小时选用 |
| **借创意重拍 / 高定首尾帧桥接（FL2V）** | `kling-4.5-preview` `1080p` | **仅支持图文/首尾帧**（`maxVideos: 0`），原生声音常开；支持 14 天内原生 `draft_to_final` | 画面锐度与音效爆发力强，适合**借创意重拍**或已有目标风格首尾帧的大场面调度；**不会逐镜跟随原片快切动作，严禁传入参考视频，也不可替代视频参考路线做 1:1 复刻** |
| **超低成本草稿 / 非逐镜预演** | `minimax-h3-beeftv` `768p` | 支持参考视频 ≤**14.8s** 且无额外参考视频时长费；原生声音常开；**不支持原生 `draft_to_final`** | 成本极低、世界观稳定（实测 `768p` 性价比与自然度均优于同模型 `1080p`），适合看故事氛围/节奏草稿；但自由发挥慢镜居多、**不适合逐镜爆款复刻**，正式成片建议切主力模型重拍 |

- **跨画幅提醒**：使用 `happywan` / `happywan-prime` 或 `seedance-2.5*` 改拍比例（如 `21:9` / `16:9` → `9:16`）时，**务必显式传 `size: "9:16"`**（切勿照抄 `size: "adaptive"`，后者会锁原片比例）。

6. **交付《原片拆解》+「保留 / 替换清单 + 参考素材职责映射表」**：默认对齐原片完整时长与环境密度，严禁擅自把 30 秒缩水成 15 秒或把群战变成单人空场地摆拍缩水。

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
3. 复用 `canvas.video.split_shots` 初始分镜表精修，或调用 `canvas.script.prepare` / `canvas.script.rows.append` 新建（用 `assetBindings: [{ nodeId, role }]` 绑定主体卡，如 `role: "character"` / `"environment"` / `"prop"`）。**注意：路线 A（不喂原片、只借节奏结构重拍）切出的原片子视频与关键帧仅作节奏参考，严禁连给新世界观视频节点**（若走喂原片参考视频的 ≤45s 1:1 逐镜换世界观/风格迁移，请改用 `reference_to_video` 全能参考或 `style_transfer` 风格迁移直接连入原片视频，不适用此禁令）。
4. **多图 `reference_to_video` 替代孤立首帧 I2V**：
   - 每段按目标模型输出时长上限分段（如 `happywan` 最长 45s，常用 10–15s 一段；纯多图生成不受“参考视频 ≤14.8s”约束，下单前先核对 `model.catalog` 的参考图总张数上限，避免 4 张主体卡展开多视角后被截断）。
   - 同时连入主角角色卡 + 共享场景卡 + 共享对手卡（+ 核心道具卡），在提示词里用 **`@[node:<主体卡节点ID>]`** 引用。在支持全能多模态参考的 `reference_to_video` 视频模型上，后端会按模型参考图上限自动展开主体卡内的多视角图片，并注入 `@角色N` / `@场景N` / `@道具N` 绑定说明（纯图文参考视频模型则退化为 `@图片N`）。
   - **防误连硬禁忌**：严禁把未拆格的 2×2 / 3×3 宫格原图直接连给 `image_to_video` 或 `reference_to_video` 视频节点（容易直接生成拼图分屏画面）；跨段衔接可用 `canvas.video.extract_frames(preset="first_last")` 抽**上一镜新生成视频的尾帧**接下一镜，严禁每段重抽互不认识的孤立单图首帧。
5. 固定角色配音锁 1 份约 **5 秒** 无 BGM 干净参考音频；画面过关但声音不满时用 `canvas.video.separate_audio` 拆轨只重配音频，不重抽好画面。

## 4. 480p 试样验收、升清与音画互斥交付

1. **480p 低成本试样**：
   - 路线 C：`videoEditOperation: "replace_element"`，要保持原片比例时传 `size: "adaptive"`（**改拍 9:16 竖屏请显式传 `size: "9:16"`，切勿照抄 `adaptive`**）；编辑模式时长在界面会自动沿用源视频，勿传负数 `seconds`；选用 `seedance-2.5` / `seedance-2.5-flash` 需原生声时**必传 `generateAudio: "true"`**（长片可先本地拆镜截前 14.8s 试样验证换角与配音，再跑整段 30–45s）。
   - 路线 A：先出开场高能钩子段与核心高潮动作/喊招段 `480p` 试样。
   - 按目标模型当前生效的专属提示词技能（如 `beeftv-happywan-prompt`、`beeftv-seedance25-prompt`（2.5 系列）、`seedance-clip-writer`（2.0 系列）、`beeftv-kling4-prompt`、`beeftv-wan3-prompt`、`beeftv-h3-prompt`）写作，需要时间线统一烧录字幕时显式写 `no subtitles, no captions, no on-screen text`（中文词写 `无字幕无水印`）。
2. **提议波次干净与双验收**：
   - 查 `generation.estimate` 后直接调 `canvas.generation.submit`（新节点）或 `canvas.generation.regenerate`（原地升清或返修已完成节点；外部 MCP 在 `ask` 模式下先走 `canvas.generation.propose` 批准后再提交并 `task.wait`）。
   - 用 `media.overview`、`media.check` 与 `media.review(mode="video")`（未读到音轨补 `mode="audio"`）核对换角彻底度、无外语串声、环境密度无退化、口型清晰与无乱印字。
   - **复刻成片验收硬门槛**：横向比稿或验收以原片为模板的复刻成片时，必须对照原片视频逐段核对「分镜机位、切镜拍点与动作走位还原度」，将其设为硬门槛；严禁只看少量静态抽帧就打总分排名，也不得让未跟原片分镜、自由发挥慢镜的版本仅靠“少穿帮”反超。具备直接看视频能力的助手须亲自看完动态成片与音轨后再定结论。
3. **保表演升清与出海处理**：
   - `480p` 表演与构图达标后：**支持原生升清的模型**（`seedance-2.5`、`kling-4.5-preview` 14 天内）**优先走原生 `draft_to_final`** 锁定原构图/表演转 `1080p`（两次计费）；**不支持原生 `draft_to_final` 的模型**（`seedance-2.5-flash`、`happywan*`、`minimax-h3-beeftv`）走 `canvas.media.upscale`（视频默认 `FlashVSR+` 2× 超分：480p→960p / 720p→1440p / 768p→1536p，另计费；图片默认 `SeedVR2` 2×），或换高清档/主力模型重新生成。
   - 清原片角标水印用 `canvas.video.smart_erase(eraseType="watermark", eraseMethod="custom", watermarkModel="basic")`（先 `estimateOnly: true` 询价）；出海多语种译配（保持原说话人音色）走 `seed-audio-1.5-video-translation`（30 语种，空 prompt），若需换音色/男转女则先 `seed-audio-1.5-stem-separation` 保留原 SFX 再叠新配音。
4. **音画互斥与实测字幕对齐**：
   - **另配独立 BGM 时**，视频提示词必须显式写 `无背景音乐（无BGM），仅保留对白与现场拟音`；BGM 生成后先 `media.review(mode="audio")` 找高潮段并用 `sourceStartMs` + `durationMs` 对齐终片爆点。若视频已原生输出完整配乐，不再叠第二条 BGM。
   - **字幕时间戳以实测音频为准**：写入字幕轨前必须对最终成片先做一次本地免费 `media.transcribe`（或 `media.review(mode="audio")`）取真实出声毫秒，严禁套用脚本估算秒数。
   - 严格按 `metadata.durationMs` 与 `beeftv-timeline-deliver` 编排交付（路线 C 局部替换按 `[startMs, endMs]` 无损回插原片），终片过 `media.check` + `media.review` 后交付。
