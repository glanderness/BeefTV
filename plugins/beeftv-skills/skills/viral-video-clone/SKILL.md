---
name: viral-video-clone
description: 当用户提供一条参考爆款视频，需要按诉求分流三条复刻路线（路线 C 原片换角/换商品直出、路线 B 风格/动作迁移、路线 A 借壳重拍）并控制跨语种防串外语与 480p 试样交付时使用。不适合无参考片的原创短片（走 14811816970252）或单纯口播去气口剪辑（走 talking-head-auto-edit）。
---

# 爆款视频复刻工作流

爆款复刻采用 **弹性三层积木**：**用户当句意图永远优先于固定流程**。能用单块积木直接解决的，不强行走全套拆镜仪式；只需守住 **3 条物理护栏**（见第 3 节）。

- **第 1 层｜原子积木（按需单用）**：`media.analyze_facts`（一次看清听真原片）→ `media.compile_facts`（零成本切换 HappyWan / Seedance 2.5 / 2.0 / 风格 DNA / 分镜表，无需重看视频）、`canvas.video.split_shots`（本地免费拆镜）、`canvas.video.separate_audio`（本地免费拆出无声视频）、`canvas.media.upscale`（过关试样保表演升清）。
- **第 2 层｜三条复刻路线（按诉求选型）**：路线 C 直接换主角/商品（还原度最高）、路线 B 风格/动作迁移、路线 A 借壳重拍。
- **第 3 层｜可填空爆款分组模板（批量/长片复用）**：把跑通的多镜链路连同组外上游参考槽位存成模板（`canvas.group_template.manage`），下次只需替换 `[待替换]` 槽位即可整批重跑。

## 1. 先按诉求分流三条路线与主力模型

动手前先判断用户到底要复刻哪一层（必要时按镜头混用），并用 `media.overview` 与 `model.catalog` 核对原片时长、参考资产与可用模型操作：

| 路线 | 适用诉求 | 首选模型与配套写作技能 | 严禁反模式 |
| --- | --- | --- | --- |
| **路线 C｜短视频元素替换**（一期主力、还原度最高） | 15–45s 原片直接换主角 / 换脸 / 换装 / 换商品 / 换道具，保留原片环境、群像、特效、运镜与切镜节奏 | 首选 `happywan`（`replace_element` ≤45s，配 `beeftv-happywan-prompt`）与 `seedance-2.5-flash` / `seedance-2.5`（≤30s，`replace_element`，配 `beeftv-seedance25-prompt`）；≤15s 强口型可辅以 `wan3.0-video`；替换主体图默认先用 `gpt-image-2.6` / `gpt-image-2.5` 生成定妆照再连线跑 `480p` 试样 | 严禁把路线 C 硬拆成一堆静态首帧 I2V 重拍，也严禁给仅支持图文输入、不支持视频参考的模型（如 `kling-4.5-preview`）硬喂参考视频 |
| **路线 B｜风格 / 动作迁移** | 保留原片动作编排、构图与剪辑节奏，换整体画风或局部改戏 | 换画风首选 `style_transfer`（`happywan` 配 `beeftv-happywan-prompt` ≤45s / `seedance-2.5-flash` / `seedance-2.5` ≤30s）；原片超单段上限时先免费本地 `canvas.video.split_shots` 拆成 ≤14.8s 分段 | 严禁超模型参考时长上限硬塞导致拒单 |
| **路线 A｜借壳重拍** | 换世界观、换故事、换全新场景，或 16:9↔9:16 跨画幅改拍 | 只复用原片时长结构、切镜密度、情绪曲线与空间三层压迫密度，**不把原片整段喂给视频模型**；先用 `asset.entity.upsert(placeOnCanvas=true)` 建「主角角色卡 + 共享场景卡 + 共享对手/群像卡」统一主体卡（跨镜反复出现的核心道具单独建道具卡）。多段全身或转身动作戏优先 `skill_load("ai-drama-reference-art")`（`gpt-image-2.6` / `gpt-image-2.5`）出 2×2 角色四视图，再调免费本地 `canvas.image.split_grid` 拆格去白边后将 4 张单视角存入角色卡（`representations`: `primary` / `front` / `side` / `back`），连入多图 `reference_to_video` 连续生成（高动态关键帧镜头可抽帧交 `kling-4.5-preview` 配 `beeftv-kling4-prompt`） | 严禁拆成互不认识的孤立首帧 I2V 拼接导致地形与群像跳变（即禁止单人空场地摆拍缩水）；**严禁把未拆格的 2×2 / 3×3 宫格原图直接连给单图首帧 `image_to_video` 视频节点**（路线 C 单镜换脸/元素替换只需 1 张高清定妆照，不必强做四视图） |

## 2. 按需看清听真原片（严禁盲拆/聋拆）

- **用户已明确只做单段替换且参考图齐全**：可直接进 `media.analyze_facts` 拿到 `MediaFactIR`，再用 `media.compile_facts` 编译提示词并直出 `480p` 试样，不必强行先出整套分镜表。
- **≤60 秒原片（尤其路线 C / 需多模型比稿）**：优先一次调用 `media.analyze_facts`（本地 FFmpeg 切点测量 + 多模态 Omni 并发视听解析），拿到 `MediaFactIR` 后可用零成本 `media.compile_facts` 即时切换 HappyWan / Seedance 2.5 / 2.0 / 风格 DNA / 分镜表而无需重看视频；需要核对局部时补跑一次免费 `media.transcribe` 与关键帧查看。
- **路线 A / 路线 B 深度拆解**：按 `references/clone-routes-detail.md` 跑免费 `media.check(detectScenes=true)`（读取 `sceneCutsMs`）+ `canvas.video.split_shots`（注意传 `sourceStartMs`）+ `media.transcribe` + 分段 `media.review(mode="video"/"audio")`，摸清前 3 秒钩子、原语种台词与空间三层密度；未听过音轨前严禁断言「原片无台词」。
- **动钱前先对齐清单**：涉及多段生成或改动范围较大时，先向用户写明「保留 / 替换清单」与「参考素材职责映射表」，默认对齐原片完整时长与环境密度，不擅自缩水。

## 3. 只守这 3 条物理护栏

1. **跨语种无声参考护栏（防外语串声）**：当 **目标配音语种 ≠ 原片人声语种**，且选用 `happywan`、`seedance-2.0-fast`、`seedance-2.0-mini`、`seedance-2.5` 或 `seedance-2.5-flash` 作参考视频输入时，**必须先调用免费本地 `canvas.video.separate_audio` 拆出无声视频节点再连入生成节点**；仅同语种换皮需保留原声/原口型，或用 `wan3.0-video` 单独做 15s 跨语种改配时，才可直接连原视频。
2. **能力与时长上限护栏（防临界拒单）**：下单前核对 `model.catalog`，不给纯图文模型（如 `kling-4.5-preview`）喂参考视频，不超模型参考视频时长上限硬塞（15s 模型输入须 ≤14.8s；更长视频先走免费本地 `canvas.video.split_shots` 分段）。
3. **音画互斥与实测字幕时间轴护栏**：另配独立 BGM 时，视频提示词必须显式声明 `NO background music`（已有完整原生配乐则不再叠第二条 BGM）；写入字幕轨前必须对成片做本地免费 `media.transcribe`（或 `media.review(mode="audio")`）取真实出声毫秒，若本机尚未配置本地转写服务，提示用户前往「设置」开启/配置，严禁编造字幕时间码。

## 4. 路线 C「4 句替换公式」（`replace_element` / `reference_to_video`）

1. **换谁 + 点名清原外貌**：写清「将 `@视频1` 中的原主角完整替换为 `@图片1` 的新主体」，重点清除原主角脸部五官、发型、身形与妆容；服饰与道具按目标图灵活处理（目标图换装则同步替换，保留同款穿搭则沿用原造型）。
2. **锁住环境与动效**：显式点名严格保留 `@视频1` 的地标建筑、前景/中景怪兽或群演数量与互动、特效、镜头轨迹、白闪转场与节奏。
3. **声音台词落点与配乐**：配合无声参考视频按秒段写明目标语种对白原句、情绪音效与配乐边界（另配独立 BGM 时写明 `NO background music`；如选用 `seedance-2.5` 需原生发声务必显式传 `generateAudio: "true"`）。
4. **负向兜底**：明确写出不留原主角外貌、不把周围群像与场景替换为空地、画面零字幕零水印（`no subtitles, no captions, no on-screen text`）。

- **先听看真原片再动手（禁止预设占位空壳与内部黑话）**：如果用户还没传齐所需替换主角图，绝不提前在画布上建好填着“（等主角图就位后再写入...）”占位的扣费视频节点；应先征得同意/直接按要求出 1 张定妆锚点图，或者用普通创作者听得懂的大白话给出 2 个明晰选择。面向用户回复时严禁提及「路线 C」「4 句替换公式」「`replace_element`」或参数原名。

## 5. 可填空爆款分组模板（批量与长片复用）

- 跑通一套多镜复刻分组后，调用 `canvas.group_template.manage(action="save", ...)`（或在画布右键分组 →「存为分组模板」），系统会自动保留连入组内的 **组外上游参考槽位**（含普通参考图/原片，以及通过 `asset.entity.upsert(placeOnCanvas=true)` 放置的统一主体卡节点——角色卡/场景卡/道具卡，返回 `inputSlotCount`）。
- 跨项目复用时调用 `canvas.group_template.manage(action="insert", ...)`（或从模板库插入），画布会在分组左侧自动生成干净的 `[待替换]` 槽位节点并连好全部引用线，只需替换槽位素材即可整批复用提示词与模型参数。

## 6. 480p 试样验收 → 保表演升清 → 交付

- 先跑关键 1 段的 **480p 试样**（`replace_element` 配 `videoEditOperation: "replace_element"` 与 `size: "adaptive"`，时长沿用源视频正整数秒 `5 秒` 等，勿传负数 `seconds`；长片可先本地拆镜截前 14.8s 试样）；调用 `generation.estimate` 核对估价后直接调 `canvas.generation.submit` 生成（外部 MCP 在 `ask` 模式下先走 `canvas.generation.propose`）。
- 试样通过 `media.overview` / `media.check` / `media.review` 验收后，过关优先走 `canvas.media.upscale`（2× 升 1080p）原地保表演升清，有问题原地 `regenerate`；需要多镜拼接时用 `canvas.video.extract_frames` + `canvas.script.prepare` + `asset.entity.upsert` 保持跨镜一致。在多图 `reference_to_video` 节点上连入统一主体卡并用 `@[node:<主体卡节点ID>]` 引用时，后端会自动展开卡内全部多视角参考图并注入 `@角色N` / `@场景N` / `@道具N` 绑定说明。
- 严格遵守第 3 节音画互斥与实测字幕护栏，最后走 `beeftv-timeline-deliver` 免费本地渲染成片、直接导出剪映 / CapCut 草稿或导出 FCPXML 工程包交付。

## 随包实操细则（按需用 `skill.file` 读取）

- `references/clone-routes-detail.md`：主体卡放上画布规范、路线 A/B 全套视听拆解与共享三卡建表、480p 试样验收清单、音画互斥混音与实测字幕对齐细则。
