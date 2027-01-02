---
name: beeftv-h3-prompt
description: 使用 MiniMax H3（`minimax-h3-beeftv`）/ H3 Max 等音视频同出模型在 BeefTV 创作视频与做局部精修（`inpaint`/`replace_element`，支持 0–3 张参考图锁背景原声）时使用，指导官方 `base-en.txt` / `ref-en.txt` 英文结构化镜头提示词及 T2VA/I2VA/FL2VA/L2VA/Ref2VA/局部精修节点配法。不适合 Seedance、Wan 3.0、Kling 3.0 等其他视频模型或纯剪辑交付。
---

# BeefTV H3 音视频提示词与节点配法

本技能用于在 BeefTV 画布中调用 **MiniMax H3 BeefTV**（模型 ID：`minimax-h3-beeftv`）及 H3 系列音视频一体化视频模型时，写出可控、画面与声音同步、跨镜一致的镜头提示词，并把节点参数和连线配对。

## 1. 先核对当前模型目录能力与实时档位

动手配参数前，先调用 `model.catalog` 查看当前工作区实际启用的 H3 模型键、可选时长、分辨率、画幅和是否支持原生音频（`generateAudio`）及首尾帧/多图参考。不要凭记忆硬填不支持的时长或分辨率。

**官方与 BeefTV 实时参考**（具体以当前渠道 `model.catalog` 为准）：
- **时长与帧率**：官方单次生成 **4–15 秒、24fps**（BeefTV 官方渠道 `minimax-h3-beeftv` 普通生成开放 **5–15 秒**整数秒；`Ref2VA` 参考视频输入上限 `≤14.8` 秒，视频局部精修 `inpaint`/`replace_element` 源视频支持 **1–15 秒**含小数秒）。
- **分辨率与参考价**：`480p`（试样档，约 **¥0.05/秒**）、`768p`（**日常主力推荐档**，性价比与自然度优于同模型 `1080p`，约 **¥0.08/秒**）、`1080p`（约 **¥0.30/秒**）。如需高清成片，推荐先 `768p` 出片再按需做 2× AI 超分。
- **画幅陷阱（实测避坑）**：`minimax-h3-beeftv` 在 **`seconds: "5"`** 时即使传入 `size: "adaptive"` 也可能按 `16:9`（`1344×768`）出片，而 `6–15s` 会按 `21:9`（`1568×672` / `1536×672`）出片；复刻宽银幕 `21:9` / `2.39:1` 或竖屏 `9:16` 时，**务必显式传入目标 `size`（如 `"21:9"` 或 `"9:16"`），不要依赖 `"adaptive"`**。
- **声音开关**：商业版 `minimax-h3` 支持 `generateAudio` 切换 `"true"` / `"false"`；**自部署 `minimax-h3-beeftv` 在普通生成时默认始终开启原生配音，请保持 `"true"` 或省略（传 `"false"` 会被服务端拒绝且不扣费）**；自部署局部精修（`inpaint`/`replace_element`）默认原样保留源视频原声。
- **参考素材上限**：最多 **9 张参考图 + 3 段参考视频 + 3 段参考音频**（参考视频建议单段控制在不超 `14.8s` 上限内，各模态独立计数）。
- **引用语法与台词锁定**：在 BeefTV 画布中写节点引用时统一使用 **`@[node:id]`**（系统按 `referenceNodeIds` 顺序自动转为 `@图片N` / `@视频N` / `@音频N`，H3 网关再归一化为 `<Picture N>` / `<Video N>` / `<Audio N>`）；**切勿混写顺序错位的硬编码 `<Picture N>` 与 `@[node:id]`**。所有口播台词原语种逐字锁死在 **`<d>[Language] verbatim text</d>`** 内，禁止模型改写、省略或概括台词。

## 2. 提示词语言与官方结构化契约（对齐 `MiniMax-AI/MiniMax-H3`）

对 H3 系列模型，**画面、机位、动作、光线与声音设计优先用简洁具体的英文书写**；**角色口播对白与画面内需要显示的文字保持故事原语言**。H3 网关对已含 ≥2 个官方字段（`integrated_multimodal_description:`、`overall_soundscape:`、`non_diegetic_music:`、`subject_definitions:`）的提示词会**原样直通、不再二次扩写**（无需手动把 `promptExpansionMode` 改成 `disabled`）。

### A. 基础模式（T2VA / I2VA / FL2VA / L2VA — 官方 `base-en.txt` 3 字段）

1. **Part One 对齐声明**（仅 `I2VA` / `FL2VA` / `L2VA` 必填，必须位于**第 1 行且其前不得加 `[H3 Shot ...]` 等前缀**，`T2VA` 省略；其后空一行）：
   - `I2VA`：`For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.`
   - `FL2VA`：`How the reference pictures align with the target video — <Picture 1> (from [Shot 1]) aligns with the 0.00-second mark of the target video; <Picture 2> (from [Shot N]) aligns with the S.SS-second mark of the target video.`（`S.SS` 填实际生成时长两位小数，例如 `5` 秒填 `5.00`、`8` 秒填 `8.00`）
   - `L2VA`：`How the reference pictures align with the target video — <Picture 1> (from [Shot N]) aligns with the S.SS-second mark of the target video.`
2. **Part Two 三个核心字段（严格按序）**：
   - `integrated_multimodal_description: [Shot 1] ...`：`[Shot 1]` 不写时间戳（多镜后续切镜用 `[Shot 2] At MM:SS.mmm, the camera cuts to...`）。先定视觉风格、景别与光源基线，再自然融入**官方运镜词库**：`Push In / Pull Out`、`Zoom In / Zoom Out`、`Pan Left / Pan Right`、`Truck Left / Truck Right`、`Tilt Up / Tilt Down`、`Pedestal Up / Pedestal Down`、`Arc Shot`、`Tracking Shot`、`Static Shot`、`Shake Slightly / Shake Strongly`、`POV`、`Roll Clockwise / Roll Counterclockwise`。按每秒节拍（`0-2s`, `2-4s`, `4-6s`）写清**起势 → 核心动作 → 落点状态**及固定地标/光影基线衔接（Continuity Handoff）。
   - `overall_soundscape: ...`：1–4 句英文概括环境底噪与物理拟音，**严禁重复台词或出现乐器/配乐词汇**。
   - `non_diegetic_music: ...`：仅单条独立成片明确要配乐时写 1–3 句乐器/节奏/情绪；**多镜/多段拼片或不要配乐时必须只写 `N/A`**（严禁写 `no background music` / `N/A (no piano...)` 等「粉红大象」否定词，否则会反向诱发乱入钢琴声/BGM）。

### B. 全能参考模式（Ref2VA — 官方 `ref-en.txt` 6 字段）

> **模式分流（先看再写）**：如果你只想对一条 `≤15s` 视频做**局部擦除、改色换材质、按 1–3 张参考图替换单个物体/商品/车辆或移位，同时锁死未编辑背景与原声**，请**直接跳到第 3 节「局部精修 / 元素替换（`inpaint`/`replace_element`）」**，直接写大白话中文即可，**不要走下面的 6 字段英文 `Ref2VA`**（`Ref2VA` 会整片重绘背景与声音）。

依次包含 6 个字段：`subject_definitions:`、`summary:`（以 `[reference generation]` / `[video editing]` / `[video continuation]` 等官方标签开头）、`retention_analysis:`（画面用 `fully_preserved` / `partially_preserved` / `attribute_transfer` / `weak_reference`，音频用 `fully_copy` / `partially_copy` / `reference` / `weak_reference`）、`detailed_description:`、`overall_soundscape:`、`non_diegetic_music:`（无配乐只写 `N/A`；实测 `Ref2VA` 即使写 `N/A` 仍可能带出轻微氛围配乐）。

> **题材边界**：3D 动画与风格化动作片优先用 `Ref2VA`；**真人近景长对白且要彻底换人换景时，请改走 `I2VA` 母图串联重绘首帧**（实测直接喂真人原片给 `Ref2VA` 易在连续近景中段漏回原片演员人脸与房间光影）。

**可直接套用的 Ref2VA 无对白动作示例**（在画布提交时将 `<Video 1>` / `<Picture 1..N>` 按实际 `referenceNodeIds` 顺序替换为 `@[node:id]`）：

```text
subject_definitions:
<Subject 1> is the cloaked swordswoman in <Picture 1>, keeping her locked face, hair, and outfit.
<Video 1> is the muted source clip providing camera angles, cut timing, and blocking.
summary:
[video editing + reference generation] Replace the original protagonist in <Video 1> with <Subject 1> while preserving camera motion and cut rhythm.
retention_analysis:
<Subject 1>: fully_preserved.
<Video 1>: partially_preserved (camera motion and blocking preserved; original protagonist removed).
detailed_description:
Cinematic dark interior lit by red hanging lanterns, 24fps. [Shot 1] Follow <Video 1>'s framing as <Subject 1> lunges forward, grabs the glowing jade core, and dodges left. Lips remain closed; no words are spoken. No subtitles, no on-screen text, no watermark.
overall_soundscape:
Stone footsteps, cloak whoosh, heavy metallic clang, crisp electric crackle. No human voices, no speech, no whispering, no dialogue.
non_diegetic_music:
N/A
```

### C. 防胡言乱语与台词卫生红线（极其关键）

- **无对白镜头**：严禁编造说话人 `(S1)` 或 `<d>` 标签；在动作描述里明确写 `Lips remain closed; no words are spoken.`，并在 `overall_soundscape` 末尾固定加一句：`No human voices, no speech, no whispering, no dialogue.`。
- **有对白镜头**：仅给真正发声的角色分配 `(S1)` / `(S2)`（**多角色严禁全归给 `<Subject 1>`**），台词**原语种逐字锁死**在 `<d>[Language] verbatim text</d>` 内（例：`<Subject 1> (S1) says: <d>[Chinese] 天黑之前，所有人都不要离开这里。</d>`），语速匹配秒数（中文约 4–5 字/秒），句尾带标点，且不要把台词重复抄进 `overall_soundscape`。

### D. 跨镜空间一致性（MiniMax Design 方法论）

- **纯空景场景卡**：零人物场景锚点图，固定写出 **Fixed Landmarks（固定屏幕相对地标）** 与 **Lighting Baseline（统一光影基线）**，严禁跨镜乱切昼夜、室内外或主材质。
- **单镜漂移三级升级阶梯**：① 引用原锚点描述重抽 1 次 → ② 将单段缩短至 `≤6s` 拆成更稳的单节拍 → ③ 仅把顽固单镜升级给 `seedance-2.5` / `happywan` 混排交付，不要推翻整片重来。

## 3. 六种生成与编辑模式及高级参数在 BeefTV 中的配法

（模式名末尾的 `A` 代表 **Audio 音画同出**；例如 `I2VA` = 首帧图生音视频，即 `image_to_video` + 原生声音。）

| 模式 | 适用场景 | 画布连线与配置要点 |
| --- | --- | --- |
| **T2VA**（文生音视频） | 全新空镜、独立高潮原型试拍 | 不连参考图；设 `generateAudio: "true"`、`size`（如 `16:9` 或 `9:16`）、`seconds`、`vquality`（试样 `480p` / 主力 `768p`）。 |
| **I2VA**（首帧图生音视频） | 已有构图准确的首帧图（含「同机位重绘」新首帧），或从上镜尾帧顺接 | 连首帧图节点 → 视频节点，显式设 `videoStartFrameNodeId`；**宽银幕（`21:9`）、竖屏（`9:16`）或 `seconds: "5"` 务必显式传目标 `size`**（仅 `16:9` 或已验证 `≥6s` 时可尝试 `size: "adaptive"`）。提示词从首帧现有姿态直接开动，按官方 `base-en.txt` 3 字段书写。 |
| **FL2VA**（首尾帧桥接） | 两个已确认画面之间的可控过渡 | 连接两张图 → 视频节点，分别设 `videoStartFrameNodeId` 与 `videoEndFrameNodeId`。提示词重点写清**中段运动轨迹、速度变化与声音衔接**，不要在起止描述里推翻首帧或尾帧构图。 |
| **L2VA**（尾帧倒推） | 已知高潮镜开场帧，倒推前序铺垫镜头 | 连接目标尾帧图 → 视频节点，只设 `videoEndFrameNodeId`（不设 `videoStartFrameNodeId`）。提示词写清**主体与机位如何从铺垫状态自然抵达尾帧的准确站位、视线与光线**；若渠道不支持尾帧图生，先补开场图走 **FL2VA**。 |
| **Ref2VA**（全能参考生视频） | 复刻爆款参考视频、保持角色/道具跨镜一致但换机位构图，或挂参考音频锁音色 | 连接锚点图（及可选 `≤14.8s` 无声参考视频 / 5s 干净参考音频）→ 视频节点，按官方 **`ref-en.txt` 6 字段**书写；画布节点引用统一用 `@[node:id]`，不要混写错位 `<Picture N>`。 |
| **局部精修 / 元素替换**（`inpaint` / `replace_element`，H3 系列中自部署 `minimax-h3-beeftv` 独享，商业版 `minimax-h3` 不支持） | 对 1–15 秒既有视频（本地导入或任意模型生成均可）做**擦除物体、改色/换材质、纯文字或带 1–3 张参考图精准替换物体、移动位置**，同时锁死未编辑背景与原声 | **画布界面 3 步上手**：① 选中画布上任意 ≤15 秒视频节点，点顶部「二创 → 视频局部修改」或「元素替换」（自动建出已连线的新视频节点）；② 模型下拉框认准 **`MiniMax H3 BeefTV`**（`minimax-h3-beeftv`，勿选商业版 `MiniMax H3`；1080p 原片想保清晰度请手动把清晰度切到 `1080p`，默认 `768p`）。擦除/改色/移位只连这段原视频即可；要按图精准换商品/车辆/道具，直接把 **1–3 张普通图片节点**拖线连入该下游视频节点即可作为参考图（无需预先抠图、0 元加价；不要选「首帧/尾帧」、不要连音频或带配音的角色卡，且擦除/移位勿连参考图）；③ 直接写大白话中文（如把红车换成 `@` 选中的参考图，单图不写 `@` 也会自动绑定，无需英文或 3/6 字段模板），时长画幅自动跟原片、原声默认保留。**Agent 工具配法**：用 `canvas_nodes_configure` 设 `videoEditOperation: "inpaint"|"replace_element"`，连入原视频与 0–3 张普通图片节点并在提示词中用 `@[node:id]` 引用。**与 `happywan` / `seedance-2.5` 分工**：`≤15s` 局部锁背景保原声（仅按输出秒数计 1 次费，源视频与参考图 ¥0）首选 `minimax-h3-beeftv`；超 `15s` 长镜（`happywan` 最长 45s / `seedance-2.5` 最长 30s）、大幅动作换角或需全屏重算光影/窗外反光再升级 `happywan` / `seedance-2.5`。 |

**高级参数速查（新手默认留空即可）**：

| 参数 | 大白话含义 | 默认与建议 |
| --- | --- | --- |
| `promptExpansionMode` | 提示词自动扩写策略（`balanced` 均衡 / `quality` 高质量 / `fast` 快速 / `disabled` 关闭） | 默认留空由系统决定；已含 ≥2 个官方结构字段（`base-en.txt` 3 字段或 `ref-en.txt` 6 字段）时网关会自动直通，**无需手设 `disabled`** |
| `seed` | 随机种子整数（固定数字便于微调复现同一画面） | 默认随机；传 `null` 恢复随机 |
| `damageLevel` | 画面战损/做旧破损强度（`light` 轻 / `medium` 中 / `heavy` 重） | 仅战损特效题材按需使用，普通日常/口播留空 |
| `videoMiddleFrameTime` | 中间关键帧落在第几秒（配合中帧节点使用） | 仅使用三帧控制时填写 |

## 4. 八类风格速选锚点（对照官方 `MiniMax-H3/skills`）

定调时挑 1 套风格词放进 `integrated_multimodal_description`（或 `Ref2VA` 的 `detailed_description`）开头，不要混搭两套冲突画风：
- **电影实拍**：`35mm anamorphic film look, motivated practical lighting, subtle film grain, shallow DOF`（宽银幕电影变形质感、真实环境光源、微粒感与浅景深虚化）
- **竖屏短剧**：`9:16 vertical close-up framing, crisp skin texture, expressive eye light, clean room tone`（竖屏近景特写、清晰肤质与眼神光、干净室内底噪）
- **2D 日漫/国漫**：`2D cel-shaded anime cinematography, crisp linework, atmospheric rim light, hand-painted background`（赛璐珞动画勾线、轮廓逆光、手绘背景）
- **3D 风格化动画**：`stylized 3D animated feature lighting, soft subsurface scattering, playful expressive squash-and-stretch`（柔和透光皮肤材质、夸张弹性动画表演）
- **商业产品广告**：`high-speed commercial tabletop cinematography, controlled specular reflections, crisp foley macro sound`（高速桌面广告布光、干净高光反射与微距拟音）
- **自然/科技纪录**：`handheld documentary telephoto lens, natural ambient light, authentic location sound, zero studio gloss`（手持长焦纪实感、自然光、真实外景声）
- **暗黑奇幻/特效**：`chiaroscuro high-contrast lighting, volumetric mist, grounded physical VFX debris, sub-bass ambience`（强明暗对比、体积雾、写实碎屑特效与低频氛围）
- **MV/卡点视觉**：`rhythmic match-cut framing, kinetic camera tracking synced to percussion beat, bold color palette`（卡点节奏切镜、跟随鼓点的动态运镜与鲜明配色）

## 5. 避坑清单与用 H3 复刻快切爆款的优先级

- **动作与时间匹配**：不要在 5 秒镜头里安排多场换景或三段复杂动作，防止加速抽搐或跳帧。
- **景别视野与动作高度匹配**：单镜头 5 秒内所有核心动作必须落在同一机位视野里；跨空间高度的两段动作应给足全身景别或拆成两镜。
- **首帧图与提示词一致**：I2VA / FL2VA 模式下，首帧已存在的服装、道具和光线不要在提示词里改色改款式；只描述随时间发生的变化。
- **物理因果明确**：道具拿走、门打开、灯点亮后，明确写出结果状态，避免道具复制或穿模。
- **文字极简**：画面中确需出现招牌/贺卡文字时只保留短词并注明字体、材质与位置，避免长段密集文字。
- **生成后必须审片**：视频生成完成不等于音画合格，结合 `beeftv-media-review` 核对画面连贯性、对白口型与环境声是否自然。

**用 H3 复刻快切爆款的推荐优先级**（详见 `viral-video-clone`）：
1. **3D 动画 / 风格化动作片首选 · 官方 `Ref2VA` 分段参考复刻（免重绘首帧）**：先拆出无声原片并切成 **`≤14.8s` 片段**（`≤44.4s` 单场可点「处理 → 视频裁剪 → 分段 → `≤15s 等分`」：例如 `44.4s` 切 `3×14.8s` 按 `seconds: "15"`，更短的 `32s` 均分 `3×~10.67s` 按向上取整只需 `seconds: "11"`；`44.5–45.3s` 可裁剪首尾空镜到 `≤44.4s` 或均分 `4` 段防丢尾帧；**`>45s` 或跨场次/换装长片禁止盲目等分，须先拆镜再到「处理 → 视频裁剪 → 分段」手动按场次/换装边界切开，每段内部不横跨换场瞬间，单场超 `14.8s` 再细分，换幕时同步切换锚点卡**；切原片时尽量把切点放在台词说完后至少 `0.5s` 的停顿处，避免接缝截字），挂好主角/对手/道具/纯空景场景锚点卡（最多 9 图），按官方 **`ref-en.txt` 6 字段**直出（*Charge* 45s 实测 **`¥3.60` / `85/100`**，*Caminandes* 32s 实测 **`71` vs `52`**）。
2. **真人近景长对白换人换景首选 · 母图串联节拍分组 `I2VA`（精细控构图 / 锁死光影与新主角）**：直接喂真人近景原片给 `Ref2VA` 易在中段漏回原片演员与房间光影（*Tears of Steel* 23s 实测 **`I2VA 76` vs `Ref2VA 34`**）；应按故事因果合并成 **5–8s 一拍（以 30–45s 为例约 6–10 拍；25s 约 3–5 拍）**，先出第 1 张母图首帧定调，其余各拍连入「原片本拍帧（图 1）+ 母图首帧 + 锚点卡」重绘首帧，全部首帧过目检门禁后再按官方 **`base-en.txt` 3 字段**跑 `I2VA`（*Charge* 45s 实测 **`¥4.06` / `77/100`**）。
3. **兜底 · 碎片单镜重绘**：仅在需要极短补拍或局部返修时使用；实测把 45s 硬拆成 18 个互不串联的 2s 碎片重绘首帧不仅更贵（`¥7.99`），而且后半段易昼夜反转（仅 **`66/100`**）。
- **统一音频与拼片规则**：多段/多镜拼片时每段必写 `non_diegetic_music: N/A`（严禁写 `no background music`；实测 `Ref2VA` 写 `N/A` 仍可能带出轻微氛围配乐，如需完全无背景音乐的纯人声/音效，可在成片后新建音频节点选 `Seed Audio 1.5` 的「声音分离」单独拆开，另计费），无台词镜必写 `No human voices, no speech, no whispering, no dialogue.`；成品进多轨时间线点顶部工具栏「卡拍衔接」（自动加约 **0.1 秒声音淡入/淡出**），再在右下角「输出设置」开启「响度均衡」（多段会自动逐段拉齐音量再做总均衡），需要 BGM 或统一声线时在时间线另轨叠加。下单前先跑 `generation.estimate` 询价（可先用 `480p` 试跑第 1 段约 `¥0.75` 验收）。
