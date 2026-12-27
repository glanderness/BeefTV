---
name: beeftv-h3-prompt
description: 使用 MiniMax H3（`minimax-h3-beeftv`）/ H3 Max 等音视频同出模型在 BeefTV 创作视频时使用，指导英文结构化镜头提示词、原生音画同步及 T2VA/I2VA/FL2VA/L2VA/Ref2VA 节点配法。不适合 Seedance、Wan 3.0、Kling 3.0 等其他视频模型或纯剪辑交付。
---

# BeefTV H3 音视频提示词与节点配法

本技能用于在 BeefTV 画布中调用 **MiniMax H3 BeefTV**（模型 ID：`minimax-h3-beeftv`）及 H3 系列音视频一体化视频模型时，写出可控、画面与声音同步、跨镜一致的镜头提示词，并把节点参数和连线配对。

## 1. 先核对当前模型目录能力与实时档位

动手配参数前，先调用 `model.catalog` 查看当前工作区实际启用的 H3 模型键、可选时长、分辨率、画幅和是否支持原生音频（`generateAudio`）及首尾帧/多图参考。不要凭记忆硬填不支持的时长或分辨率。

**官方与 BeefTV 实时参考**（具体以当前渠道 `model.catalog` 为准）：
- **时长与帧率**：官方单次生成 **4–15 秒、24fps**（BeefTV 官方渠道 `minimax-h3-beeftv` 当前开放 **5–15 秒**整数秒；参考视频输入上限 **≤14.8 秒**，避免临界拒单）。
- **分辨率与参考价**：`480p`（试样档，约 **¥0.05/秒**）、`768p`（**日常主力推荐档**，性价比与自然度优于同模型 `1080p`，约 **¥0.08/秒**）、`1080p`（约 **¥0.30/秒**）。如需高清成片，推荐先 `768p` 出片再按需做 2× AI 超分。
- **声音开关**：`generateAudio` 支持 `"true"`（默认开启，音画同出）或 `"false"`（静音）；注意工具参数里需传**字符串** `"true"` / `"false"`。
- **参考素材上限**：最多 **9 张参考图 + 3 段参考视频 + 3 段参考音频**（参考视频建议单段及总计均控制在不超 `14.8s` 上限内，各模态独立计数）。
- **台词原样锁定**：所有口播台词放在引号内保持原文，**禁止模型改写、省略或概括台词**。

## 2. 提示词语言与结构规则

对 H3 系列模型，**画面、机位、动作、光线与声音设计优先用简洁具体的英文书写**；**角色口播对白与画面内需要显示的文字保持故事原语言**（例如中文对白写在引号内并标明说话人、语气与节奏）。

推荐按以下 5 段紧凑组织单条视频提示词（总长控制在 80–180 英文词，避免空泛形容词堆砌）：

1. **Shot & Camera（景别与运镜）**：明确单一主导机位与运动方式（如 `Medium close-up, slow dolly-in at eye level` 或 `Static locked-off wide shot`），避免在同一条 5 秒镜头里同时塞入推、拉、摇、环绕。
2. **Subject & Staging（主体与初始状态）**：锁定角色外貌特征、服装、道具、朝向和空间位置；如连接了参考图节点，用 `@[node:id]` 指代并在正文写明本镜的新动作起点与镜头角度。
3. **Action Beats（物理动作节拍）**：用可拍摄的动词写清楚「起势 → 核心动作 → 落点状态」。**4–7 秒**镜头只安排 **1 个主动作节拍**；**8–15 秒**镜头最多 **2 个连续因果节拍**，写清动作结束后主体停在什么姿态。
4. **Lighting, Texture & Atmosphere（光影与质感）**：交代光源方向、色温、景深和环境微动（如 `warm golden fireplace rim light, shallow depth of field, soft drifting dust motes`），代替 `masterpiece, 8k, hyper-realistic, stunning` 这类无效堆词。
5. **Audio & Music（原生声音设计）**：开启 `generateAudio: "true"` 时，把声音分三层写清：
   - **Dialogue（对白）**：标注说话人、原语言台词与情绪节奏（如 `A cheerful young voice whispers in Mandarin: "圣诞快乐，小咪！"`），语速与镜头秒数匹配（中文约 4–5 字/秒，留出起止气口）。
   - **Foley & Ambience（拟音与环境声）**：与画面动作逐一对应的物理声响（脚步、纸张摩擦、铃铛轻响、壁炉柴火噼啪声）。
   - **Score（配乐）**：简述乐器与情绪（如 `gentle celesta and plucked acoustic strings`）；**多镜拼接或另配统一 BGM 时，每镜必须显式写 `no background music, natural room tone only`**，防止每切一镜就换一段配乐。

## 3. 五种生成模式与高级参数在 BeefTV 中的配法

（模式名末尾的 `A` 代表 **Audio 音画同出**；例如 `I2VA` = 首帧图生音视频，即 `image_to_video` + 原生声音。）

| 模式 | 适用场景 | 画布连线与配置要点 |
| --- | --- | --- |
| **T2VA**（文生音视频） | 全新空镜、独立高潮原型试拍 | 不连参考图；设 `generateAudio: "true"`、`size`（如 `16:9` 或 `9:16`）、`seconds`、`vquality`（试样 `480p` / 主力 `768p`）。 |
| **I2VA**（首帧图生音视频） | 已有构图准确的首帧图（含「同机位重绘」新首帧），或从上镜尾帧顺接 | 连首帧图节点 → 视频节点，显式设 `videoStartFrameNodeId`；若目录支持自适应画幅，设 `size: "adaptive"` 紧贴首帧比例。提示词**从首帧画面里的现有姿态直接开动**，不重写与首帧矛盾的站位。**注意**：想跨多镜锁定统一角色声线时，推荐在后期时间线统一叠配音，或改用支持挂参考音频的 **Ref2VA** 模式。 |
| **FL2VA**（首尾帧桥接） | 两个已确认画面之间的可控过渡 | 连接两张图 → 视频节点，分别设 `videoStartFrameNodeId` 与 `videoEndFrameNodeId`。提示词重点写清**中段运动轨迹、速度变化与声音衔接**，不要在起止描述里推翻首帧或尾帧构图。 |
| **L2VA**（尾帧倒推） | 已知高潮镜开场帧，倒推前序铺垫镜头 | 连接目标尾帧图 → 视频节点，只设 `videoEndFrameNodeId`（不设 `videoStartFrameNodeId`）。提示词写清**主体与机位如何从铺垫状态自然抵达尾帧的准确站位、视线与光线**；通过 `model.catalog` 查看当前渠道是否支持尾帧图生，不支持则先补开场图走 **FL2VA**。 |
| **Ref2VA**（主体参考生视频） | 保持同一角色/道具跨镜一致但换机位构图，或需要挂参考音频锁音色 | 连接角色/场景参考图（及可选 5 秒干净参考音频）→ 视频节点，依次写清 **Reference Mapping（`@[node:id]` 锁定谁的脸/装束/道具）+ Scene + Camera + Action + Audio**；不要把角色设定图当首帧构图锁定。 |

**高级参数速查（新手默认留空即可）**：

| 参数 | 大白话含义 | 默认与建议 |
| --- | --- | --- |
| `promptExpansionMode` | 提示词自动扩写策略（`balanced` 均衡 / `quality` 高质量 / `fast` 快速 / `disabled` 关闭） | 默认留空由系统决定；自己已经写满五段精细词时可设 `disabled` 防乱改 |
| `seed` | 随机种子整数（固定数字便于微调复现同一画面） | 默认随机；传 `null` 恢复随机 |
| `damageLevel` | 画面战损/做旧破损强度（`light` 轻 / `medium` 中 / `heavy` 重） | 仅战损特效题材按需使用，普通日常/口播留空 |
| `videoMiddleFrameTime` | 中间关键帧落在第几秒（配合中帧节点使用） | 仅使用三帧控制时填写 |

## 4. 八类风格速选锚点（对照官方 `MiniMax-H3/skills`）

定调时挑 1 套风格词落进 Lighting & Texture，不要混搭两套冲突画风：
- **电影实拍**：`35mm anamorphic film look, motivated practical lighting, subtle film grain, shallow DOF`（宽银幕电影变形质感、真实环境光源、微粒感与浅景深虚化）
- **竖屏短剧**：`9:16 vertical close-up framing, crisp skin texture, expressive eye light, clean room tone`（竖屏近景特写、清晰肤质与眼神光、干净室内底噪）
- **2D 日漫/国漫**：`2D cel-shaded anime cinematography, crisp linework, atmospheric rim light, hand-painted background`（赛璐珞动画勾线、轮廓逆光、手绘背景）
- **3D 风格化动画**：`stylized 3D animated feature lighting, soft subsurface scattering, playful expressive squash-and-stretch`（柔和透光皮肤材质、夸张弹性动画表演）
- **商业产品广告**：`high-speed commercial tabletop cinematography, controlled specular reflections, crisp foley macro sound`（高速桌面广告布光、干净高光反射与微距拟音）
- **自然/科技纪录**：`handheld documentary telephoto lens, natural ambient light, authentic location sound, zero studio gloss`（手持长焦纪实感、自然光、真实外景声）
- **暗黑奇幻/特效**：`chiaroscuro high-contrast lighting, volumetric mist, grounded physical VFX debris, sub-bass ambience`（强明暗对比、体积雾、写实碎屑特效与低频氛围）
- **MV/卡点视觉**：`rhythmic match-cut framing, kinetic camera tracking synced to percussion beat, bold color palette`（卡点节奏切镜、跟随鼓点的动态运镜与鲜明配色）

## 5. 避坑清单与爆款复刻接法

- **动作与时间匹配**：不要在 5 秒镜头里安排多场换景或三段复杂动作，防止加速抽搐或跳帧。
- **景别视野与动作高度匹配**：单镜头 5 秒内所有核心动作必须落在同一机位视野里；跨空间高度的两段动作（如脚踩水坑 → 头顶撑伞）应给足全身景别或拆成两镜。
- **首帧图与提示词一致**：I2VA / FL2VA 模式下，首帧已存在的服装、道具和光线不要在提示词里改色改款式；只描述随时间发生的变化。
- **物理因果明确**：道具拿走、门打开、灯点亮后，明确写出结果状态，避免道具复制或穿模。
- **文字极简**：画面中确需出现招牌/贺卡文字时只保留短词并注明字体、材质与位置，避免长段密集文字。
- **生成后必须审片**：视频生成完成不等于音画合格，结合 `beeftv-media-review` 核对画面连贯性、对白口型与环境声是否自然。
- **用 H3 复刻快切爆款的标准接法（「同机位重绘首帧 → 逐镜 I2VA → 毫秒卡拍裁剪」）**：
  1. 不要把包含 5–7 个快切的 10–15 秒大段直接丢给 H3 自由发挥；先用桌面版免费拆镜把原片拆到真实单镜，拿到每镜原始毫秒时长 `sourceDurationMs`。
  2. 用「视频反推提示词」开启 **同机位重绘首帧**（调用工作区视频理解模型，会产生模型费用；单次 ≤180s），填好替换主角描述，按单镜生成**锁定原片角度/站位/起幅姿态**的首帧重绘词 + 英文五段式 H3 单镜词。
  3. **画图重绘**（允许把原片清晰关键帧连给**画图节点**如 `Seedream 5.0 Pro` / `GPT Image 2.6`，连同新主角/场景卡一起重绘成新世界观首帧；不要把原片关键帧直接连给视频节点）。
  4. **按真实时长设秒数跑 `I2VA`**：
     - 原片单镜 **≤5 秒**（如 `2.3s`）：设 `seconds: "5"`，提示词把核心动作/台词集中放在前 `2.3s` 并留稳态尾帧，生成后在时间线裁出最贴合的 `2.3s` 精华段；
     - 原片单镜 **5–14.8 秒**（如 `7s`）：直接设对应整数秒（小数**向下取整**为 5–14 整数秒，如 `7.8s → 7s`，短出零点几秒可在时间线微调衔接或按需多取 1 秒再裁）；
     - 原片单镜 **>14.8 秒**：先拆成两段再生成。
     - **音频防串**：多镜拼接时每镜务必写 `no background music`，防止切镜后 BGM 乱跳；需要统一 BGM 或统一角色配音时在时间线另轨叠加。
  5. **先询价再批量**：45s 快切拆出 15–20 镜时，`768p` 单镜 5s 约 `¥0.40/镜`（15–20 镜约 `¥6–8` + 重绘图费用），下单前先看 `generation.estimate` 核对总价与单条 HappyWan 直出的性价比。
