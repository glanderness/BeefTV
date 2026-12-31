---
name: beeftv-seed-audio-prompt
description: 当使用 Seed Audio 1.5（含全能音频、视频配音、音频分轨与 30 语种视频翻译配音）或 Mureka Music v9.5（歌曲混音/改词重唱、图/视频画面配乐、歌词生曲、纯音乐与提示词生曲）在 BeefTV 画布中生成对白、拟音、配乐、音轨分离或出海译配时使用。严格遵循官方契约：Seed Audio 写全逐字台词、@音频1–6 绑定音色、视频配音禁写 @视频；Mureka v9.5 单次仅 1 个互斥参考且 remix 必写 prompt。不适合普通视频画面生片或纯画布剪辑交付。
---

# BeefTV Seed Audio 1.5 音频与视频配音提示词

本技能用于指导在 BeefTV 画布中调用 `seed-audio-1.5` 及其专用模式（视频配音、音轨分离、视频翻译）时，写出严格符合官方契约、零废片的音频提示词与节点配置。

## 1. 先按任务选准模型入口并核对目录

动手前先查 `model.catalog` 确认工作区实际启用的模型键与参数上限，按任务对号入座：

| 任务目标 | BeefTV 模型入口与画布参数 | 核心输入 |
| --- | --- | --- |
| **文生/参考音生全能音频**（多角色广播剧、旁白+配乐+音效） | `seed-audio-1.5`（音频节点，`audioOperation: "synthesize"`，可选 `audioFormat` / `audioSampleRate`） | 提示词 + 最多 6 条参考音频 |
| **给已有视频配音/配拟音/配乐** | `seed-audio-1.5-video-dubbing`（音频节点，`audioOperation: "video_dubbing"`，可直接连入源视频节点） | 源视频节点 + 提示词（+ 可选参考音色） |
| **人声 / 伴奏 / 音效分轨** | `seed-audio-1.5-stem-separation`（音频节点，`audioOperation: "stem_separation"`，提示词默认留空即可，填了也会按实际识别到的音轨拆出；完成后画布会自动把所有音轨展开成带标签的独立音频节点，如人声、伴奏、音效等） | 1 个源音频节点（视频请先用 `canvas.video.separate_audio` 免费本地提取音轨） |
| **视频多语种译制配音**（当前开放 30 语种，以 `model.catalog` 为准） | `seed-audio-1.5-video-translation`（**视频节点**，配 `videoEditOperation: "video_translation"` + `videoTranslationTargetLanguage` 如 `"en"`/`"ja"`，可选 `videoTranslationDialogueEnhancement` 取 `off/low/medium/high`，及互斥的 `videoTranslationGlossaries` 或 `videoTranslationSubtitleText`（`.srt` 字幕正文）；**不填提示词 `prompt`**；完成后会在新视频节点写入译制字幕，并在画布展开独立配音轨音频节点） | 1 个源视频节点 + 目标语种（+ 术语表或外挂 `.srt` 二选一） |

音乐生成模型选型与边界提示（**务必先查 `model.catalog` 的 `reference_kinds` 是否包含 `"audio"`**）：
- **`mureka-music-v9.5`（全能音乐 / 改词重唱 / 画面配乐，`audioOperation: "generate"`）**：当 `model.catalog` 显示其 `reference_kinds` 含 `["audio","image","video"]` 时，按输入自动分发 **5 种模式**（**单次最多连 1 个参考素材，音频/图片/视频三选一，不可混传**）：
  1. **歌曲混音 / 改词重唱**：连入 **1 段参考音频** + **必填 `prompt`**（风格/人声/伴奏描述，≤1,024 字）+ **必填 `audioLyrics`**（新歌词，≤5,000 字；画布中也可直接把相连文本节点设为「用作歌词」或传 `audioLyricsNodeId`；`canvas.generation.propose` 与提交阶段都会提前拦截空歌词）。**如实告知预期**：会参考原曲风格与接近的人声质感**重新编曲重唱**（非逐毫秒原轨无缝替换）；**短旋律输入会被扩编为整首**，建议写足主/副歌段落并试听核对副歌是否唱全。**不支持** `audioIsInstrumental`/`audioGender`/`audioStyles`/`audioDuration`/`audioStart`/`audioEnd`。
  2. **图 / 视频画面配乐**：连入 **1 张参考图或 1 段参考视频** + 可选 `prompt`（≤1,024 字）+ 可选 `audioStart`/`audioEnd`（毫秒，`audioEnd > audioStart`）；不支持 `audioLyrics`/`audioIsInstrumental`/`audioGender`/`audioStyles`/`audioDuration`。
  3. **歌词生曲**：无参考素材 + 填 `audioLyrics`（≤5,000 字）+ 可选 `prompt`（≤1,024 字）+ 可选 `audioGender`（`female`/`male`）/`audioDuration`（120–300 秒整数，留空自动）。
  4. **纯音乐**：无参考素材 + 设 `audioIsInstrumental: "true"`（注意 `canvas.node.configure` 参数一律传字符串 `"true"` / `"false"`，数字与标签同样传字符串如 `audioDuration: "180"`、`audioStyles: "pop,lo-fi"`）+ 必填 `prompt`（≤1,024 字）+ 可选 `audioDuration`（120–300 秒整数，留空自动）；不要填 `audioLyrics`/`audioGender`/`audioStyles`。
  5. **提示词生曲**（自动作词作曲演唱）：无参考素材且无歌词 + 必填 `prompt`（≤2,000 字）+ 可选 `audioStyles`（`pop`/`rock`/`jazz`/`r&b`/`edm`/`ambient`/`folk`/`latin`/`k-pop`/`j-pop`/`house`/`gospel`/`lo-fi`）/`audioDuration`（120–300 秒整数，留空自动）。
  - **计费与官方水印提醒**：按实际音频 Token 精确结算（¥20/百万 tokens，参考 **¥1.90–¥6.00/首**：画面配乐 ¥1.90/95k，歌词/纯音乐/改词翻唱实测约 **100k tokens ≈ ¥2.00**；受理预扣 300k tokens / ¥6.00，完成后自动退差，余额需 ≥ ¥6.00）。输出 MP3 尾部强制附加约 **3.9 秒静音 + 1.8 秒「当前内容由 AI 生成」语音播报**（无法关闭，裁尾约 **5.7 秒**可去掉），交付前须提前向用户说明。
- **纯文本音乐模型边界**（`minimax-music-v3.0`、`minimax-music-v2.6`、`mureka-music-v8`）：`reference_kinds` 为空，**仅支持根据文字曲风和歌词从头编曲，不支持传入参考音频、伴奏或原曲换词翻唱**。当用户要求「保留原曲旋律 / 原唱音色直接换词」或「看图/视频配乐」时，优先核对并推荐切换 `mureka-music-v9.5`；若当前工作区未启用 `reference_kinds` 含 `"audio"` 的音乐模型，**直接如实告知当前不支持**，不要先分轨再承诺把伴奏绑回纯文本音乐模型重唱，也不要在未说明的情况下删掉原曲连线改成纯文字新歌。

其他官方 TTS 模型速览（同样通过 `canvas.node.configure` 配置参数）：
- **`minimax-speech-2.8-turbo` / `minimax-speech-2.8-hd`**：纯文本高表现力旁白，支持 14 个预置 `audioVoice`（如 `male-qn-qingse`、`female-shaonv`、`presenter_male`）与 7 档 `audioEmotion`（`happy/sad/angry/fearful/disgusted/surprised/calm`；注：`fluent`/`whisper` 仅 `speech-2.6` 支持），**不支持**参考图/参考音频和 `audioInstructions`，中文/非 ASCII 按 2 计费字符计。
- **`qwen3-tts-beeftv`**：自部署开源高性价比配音与 3 秒零样本克隆，支持最多 **1 条**参考音频（`audioVoice: "auto"` 优先克隆，也支持 9 个预置音色如 `vivian`/`serena`/`uncle_fu`），并支持可选 `audioInstructions`（仅预置音色生效；连入参考音频克隆时请改用 `audioRefText`）、`audioLanguage` 与 `audioRefText`（参考音频原文，≤500 字）。
- **`seed-audio-1.0`**：支持 1 张参考图或最多 3 条参考音频，单次文本上限约 **2,000 UTF-8 字节**（中文约 650 字）。
- **单人配音禁写 `@角色1` 头部**：单角色配音（以及仅支持 1 条参考音频的 `qwen3-tts-beeftv`）直接写台词即可，**不要**在正文前拼 `【角色音色参考】\n@角色1...`，避免模型把标记念出声；仅多角色全能配音（`seed-audio-1.5` ≥2 条参考音频）才用 `@音频1`～`@音频6` 显式绑定。

单次生成最长约 **6 分钟**；超过 6 分钟的长片按场次或分集切段生成，不要硬塞单次请求。

## 2. 官方硬契约（违反即废片）

1. **逐字台词必须写全，禁止概括**：所有要说出口的台词必须逐字写在引号内并标明说话人、语气与节奏（如 `0s-4s 女主（低声、压着情绪，中文普通话）说：“三年前的账，今天该算清了。”`）。禁止写成“女主说了一段愤怒的台词”。
2. **参考素材上限与不可混传**：参考音频上限 **6 条**（每段 2–30 秒，全能模式下支持 1 张参考图或最多 6 条参考音频，**图与音频不可混传**；且**不传 `voice` 字段**），用 `@音频1`～`@音频6`（在 BeefTV 画布同时连线并配合 `@[node:id]`）明确绑定角色音色、风格曲风或指定音效，避免裸引用不标用途。
3. **视频配音模式严禁写 `@视频`**：使用 `seed-audio-1.5-video-dubbing` 或参考视频画面配音时，**模型会自动读取输入的视频画面**，提示词里**绝对不要写 `@视频` 或 `@视频1`**，否则会干扰音画对齐和指令解析。直接按时间轴描述对应画面时间点应出现的声音即可。
4. **时间戳覆盖四层声景**：复杂片段按整数秒时间轴把四层分开写清，且首尾相接不留含糊区间：
   - **对白（Dialogue）**：说话人 + 绑定参考音色 + 语种/口音 + 情绪节奏 + 引号内逐字台词；
   - **拟音（Foley / SFX）**：精确到秒的物理声响（脚步、雨滴砸窗、金属锁扣咔哒声）；
   - **环境底噪（Ambience）**：空间声场（老木屋雨夜室内混响、远处隐约雷声）；
   - **配乐（Music / BGM）**：乐器、速度、情绪起伏；**不需要背景音乐时必须显式写 `无背景音乐（无 BGM），仅保留人声与自然环境声`**，不要留白让模型自由发挥。
5. **爆款音画重构与短剧出海王牌链路**：
   - **保留原片物理拟音 + 重配中文/外语对白**：先用 `seed-audio-1.5-stem-separation` 拆出纯净人声、音效（SFX）与伴奏轨，保留干净 SFX/BGM，再配合 `seed-audio-1.5-video-dubbing` 或时间线独立叠加新对白轨，彻底避开“重配音丢原片动作音效”或“强音效盖过人声”；
   - **短剧一键出海译配**：先用 `canvas.video.smart_erase` 清理原片硬字幕（`standard` + `ocrExtract: true` 提取时间轴）与角标水印（`eraseMethod: "custom"` + `region` + `watermarkModel: "basic"`），再在视频节点配置 `seed-audio-1.5-video-translation`、`videoEditOperation: "video_translation"`、`videoTranslationTargetLanguage`（以及可选 `videoTranslationDialogueEnhancement`，加互斥的 `videoTranslationGlossaries` 或 `videoTranslationSubtitleText`），直接发起 30 语种译配（不填 `prompt`）。

## 3. 推荐模板（可直接套用）

### 模板 A：多角色有声短剧片段（`seed-audio-1.5`）
```text
声场设定：老街雨夜当铺室内，木质空间轻微混响，无背景音乐。
参考绑定：@音频1 作为女主林晚音色（清冷低沉）；@音频2 作为掌柜陈默音色（沙哑克制）。
0s-2s 环境与拟音：窗外细雨持续拍打玻璃，木门推开伴随铜铃轻响两声。
2s-6s 对白：林晚（用 @音频1 音色，语速平稳略带冷意）说：“这枚怀表，你们当铺收不收？”
6s-7s 拟音：黄铜怀表轻放上木质柜台，发出一声沉闷金属叩击声。
7s-11s 对白：陈默（用 @音频2 音色，停顿半拍后低声）说：“表盖有裂纹，但三年前这只表来过这里。”
```

### 模板 B：已有视频精准配音（`seed-audio-1.5-video-dubbing`，注意不写 `@视频`）
```text
整体声场：近景室内自然收录，保留清晰人声与真实物体接触拟音，无背景音乐。
参考绑定：@音频1 作为出镜女声参考音色。
0s-3s 人物推门入画：木门轻响，衣料摩擦，窗外低沉城市车流底噪。
3s-7s 人物抬头开口：女声（@音频1，平静笃定）说：“把灯关掉，他们已经到楼下了。”
7s-9s 伸手按灭台灯：塑料开关清脆“咔嗒”一声，环境陷入安静，仅剩微弱雨声。
```

## 4. 交付前必检

- 是否把所有台词逐字写全（没有省略号代替台词或概括句）？
- 参考音频数量是否 `≤ 6`，且每条 `@音频N` 都标明了对应角色或用途？
- 视频配音提示词里是否彻底清除了 `@视频` / `@视频1` 字样？
- 需要纯人声/纯拟音时，是否显式写了 `无背景音乐`？
- 生成完成后结合 `beeftv-media-review`（`media_check` + `media_review mode=audio`）核对有无吞字、串音、静音断层或 BGM 盖过人声。
