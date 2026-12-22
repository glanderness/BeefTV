---
name: viral-video-clone
description: 当用户提供一条参考爆款视频，需要按诉求分流三条复刻路线（路线 C 原片换角/换商品直出、路线 B 风格/动作迁移、路线 A 借壳重拍）并控制跨语种防串外语与 480p 试样交付时使用。不适合无参考片的原创短片（走 14811816970252）或单纯口播去气口剪辑（走 talking-head-auto-edit）。
---

# 爆款视频复刻工作流

本技能按产品当前分阶段落地节奏执行：**第一阶段（已全面上线）聚焦 15–45 秒短视频的「元素替换（换主角/换脸/换装/换商品）」与「风格迁移」**（超长多镜全自动整片复刻暂未上线；超过单段上限的长片需先本地拆镜分段处理），并严格区分 **三条复刻路线**，绝不把「保留原片只换主角/商品」错当成「从零拆镜重拍」。全流程遵循：**先定路线再拆解、选对模型与提示词技能（换人/换物 anchor 图首选 `gpt-image-2.6` / `gpt-image-2.5`）、跨语种必喂无声原片防串外语、4 句替换公式直出、先 480p 试样再升清**。

## 1. 先按诉求分流三条路线与主力模型

动手前先判断用户到底要复刻哪一层（必要时按镜头混用），并用 `media.overview` 与 `model.catalog` 核对原片时长、参考资产与可用模型操作：

| 路线 | 适用诉求 | 首选模型与配套写作技能 | 严禁反模式 |
| --- | --- | --- | --- |
| **路线 C｜短视频元素替换**（一期主力、还原度最高） | 15–45s 原片直接换主角 / 换脸 / 换装 / 换商品 / 换道具，保留原片环境、群像、特效、运镜与切镜节奏 | 首选 `happywan`（`replace_element` ≤45s，配 `beeftv-happywan-prompt`）与 `seedance-2.5-flash` / `seedance-2.5`（≤30s，`replace_element`，配 `beeftv-seedance25-prompt`）；≤15s 强口型可辅以 `wan3.0-video`；替换主体图默认先用 `gpt-image-2.6` / `gpt-image-2.5` 生成定妆照再连线跑 `480p` 试样 | 严禁把路线 C 硬拆成一堆静态首帧 I2V 重拍，也严禁给仅支持图文输入、不支持视频参考的模型（如 `kling-4.5-preview`）硬喂参考视频 |
| **路线 B｜风格 / 动作迁移** | 保留原片动作编排、构图与剪辑节奏，换整体画风或局部改戏 | 换画风首选 `style_transfer`（`happywan` 配 `beeftv-happywan-prompt` ≤45s / `seedance-2.5-flash` / `seedance-2.5` ≤30s）；原片超单段上限时先免费本地 `canvas.video.split_shots` 拆成 ≤14.8s 分段 | 严禁超模型参考时长上限硬塞导致拒单 |
| **路线 A｜借壳重拍** | 换世界观、换故事、换全新场景，或 16:9↔9:16 跨画幅改拍 | 只复用原片时长结构、切镜密度、情绪曲线与空间三层压迫密度，**不把原片整段喂给视频模型**；建「主角 + 共享场景 + 共享对手/群像」三卡走多图 `reference_to_video` 连续生成（高动态关键帧镜头可抽帧交 `kling-4.5-preview` 配 `beeftv-kling4-prompt`） | 严禁拆成互不认识的孤立首帧 I2V 拼接导致地形与群像跳变（即禁止单人空场地摆拍缩水） |

## 2. 看清听真原片再动手（严禁盲拆/聋拆）

- **≤60 秒原片（尤其路线 C）**：优先一次调用 `media.analyze_facts`（本地 FFmpeg 切点测量 + 多模态 Omni 并发视听解析），拿到 `MediaFactIR` 后可用零成本 `media.compile_facts` 即时切换 HappyWan / Seedance 2.5 / 2.0 / 风格 DNA / 分镜表而无需重看视频；需要核对局部时补跑一次免费 `media.transcribe` 与关键帧查看。
- **路线 A / 路线 B 深度拆解**：按 `references/clone-routes-detail.md` 跑免费 `media.check(detectScenes=true)`（读取 `sceneCutsMs`）+ `canvas.video.split_shots`（注意传 `sourceStartMs`）+ `media.transcribe` + 分段 `media.review(mode="video"/"audio")`，摸清前 3 秒钩子、原语种台词与空间三层密度；未听过音轨前严禁断言「原片无台词」。
- **动钱前先对齐清单**：向用户写明「保留 / 替换清单」与「参考素材职责映射表」，先建好主体/共享场景卡并校验，默认对齐原片完整时长与环境密度，不擅自缩水。

## 3. 跨语种无声参考铁律（根治外语串声）

- 当 **目标配音语种 ≠ 原片人声语种**，且选用 `happywan`、`seedance-2.0-fast`、`seedance-2.0-mini` 或 `seedance-2.5` 作参考视频输入时：**必须先调用免费本地 `canvas.video.separate_audio` 拆出无声视频节点再连入生成节点**；直接喂带外语原声的视频必然混入外语人声。
- 仅在同语种换皮需保留原声/原口型，或用 `wan3.0-video` 单独做 15s 跨语种改配时，才可直接连原视频。

## 4. 路线 C「4 句替换公式」（`replace_element` / `reference_to_video`）

1. **换谁 + 点名清原特征**：写清「将 `@视频1` 中的原主角完整替换为 `@图片1` 的新主体」，并逐项点名清除原主角发型、服饰、武器/配件，防融合残留。
2. **锁住环境与动效**：显式点名严格保留 `@视频1` 的地标建筑、前景/中景怪兽或群演数量与互动、特效、镜头轨迹、白闪转场与节奏。
3. **声音台词落点与配乐**：配合无声参考视频按秒段写明目标语种对白原句、情绪音效与配乐边界（另配独立 BGM 时写明 `NO background music`；如选用 `seedance-2.5` 需原生发声务必显式传 `generateAudio: "true"`）。
4. **负向兜底**：明确写出不留原主角外貌、不把周围群像与场景替换为空地、画面零字幕零水印（`no subtitles, no captions, no on-screen text`）。

- **先听看真原片再动手（禁止预设占位空壳与内部黑话）**：如果用户还没传齐所需替换主角图，绝不提前在画布上建好填着“（等主角图就位后再写入...）”占位的扣费视频节点；应先征得同意/直接按要求出 1 张定妆锚点图，或者用普通创作者听得懂的大白话直接给出 2 个明晰选择让用户点选。面向用户回复时严禁提及「路线 C」「4 句替换公式」「`replace_element`」或参数原名。

## 5. 480p 试样验收 → 保表演升清 → 实测字幕交付

- 先跑关键 1 段的 **480p 试样**（支持试样的模型也可与 `768p` 成片区分档位；`replace_element` 配 `videoEditOperation: "replace_element"` 与 `size: "adaptive"`，时长沿用源视频正整数秒 `5 秒` 等，勿传负数 `seconds`；长片可先本地拆镜截前 14.8s 试样）；调用 `generation.estimate` 核对估价后直接调 `canvas.generation.submit` 生成（外部 MCP 在 `ask` 模式下先走 `canvas.generation.propose`）。
- 试样通过 `media.overview` / `media.check` / `media.review` 验收后，过关优先走 `canvas.media.upscale`（2× 升 1080p）原地保表演升清，有问题原地 `regenerate`；需要多镜拼接时用 `canvas.video.extract_frames` + `canvas.script.prepare` + `asset.entity.upsert` 保持跨镜一致。
- 严格遵守音画互斥（不双 BGM 打架），先做一次本地免费 `media.transcribe` 按真实出声毫秒对齐字幕时间戳，最后走 `beeftv-timeline-deliver` 免费本地渲染成片与工程交付。

## 随包实操细则（按需用 `skill.file` 读取）

- `references/clone-routes-detail.md`：主体卡放上画布规范、路线 A/B 全套视听拆解与共享三卡建表、480p 试样验收清单、音画互斥混音与实测字幕对齐细则。
