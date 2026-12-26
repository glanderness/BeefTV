---
name: viral-video-clone
description: 当用户提供一条参考爆款视频，需要按诉求分流三条复刻路线（路线 C 原片换角/换商品直出、路线 B 风格/动作迁移、路线 A 借壳重拍）并控制跨语种防串外语与 480p 试样交付时使用。不适合无参考片的原创短片（走 14811816970252）或单纯口播去气口剪辑（走 talking-head-auto-edit）。
---

# 爆款视频复刻工作流

> 提示：下文中带点号的名称（如 `asset.entity.upsert`、`canvas.image.split_grid`）是 BeefTV 助手内部自动调用的工具名；普通创作者直接用中文描述需求或点对应右键菜单即可，不必手敲参数。

爆款复刻采用 **弹性三层积木**：**用户当句意图永远优先于固定流程**。能用单块积木直接解决的，不强行走全套拆镜仪式；只需守住 **3 条物理护栏**（见第 3 节）。

- **第 1 层｜原子积木（按需单用）**：`media.analyze_facts`（一次看清听真原片，产出可复用视听事实 `MediaFactIR`，即「原片视听拆解卡」；并发分段时自动对齐跨段角色编号）→ `media.compile_facts`（零成本切换 HappyWan / Seedance 2.5 / 2.0 / 风格 DNA / 分镜表，无需重看视频）、`canvas.video.split_shots`（**桌面版**免费本地拆镜，默认切镜阈值 `0.15`——**数值越小越敏感**，自动过滤闪白/纯黑假切点并按清晰度挑选每镜代表帧；网页版暂不支持抽帧，须传 `createKeyframes: false, extractEndFrames: false`；可选 `extractEndFrames: true` 额外抽出原片每镜尾帧作参考节点，代表关键帧自动以 `role: "keyframe"` 绑定分镜行，尾帧只返回节点 ID 不混绑为首帧关键帧）、`canvas.script.apply_facts`（把 `MediaFactIR` 一键回填进分镜表，保留已有 `motion`/`keyframe` 绑定与手改内容）、`canvas.video.separate_audio`（**桌面版**免费拆出无声视频）、`canvas.media.upscale`（通用 AI 超分，另行计费）。
- **推荐 4 步人话顺序（借壳/长片拆解）**：① 先 `canvas.video.split_shots` 拆镜建表（桌面版可同时切子视频并抽清晰代表帧；网页版请传 `createKeyframes: false, extractEndFrames: false` 或改用桌面版完成抽帧与拆音）→ ② 再对原片跑 `media.analyze_facts`（**单次分析上限 ≤60s**；超过 60s 如 3 分钟短剧请先按 ≤60s 分段分析，跨段角色 ID 会自动对齐；实际**喂给视频模型生成**时按单段上限切分：`happywan` / `happywan-prime` ≤45s、`happywan-lite` 与 `seedance-2.5` 系列 ≤30s、15s 档模型如 `wan3.0-video` / `minimax-h3-beeftv` ≤**14.8s**）→ ③ 调 `canvas.script.apply_facts` 回填分镜表 → ④ 提示用户在分镜表列选择器勾选展开「景别 / 运镜 / 时间节拍 / 光影氛围 / 音效 / 接戏状态 / 负向约束」核对。
- **第 2 层｜三条复刻路线（按诉求选型）**：路线 C 直接换主角/商品（还原度最高）、路线 B 风格/动作迁移、路线 A 借壳重拍。
- **第 3 层｜可填空爆款分组模板（批量/长片复用）**：把跑通的多镜链路连同组外上游参考槽位存成模板（`canvas.group_template.manage`），下次只需替换 `[待替换]` 槽位即可整批重跑。

## 1. 先按诉求分流三条路线与主力模型

动手前先判断用户到底要复刻哪一层（必要时按镜头混用），并用 `media.overview` 与 `model.catalog` 核对原片时长、参考资产与可用模型操作：

| 路线 | 适用诉求 | 首选模型与配套写作技能 | 严禁反模式 |
| --- | --- | --- | --- |
| **路线 C｜短视频元素替换**（一期主力、还原度最高） | ≤45s 原片（常见 15–45s）直接换主角 / 换脸 / 换装 / 换商品 / 换道具，保留原片环境、群像、特效、运镜与切镜节奏 | 首选 `happywan` / `happywan-prime`（`replace_element`（元素替换）≤45s，配 `beeftv-happywan-prompt`；45s 单条排队+渲染实测可达约 1–2 小时，默认保留原片音轨，无声需先拆轨）与 `seedance-2.5-flash` / `seedance-2.5`（≤30s，`replace_element`，配 `beeftv-seedance25-prompt`，**需原生发声请显式传 `generateAudio: "true"`**）；≤14.8s 强口型可辅以 `wan3.0-video`；若用户尚未提供替换主体图，默认先用 `gpt-image-2.6` / `gpt-image-2.5` 生成定妆照再连线跑 `480p` 试样 | 严禁把路线 C 硬拆成一堆静态首帧 I2V（图生视频）重拍，也严禁给 `maxVideos: 0` 的纯图文模型（如 `kling-4.5-preview`，以 `model.catalog` 为准）硬喂参考视频 |
| **路线 B｜风格 / 动作迁移** | 保留原片动作编排、构图与剪辑节奏，换整体画风、换世界观或局部改戏 | 换画风/换世界观逐镜复刻首选 `style_transfer`（风格迁移）或带参考视频的 `reference_to_video`（全能参考）：`happywan` / `happywan-prime` ≤45s、`seedance-2.5-flash` / `seedance-2.5` ≤30s；原片超单段上限时先免费本地 `canvas.video.split_shots` 拆段（按目标模型上限切：45s / 30s / 15s 档 ≤**14.8s**） | 严禁超模型参考时长上限硬塞导致拒单 |
| **路线 A｜借壳重拍（不喂原片）** | **不喂原片视频**，只借节奏结构、情绪曲线换故事/换全新世界观，或 16:9 / 21:9 ↔ 9:16 跨画幅改拍 | 只复用原片时长结构、切镜密度、情绪曲线与空间三层压迫密度，**定稿视频不把原片整段喂给视频模型**（若你要 **≤45s 喂原片视频做 1:1 逐镜换世界观**，请走上方路线 B 的全能参考 `reference_to_video` / 风格迁移 `style_transfer`，不适用此禁令）。**跨画幅改拍无需锁死原片比例**：在 `reference_to_video` 模型中显式指定目标比例（如 `size: "9:16"`）即可原生重构竖屏构图无黑边（切勿照抄 `size: "adaptive"`，后者会跟随原片比例）。主力模型：**极速高清**首选 `seedance-2.5-flash`（`1080p` 几分钟出片、锐度与跟拍扎实，但中后段需复核道具与背景细节；`720p` 更省，最长 30s，需原生声必传 `generateAudio: "true"`）；**长镜头/跨画幅**可选 `happywan` / `happywan-prime`（最长 45s，改 `9:16` 请显式传 `size: "9:16"`）；**超低成本故事/氛围草稿**可选 `minimax-h3-beeftv`（`768p` 性价比极高，原生声常开，但**不会逐镜跟原片快切**；若借原片预演支持参考视频 ≤14.8s 且不另收参考视频时长费；正式成片建议再换主力模型出图重拍）；**借创意重拍 / 首尾帧桥接（FL2V）**可抽**新生成的目标风格首尾画面**交 `kling-4.5-preview`（`1080p` 空间透视与音效稳，但**不会逐镜跟原片快切**，严禁喂参考视频）。建卡顺序：**① 先出图**（多段全身/转身动作戏先调用 `ai-drama-reference-art` 配 `gpt-image-2.6` / `gpt-image-2.5` 生成 2×2 角色四视图）→ **② 免费拆格**（调 `canvas.image.split_grid` 切出 4 张单视角去白边）→ **③ 再建统一主体卡放上画布**（调 `asset.entity.upsert` 传入 `canvasId`、`expectedRevision`、`placeOnCanvas=true`，新建时不传 `id` / `expectedVersion`，按实际画面目检绑定：通常左上=`front`、右上=`side`、左下=`primary`、右下=`back`），同时建齐共享场景卡、共享对手/群像卡（及跨镜高频道具卡） | 严禁拆成互不认识的孤立首帧 I2V 拼接导致地形与群像跳变（即禁止单人空场地摆拍缩水）；**严禁把未拆格的 2×2 / 3×3 宫格原图直接连给 `image_to_video` 或 `reference_to_video` 视频节点**；路线 A 纯多图定稿严禁混连拆镜切出的原片子视频（路线 C 单镜换脸/元素替换只需 1 张高清定妆照，不必强做四视图） |

- **≤45 秒视频参考复刻实测规律（适用喂原片视频的 `reference_to_video` 全能参考 / `style_transfer` 风格迁移 / `replace_element` 元素替换；严格限定 ≤45s，`>45s` 长剧 / 多集长片的分段衔接与跨段一致性尚待实测，勿外推）**：
  - **强 1:1 逐镜复刻 + 降低尾段世界观回漏（首选）**：当原片 **≤45 秒** 且需要整片换世界观/强动作逐镜跟拍时，**优先用 `happywan` 单条整段直出（即不拆段，输出时长 = 原片时长，最长 45s；实测使用 `reference_to_video` 全能参考连入原片视频与主体锚点图）**。整条共享同一上下文可显著避免拆段后半段“失忆”漏回原片背景或特效的问题；但须提前提醒用户，45 秒单条云端排队加渲染耗时较长（**实测可达约 1–2 小时**），默认及本次实测档为 `720p`（`happywan` 虽有 `1080p` SDR 档但本轮 45s 未实测，直接选可能更慢更贵；如需 `1080p`+ 建议先 `720p` 再走 `canvas.media.upscale` 2× 超分，或先查 `generation.estimate`）。注意 `happywan-lite` 参考视频 ≤15s 且总时长 ≤30s，不可用于 40–45s 单条直出。
  - **追求几分钟极速出片或原生 `1080p` 锐度**：首选 **`seedance-2.5-flash` `1080p`**（≤30s 单段，或 ≤45s 拆 2–3 段并行，几分钟即可出片），同样能扎实跟住原片分镜，仅需重点复核中后段道具与背景细节。
  - **`happywan` 拆段并行取舍**：拆 2–3 段并行速度比单条 45s 快约 **5 倍**（费用相近），但后段易丢失前段世界观上下文出现原片特征回漏，仅在对时效敏感且后段世界观差异小时采用。
  - **区分「高保真复刻」与「借创意重拍 / 低成本草稿」**：`kling-4.5-preview`（无视频参考，仅首尾帧 FL2V）与 `minimax-h3-beeftv`（低价 `768p`）画面稳定且风格统一，但不会逐镜跟随原片快切动作，只适合**借创意重拍**或**超低成本故事/氛围草稿**，不可替代视频参考路线做逐镜爆款复刻。
  - **`>45 秒` 长剧 / 多集长片边界**：超出 45 秒仍需分段制作，跨段衔接与世界观锁死效果**待实测**，切勿直接套用上述 ≤45 秒单条直出结论。当前做如 3 分钟短剧时，建议先按场次/幕拆成多段，建好统一角色与场景主体卡锁形象，再逐段生成验收。

## 2. 按需看清听真原片（严禁盲拆/聋拆）

- **用户已明确只做单段替换且参考图齐全**：可直接进 `media.analyze_facts` 拿到 `MediaFactIR`，再用 `media.compile_facts` 编译提示词并直出 `480p` 试样，不必强行先出整套分镜表。
- **按路线选拆解入口（二选一，不必重复跑）**：
  - **路线 C（≤60 秒原片直接换角/比稿）**：优先一次调用 `media.analyze_facts`（本地 FFmpeg 切点测量 + 多模态 Omni 并发视听解析），拿到原片视听解析草稿 `MediaFactIR` 后可用零成本 `media.compile_facts` 即时切换 HappyWan / Seedance 2.5 / 2.0 / 风格 DNA / 分镜表而无需重看视频；需要核对局部时补跑一次免费 `media.transcribe` 与关键帧查看。
  - **路线 A / 路线 B（借节奏深度拆解）**：按 `references/clone-routes-detail.md` 跑免费 `media.check(detectScenes=true)`（读取切点时间 `sceneCutsMs`）+ `canvas.video.split_shots`（注意 `sourceStartMs` 填该段在原片中的起始毫秒，整片从 `0` 开始）+ `media.transcribe` + 分段 `media.review(mode="video"/"audio")`，摸清前 3 秒钩子、原语种台词与空间三层密度（仅需快速概览时也可先跑 `media.analyze_facts`，不必两套全跑）。**路线 A 拆出的原片子视频与关键帧仅用于参考节奏，严禁连给新世界观定稿生成节点**；未听过音轨前严禁断言「原片无台词」。
- **动钱前先对齐清单**：涉及多段生成或改动范围较大时，先向用户写明「保留 / 替换清单」与「参考素材职责映射表」，默认对齐原片完整时长与环境密度，不擅自缩水。

## 3. 只守这 3 条物理护栏

1. **无声参考护栏（防外语/错音色串声）**：当 **目标配音语种 ≠ 原片人声语种**，或 **新角色性别/年龄/声线与原片人声明显不匹配**，且选用 `happywan`、`happywan-prime`、`seedance-2.0-fast`、`seedance-2.0-mini`、`seedance-2.5`、`seedance-2.5-flash` 或 `minimax-h3-beeftv` 作参考视频输入时，**必须先调用免费本地 `canvas.video.separate_audio` 拆出无声视频节点再连入生成节点**（网页版暂无本地拆音，建议改用桌面版处理或改走 `seed-audio-1.5-stem-separation` 云端分离）。需要**保留原片打斗/环境音效只换人声（含男转女）**时，先用 `seed-audio-1.5-stem-separation` 剥出独立 SFX 音效轨，生成无声画面后在时间线叠回 SFX 与新配音（注：`seed-audio-1.5-video-translation` 默认保留原说话人音色，不适合男转女）。若经 `media.review(mode="audio")` 确认原片仅为**纯音效/纯环境声且无 BGM 无人声对白**，可按目标风格决定是否保留；若**含原片旧 BGM** 且准备另配新 BGM，须先剥轨避免撞音画互斥。仅同语种同角色换皮需保留原声/原口型，或用 `wan3.0-video` 单独做 ≤14.8s 跨语种改配时，才可直接连原视频。**路线 A 定稿不喂原片视频，通常无需先去声防串声**（但仍需听原声摸清台词节奏）。
2. **能力与时长上限护栏（防临界拒单）**：下单前核对 `model.catalog`，不给 `maxVideos: 0` 的纯图文模型（如 `kling-4.5-preview`）喂参考视频；**喂参考视频时**不超模型参考视频时长上限硬塞（**15s 档模型如 `wan3.0-video` / `minimax-h3-beeftv` 输入须 ≤14.8s**；更长视频先走免费本地 `canvas.video.split_shots` 分段），纯多图生成（路线 A）按目标模型输出时长上限分段即可。同时核对模型参考图上限（1 张四视图角色卡会展开成 4 张图，4 张卡可能凑到 10–12 张），避免展开后超限被截断。
3. **音画互斥与实测字幕时间轴护栏**：另配独立 BGM 时，视频提示词必须显式声明无配乐（英文词写 `NO background music`，中文词写 `无背景音乐（无BGM）`；已有完整原生配乐则不再叠第二条 BGM）；写入字幕轨前必须对成片做本地免费 `media.transcribe`（或 `media.review(mode="audio")`）取真实出声毫秒，若本机尚未配置本地转写服务，提示用户前往 **「设置 → 通用设置 → 高级选项 → 本地离线字幕服务」** 开启（仅桌面版），严禁编造字幕时间码。

## 4. 路线 C「4 句替换公式」（`replace_element` / `reference_to_video`）

1. **换谁 + 点名清原外貌**：写清「将 `@视频1` 中的原主角完整替换为 `@图片1` 的新主体」，重点清除原主角脸部五官、发型、身形与妆容；服饰与道具按目标图灵活处理（目标图换装则同步替换，保留同款穿搭则沿用原造型）。
2. **锁住环境与动效**：显式点名严格保留 `@视频1` 的地标建筑、前景/中景怪兽或群演数量与互动、特效、镜头轨迹、白闪转场与节奏。
3. **声音台词落点与配乐**：配合无声参考视频按秒段写明目标语种对白原句、情绪音效与配乐边界（另配独立 BGM 时写明 `NO background music`；如选用 **`seedance-2.5` 或 `seedance-2.5-flash`** 需原生发声，务必显式传 `generateAudio: "true"`——两者默认都关闭声音）。
4. **负向兜底**：明确写出不留原主角外貌、不把周围群像与场景替换为空地、画面零字幕零水印（`no subtitles, no captions, no on-screen text`）。

- **先听看真原片再动手（禁止预设占位空壳与内部黑话）**：如果用户还没传齐所需替换主角图，绝不提前在画布上建好填着“（等主角图就位后再写入...）”占位的扣费视频节点；应先征得同意/直接按要求出 1 张定妆锚点图，或者用普通创作者听得懂的大白话给出 2 个明晰选择。面向用户回复时严禁提及「路线 C」「4 句替换公式」「`replace_element`」或参数原名。

## 5. 可填空爆款分组模板（批量与长片复用）

- **保存模板前先打好分组、把要换的主角卡留在分组外面**：先把跑通的多镜视频节点框成一个分组（建节点时传 `groupTitle` 或画布框选右键「创建分组」），**需要日后替换的主角卡/场景卡/参考原片务必留在分组外面作为上游连线节点**（框进组里会被当成固定节点，不会变成待替换槽位）。
- 调用 `canvas.group_template.manage(action="save", canvasId=..., regionId=..., title=...)`（或在画布右键分组 →「存为分组模板」），系统会自动保留连入组内的 **组外上游参考槽位**（返回 `inputSlotCount` 待替换槽位数量；含普通参考图/原片，以及通过 `asset.entity.upsert(placeOnCanvas=true)` 放置的统一主体卡节点）。
- **跨项目复用 3 步**：① 调用 `canvas.group_template.manage(action="insert", canvasId=..., templateId=..., expectedRevision=...)`（或从模板库插入），分组左侧会自动生成 `[待替换]` 槽位节点并自动重连好组内引用（注：主体卡插入后当前落为通用占位节点，若标题不含“主角/角色/场景/商品/原片”等关键词，提示文案可能显示为「替换参考文本」）；② **为新主角另建一张新主体卡**（勿直接覆盖旧卡，以免污染旧项目），通过 `asset.entity.upsert(nodeId=<槽位节点ID>, placeOnCanvas=true, canvasId=..., expectedRevision=...)` 挂入槽位（单镜快测也可直接替换成 1 张高清定妆图）；③ **顺手检查并改写提示词里写死的旧主角外貌、性别、服饰、武器或台词**，避免新角色图和旧文字描述打架，再跑 `480p` 试样。

## 6. 480p 试样验收 → 升清成片（先分清草稿开关与两种升清路径）

- **常见模型草稿模式速查（以 `model.catalog` 为准）**：

| 模型 | 有无独立草稿开关 (`draft`) | 试样写法（`size` 与声音开关） | 过关后升清/出成片路径与计费 |
| --- | --- | --- | --- |
| `seedance-2.5` | **有**（`draft: "true"`） | `vquality: "480p"` + `draft: "true"`（**要声必传 `generateAudio: "true"`**；改竖屏传 `size: "9:16"`） | 原生 `draft_to_final`（带 `videoDraftTaskId`）或节点「转 1080P 成片」（两次计费，锁定原构图/表演；有效期以 `model.catalog` 为准）；也可走 `canvas.media.upscale`（2× 约 960p，另计费） |
| `seedance-2.5-flash` | **无** | 直接 `vquality: "480p"`（**要声必传 `generateAudio: "true"`**；改竖屏传 `size: "9:16"`） | **不支持原生 `draft_to_final`**；仅支持 `canvas.media.upscale`（2× 约 960p，另计费），或重配 `1080p` 重新生成（新画面，另计费） |
| `happywan` / `happywan-prime` | 以 `model.catalog` 为准（通常无） | 直接 `vquality: "480p"`（保持原比例才传 `size: "adaptive"`，**改竖屏必传 `size: "9:16"`**；默认带声，换语种/换性别先拆音；**45s 单条排队+渲染实测约 1–2 小时，试样建议先截 ≤15s**） | 优先 `canvas.media.upscale`（2× 超分：480p→960p / 720p→1440p，另计费）或重配高档重抽 |
| `minimax-h3-beeftv` | **无**（低价看节奏草稿） | `vquality: "768p"`（原生声音常开；仅 ≤14.8s） | **不支持原生 `draft_to_final`**；作预演看节奏/走位，正式 1080p 成片建议切 `seedance-2.5-flash` 重拍（新画面，另计费），或用 `canvas.media.upscale` 2× 超分（768p→1536p，另计费） |
| `kling-4.5-preview` | **无**（选 `480p` 即样片） | `vquality: "480p"`（原生声音常开；**严禁喂参考视频**） | 14 天内原生「转 1080P 成片」/`draft_to_final`（480p+1080p 两次计费，锁定原构图/表演） |

- **时长护栏**：`replace_element`/`style_transfer` 随原片时长操作在桌面界面会自动跟随源视频；调用 `canvas.node.configure` 时，按 `model.catalog` 填写**正整数秒**（如 `5`），小数秒请**向下取整**（勿因向上取整突破 14.8s/30s/45s 上限），不要盲目传负数 `-1`（仅 `kling-4.5-preview` 官渠与 `happywan-lite` 的 `edit` 模式支持 `-1` 智能时长，`happywan` / `happywan-prime`、腾讯 VOD 与 Seedance 2.5 系列均不支持）。
- **两个尾帧操作别混**：`extractEndFrames: true`（拆镜时）是从**原片**抽出每镜尾帧作参考图；`chainEndFrames: true`（`canvas.script.prepare` 准备多镜 I2V 草稿时）是把**下一镜首帧作为上一镜的目标尾帧**，让两镜首尾自然衔接。
- **试样与多镜草稿准备**：通过 `canvas.script.prepare` 可一次传入 `video.vquality`（如 `"480p"`）、`video.draft`（仅支持草稿模式的模型传 `"true"`）、`video.videoEditOperation`（如 `"reference_to_video"` / `"replace_element"` / `"style_transfer"`）与 `chainEndFrames: true`。
- 先跑关键 1 段的 **480p 试样**（15s 上限模型先拆镜截 ≤14.8s；`happywan` ≤45s、`seedance-2.5` ≤30s）；调用 `generation.estimate` 核对估价后直接调 `canvas.generation.submit` 生成（外部 MCP 在 `ask` 模式下先走 `canvas.generation.propose`）。
- **爆款复刻验收硬门槛**：验收或横向比稿时，必须对照原片视频逐段核对「分镜机位与剪辑节奏还原度」并设为硬门槛，严禁只看静态抽帧，也严禁放行未跟随原片分镜的自由发挥片靠“少穿帮”反超；支持直接看视频的工具或助手须亲自看完动态成片与音轨再下结论。
- 试样通过 `media.overview` / `media.check` / `media.review` 验收后，按上表选择原生 `draft_to_final` 或 `canvas.media.upscale`（2× 超分）保表演升清，有问题原地 `regenerate`；需要多镜拼接时用 `canvas.video.extract_frames` + `canvas.script.prepare` + `asset.entity.upsert` 保持跨镜一致。在支持全能多模态参考的 `reference_to_video` 节点上连入统一主体卡并用 `@[node:<主体卡节点ID>]` 引用时，后端会按模型参考图上限自动展开卡内多视角参考图并注入 `@角色N` / `@场景N` / `@道具N` 绑定说明（纯图文参考视频模型则退化为 `@图片N`）。
- 严格遵守第 3 节音画互斥与实测字幕护栏，最后走 `beeftv-timeline-deliver` 免费本地渲染成片、直接导出剪映 / CapCut 草稿或导出 FCPXML 工程包交付。

## 随包实操细则（按需用 `skill.file` 读取）

- `references/clone-routes-detail.md`：主体卡放上画布规范、路线 A/B 全套视听拆解与四卡（主角四视图拆格 + 场景 + 对手 + 道具）建表、480p 试样验收清单、音画互斥混音与实测字幕对齐细则。
