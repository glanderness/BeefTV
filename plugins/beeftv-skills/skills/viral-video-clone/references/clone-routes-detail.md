# 爆款视频复刻实操细则（拆解、四视图建卡、H3 逐镜重绘与交付）

本文件为 `viral-video-clone` 的实操附录，在做深度视听拆解、角色四视图建卡、H3 官方 `Ref2VA` / 母图串联 `I2VA` 复刻、试样验收或音画互斥交付时按需查阅。

## 1. 输入素材核对与主体卡放上画布

1. 调用 `media.overview` 读取原片真实 `version` 与 `durationMs`；优先直接复用用户通过聊天框 `+ → 资产库`、`@` 提及（`@[asset:<id>]`）或画布主体卡传入的角色/场景/商品素材，不要求用户下载重传。
2. **区分放上画布的方式（防留空幽灵节点）**：
   - 普通图片/视频/音频素材用 `canvas.node.bind_asset` 绑定到同类型参考节点；
   - **主体卡（角色卡/场景卡/道具卡 `entity`）必须直接用 `asset.entity.upsert(placeOnCanvas=true, canvasId=..., expectedRevision=...)`**（新建卡片省略 `id` 与 `expectedVersion`；更新已有卡片才传 `id` 与正整数 `expectedVersion`）。
3. 调用 `model.catalog` 核对真实 `operations`（`replace_element`、`style_transfer`、`inpaint`、`reference_to_video`、`image_to_video`）、分辨率档位、最大参考图张数与单段参考视频时长上限（45s 档留 ≤44.8s，30s 档留 ≤29.8s，15s 档留 ≤14.8s 防临界拒单）。

## 2. 深度视听拆解（严禁盲拆/聋拆）

1. **客观检测与自动拆镜（桌面版免费本地 FFmpeg）**：
   - 调用 `media.check(detectScenes=true)`（可选传 `expectedVersion`；默认切镜阈值 `sceneThreshold: 0.15`，最低可调至 **`0.05`**——数值越小越敏感，快切漏切可调 `0.08–0.12`，误切多调 `0.25–0.30`；仅返回切点时间 `sceneCutsMs`、静音/黑场区间与响度，不抽帧）。
   - 对多镜原片优先调用 **`canvas.video.split_shots`**（桌面版免费，默认 `sceneThreshold: 0.15`、`minShotMs: 1500`、`maxShots: 12`；快切爆款可传 `sceneThreshold: 0.08–0.12, minShotMs: 400, maxShots: 40`，最低 `minShotMs: 300ms`、最高 `maxShots: 60` 镜；自动过滤闪白/纯黑假切点、按清晰度挑选每镜代表帧，并在节点元数据记录 `sourceDurationMs` 供时间线毫秒卡拍裁剪；网页版请传 `createKeyframes: false, extractEndFrames: false`）。高速动作镜发糊时可指定清晰时间戳用 `canvas.video.extract_frames` 补抽；去硬字幕/水印用 `canvas.video.smart_erase`（先 `estimateOnly: true` 询价）。
2. **结构化视听拆解卡 `media.analyze_facts`（调用多模态模型，会产生模型费用）**：
   - 支持最长 **180 秒**（超 180 秒请按幕分段），自动限并发解析并对齐跨段角色 ID，产出景别、`cameraAngle`（机位仰俯角与焦段）、`blocking`（左右站位防越轴）、`startPose`/`endPose`（起落幅姿态）与 `dialogue`（桌面端若启用本地免费 Whisper 会自动对齐逐字台词时间戳，且只覆盖已分析区间）。
   - **做 H3 `I2VA` / 首尾帧逐镜重绘、自动编译 `Ref2VA` 提示词或自动回填分镜表时必须运行此步**；手写 `Ref2VA` 6 字段可跳过以省去分析费。
3. **逐字台词与真听原声**：
   - `media.transcribe`（桌面版默认本地免费 Whisper）提取带时间码台词。
   - 若 `media.review(mode="video")` 未读到内嵌音轨，补调 `media.review(mode="audio")` 听 WAV 音轨；**未听过音轨前严禁断言「原片无台词」**。
   - 目标语种 ≠ 原片人声语种，或新角色性别/年龄/声线明显不匹配，且要把原片视频喂给 `happywan*` / `seedance-*` / `minimax-h3-beeftv` 时，必须先用桌面版免费 `canvas.video.separate_audio` 拆出无声视频（网页版改走云端 `seed-audio-1.5-stem-separation`）。保留原打斗/环境音效只换人声时，先用 `seed-audio-1.5-stem-separation` 剥出独立 SFX 轨再在时间线叠回。
4. **≤45 秒多模型选型速查**（实时价格与开关以下单前 `model.catalog` / `generation.estimate` 为准；**`>45s` 长剧跨段衔接仍待实测**）：

| 场景定位 | 推荐模型与档位 | 参考能力、声音与限制 | 选型要点 |
| --- | --- | --- | --- |
| **≤45s 高保真逐镜复刻首选（防尾段回漏）** | `happywan` `720p` 单条整段直出（`reference_to_video` / `style_transfer`） | 支持参考视频 ≤44.8s；默认带声（换语种/性别须先拆音） | 上下文连贯、尾段不易漏回原片背景；代价是 **45s 单条排队+渲染约 1–2 小时**。要 `1080p`+ 建议先 `720p` 再 2× 超分 |
| **极速高清 / 强跟拍主力** | `seedance-2.5-flash` `1080p` | 支持参考视频 ≤29.8s；**默认静音，需显式 `generateAudio: "true"`**；无原生 `draft_to_final` | ≤45s 拆 2–3 段并行几分钟出片、锐度扎实；重点复核中后段道具与背景细节 |
| **超低价 45s 复刻首选（免首帧重绘）** | `minimax-h3-beeftv` `768p` 官方 **`Ref2VA` 分段（参考 `≤14.8s`/段）** | 支持参考视频 ≤14.8s + 多图/多音锚点（最多 9 图）；`480p`（约 ¥0.05/s）/ `768p`（约 ¥0.08/s）/ `1080p`（约 ¥0.30/s）；`generateAudio` 默认 `"true"` | *Charge* 45s 同轮盲测 **`85/100`**（仅 **`¥3.60`**，并行约 10 分钟，**高于旧 4 段 `75/100` 与未串联 18 镜 `66/100`**）。`≤44.4s` 切 3 段、`44.5–45.3s` 均分 4 段或裁尾到 `≤44.4s`；宽银幕/竖屏**必显式传 `size`**；用官方 `ref-en.txt` 6 字段 + `non_diegetic_music: N/A` |
| **精细控构图 / 纯室内光影锁死** | `minimax-h3-beeftv` `768p` **母图串联节拍分组 `I2VA`**（6–10 拍） | 生成 `seconds: 5–15`（参考视频仍限 `≤14.8s`）；**`5s` 档传 `adaptive` 可能变 `16:9`，须显式传 `size: "21:9"` / `"9:16"`** | *Charge* 45s 同轮盲测 **`77/100`**（**`¥4.06`**，室内基线零昼夜翻转）；需走「开拍视频前 · 首帧总览门禁」与约 0.1 秒声音交叉淡化 |
| **时效优先的拆段参考方案** | `happywan` `720p` 拆 2–3 段并行 | 支持参考视频 ≤44.8s；默认带声 | 并行耗时约单条 45s 的 1/5，但后段易丢世界观上下文出现原片特征回漏 |
| **借创意重拍 / 高定首尾帧桥接（FL2V）** | `kling-4.5-preview` `1080p` | **仅支持图文/首尾帧（`maxVideos: 0`）**；原生声音常开；14 天内支持原生 `draft_to_final` | 画面锐度与音效爆发力强；严禁传入参考视频，不会直接跟原片快切 |

- **跨画幅提醒**：改拍比例（如 `16:9 → 9:16`）时，**务必显式传 `size: "9:16"`**（切勿照抄 `size: "adaptive"`）。

## 3. 主体卡四视图拆格与 H3 双路线复刻细则

1. **先出图 → 再拆格 → 最后建卡上画布**（全部放视频分组框外左侧，便于存为模板槽位）：
   - **主角卡（`category="character"`）**：多段转身/动作戏先用 `ai-drama-reference-art` 配 `gpt-image-2.6` / `gpt-image-2.5` 生成 **2×2 角色四视图** → 免费本地 `canvas.image.split_grid(rows=2, columns=2, trimBorderPx=12)` 拆出 4 张单视角图逐张目检 → 新建角色卡按位置写入 `representations`（左下 `primary` / 左上 `front` / 右上 `side` / 右下 `back`）。单镜换脸只需 1 张高清定妆照。
   - **场景卡（`category="environment"`）** / **对手群像卡（`category="character"`）** / **高频道具卡（`category="prop"`）**按需建齐（注意 H3 最多 9 张参考图，1 张四视图卡展开会占 4 张额度）。
   - **防误连禁忌**：严禁把未拆格的 2×2 / 3×3 宫格原图直接连给视频节点；严禁在「不喂原片重拍」时把原片子视频或原片关键帧直接连给**视频节点**。
2. **H3 双路线实操细则（`Ref2VA` 首选 / 母图串联 `I2VA` 精细控镜）**：
   - **A. `Ref2VA` 分段参考复刻（*Charge* 45s 实测 `85/100`, `¥3.60`）**：
     - 先用 `canvas.video.separate_audio` 拆出无声原片，再用时间线裁剪导出或助手本地 FFmpeg 切出 **`≤14.8s`** 参考片段（`≤44.4s` 切 3 段，`44.5–45.3s` 均分 4 段约 `11.25s` 或裁去首尾空镜至 `≤44.4s`）；
     - 挂 **主角卡 + 对手卡 + 核心道具卡 + 纯空景场景卡**（明确 **Fixed Landmarks** 与 **Lighting Baseline**）；
     - 提示词严格使用官方 `ref-en.txt` 6 字段（`subject_definitions` / `summary` / `retention_analysis` / `detailed_description` / `overall_soundscape` / `non_diegetic_music: N/A`）；**引用画布节点统一用 `@[node:id]`，不要混写错位的 `<Picture N>`**，提交前核对 `propose` 的 `referenceNodeIds` 顺序；
     - 宽银幕/竖屏显式传 `size: "21:9"` / `"9:16"`，`vquality: "768p"`（可先用第 1 段 `480p` 约 `¥0.75` 试水）、`generateAudio: "true"`；成品接缝加约 **0.1 秒声音交叉淡化**并统一音量（`-16 LUFS`）。
   - **B. 母图串联节拍分组 `I2VA`（*Charge* 45s 实测 `77/100`, `¥4.06`；对比旧 18 镜碎片未串联 `66/100`, `¥7.99`）**：
     - **步骤 1（拆镜与节拍合并）**：桌面版 `canvas.video.split_shots` 取清晰帧与 `sourceDurationMs`，按故事因果合并为 **6–10 个 5–8s 节拍**（勿拆成 18 个碎片导致光影断档）。
     - **步骤 2（拆解与编译）**：跑 `media.analyze_facts` 后调 `canvas.script.apply_facts(targetModel="minimax-h3-beeftv", preserveComposition=true, replacementSubject="<具体替换主体>")`。
     - **步骤 3（锁母图 + 串联重绘 + 版权误拦兜底）**：先出第 1 张母图首帧并目检定调；其余各拍连入 **`原片本拍帧（图 1）+ 母图首帧 + 纯空景场景卡 + 角色/对手卡`**（`Seedream 5.0 Pro` 宽银幕用 `1920x804` 避开最小像素限制）。若 `Seedream` 对 3D 卡通动物近景误拦版权审核，切 **`beeftv::nano-banana-3`**（`1344x756`，最多 14 张参考）或 **`beeftv::hy-image-v3`**（`1280x720`，最多 3 张参考，注意两者均为 `16:9` 近似比例）并继续挂母图锚点。
     - **步骤 4（开拍视频前 · 首帧总览门禁 + H3 官方 `base-en.txt` 出片）**：把全部重绘首帧拼成总览图确认**零昼夜反转、零原片旧主体或旧背景残留**再跑视频。`seconds: "5"` 时 `size: "adaptive"` 可能返回 `16:9`，**宽银幕务必显式传 `size: "21:9"`**；生成时长支持 `5–15` 整数秒（仅参考视频限 `≤14.8s`）；多段拼片无配乐只写 **`non_diegetic_music: N/A`**（严禁写 `"no background music"` 反向诱发钢琴/BGM）；无对白镜在 `overall_soundscape` 末尾写 **`No human voices, no speech, no whispering, no dialogue.`**。
     - **步骤 5（三级漂移升级 + 声音淡化拼片）**：单镜漂移时依次①引用锚点重抽 1 次 → ②缩短至 `≤6s` → ③仅升级该单镜给 `seedance-2.5` / `happywan` 混排；最后按 `sourceDurationMs` 裁拍点并在接缝处加约 **0.1 秒声音交叉淡化**。

## 4. 试样验收、升清与音画互斥交付

1. **低成本试样**：先跑 1–2 个关键镜头确认构图、身份、声音与节奏；用 `media.overview`、`media.check` 与 `media.review(mode="video")`（未读到音轨补 `mode="audio"`）验收。
2. **动态比稿硬门槛**：必须对照原片视频逐段核对「分镜机位、切镜拍点与动作走位还原度」，严禁只看少量静态抽帧就打分排名，也不得让自由发挥慢镜仅靠“少穿帮”反超。
3. **保表演升清**：支持原生升清的模型（`seedance-2.5`、`kling-4.5-preview` 14 天内）优先走原生 `draft_to_final` 转 `1080p`；其余模型（`seedance-2.5-flash`、`happywan*`、`minimax-h3-beeftv`）走 `canvas.media.upscale` 2× 超分（另计费）或重配高档重抽。
4. **音画互斥与实测字幕**：另配独立 BGM 时，**非 H3 模型**视频提示词显式声明 `NO background music`（**MiniMax H3 用 `non_diegetic_music: N/A`**）；写入字幕轨前先对终片跑免费本地 `media.transcribe`（或 `media.review(mode="audio")`）取真实出声毫秒，严禁编造时间码；最后按 `beeftv-timeline-deliver` 渲染交付。

## 助手执行与话术附注

- `canvas.script.apply_facts`、`media.compile_facts` 与 `media.analyze_facts` 传 `preserveComposition: true` 且未指定 `outputMode` 时，后端会自动升级为 `frame_and_video` 双词输出；未传 `replacementSubject` 时不会强行删改原主体外貌。
- 对话回复普通用户时只用大白话说明结果、成本与下一步，不提及内部工具/字段名或路线代号。
