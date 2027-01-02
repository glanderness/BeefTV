---
name: beeftv-media-review
description: 当需要验收 BeefTV 画布上生成的图片、视频、音频或渲染成片，排查画面穿帮、跨镜漂移、黑场静音、音画不同步，并执行单镜局部修复时使用。不适合微短剧上线前合规红线预检与报告导出（走 beeftv-drama-precheck）或整条时间线剪辑交付（走 beeftv-timeline-deliver）。
---

# BeefTV 媒体审片与局部修复

任务状态为 `succeeded` 只代表上游返回了文件，不代表画面、动作、字幕或声音符合创作要求。本技能提供一套成本可控、以真实字节证据为依据的审片与精准修复流程。

## 1. 最低必要取证阶梯

先看元数据，再按需升级检查手段，避免无谓消耗上下文或审片费用：

1. **先取概览与版本（`media_overview`）**：按需拿到真实的 `version`（即 `source.version`，后续 `media_inspect` / `media_check` / `media_review` 均可选传 `expectedVersion` 锁定版本，省略时直接读取当前最新资源）、`durationMs`、`hasAudio`、`mediaReviewAvailable`（已配置时含 `mediaReviewModel`，未配置时含 `mediaReviewHint`）与静图预览。调用时 `nodeId` 与 `assetId` 不可同时传入；多图角色/场景/道具主体卡传 `nodeId` 默认看主图，查三视图等其余参考图可直接传 `nodeId + resourceId`（或单传 `resourceId`，可用 ID 见 `canvas_digest` 返回的 `representationResourceIds` 或 `asset_get`）；纯外链 `http(s)://` 图片需先上传入库再看图。≤15 秒的短片段如需一次合取**免费**客观测量与画面/音频证据（不会触发付费 `media_review`），可在 `media_overview` 中传 `evidence: { startMs, endMs, modes: ["frames"], checks: true }`（`modes` 取自 `frames` / `video` / `audio`）。
2. **构图、造型、文字、首尾帧连贯性 → `media_inspect(mode="frames")`**：按关键时间点或均匀采样抽静态帧看图。**注意：静态抽帧只能证明画面外观与构图，绝不能据此声称连续动作流畅或声音正常。**
3. **黑场、静音、音量异常、旁白气口 → `media_check`**：零推理开销检测黑屏区间（`blackIntervals`）、冻帧区间（`freezeIntervals`）、静音区间（`silenceIntervals`）和响度（`loudnessLufs`），特别适合渲染后质检与配音精剪。
4. **连续动作、物理穿帮、跨镜对照、口型与声音核对 → `media_review` 或 `media_inspect(mode="video"/"audio")`**：单个音视频切片不超过 15 秒；长片按明确区间分段核对。**当被审查对象是带内嵌音轨的视频（`hasAudio: true`）时，优先用 `media_review(mode="video")` 在同一个 `question` 里合问画面动作与声音/对白/爆音；若结果已覆盖声音结论无需重复调用，但如果审片文字提示未读到音轨（或在无转写服务时需核对原片台词、喊招、拟音与配乐），可对同区间补调 `media_review(mode="audio")` 听取提取出的 WAV 音轨，绝不在未听清音轨时臆断「无台词」。**需要做**跨镜一致性核对**（拿角色定妆图/三视图或上一镜画面核对主角是否换脸、服装道具是否漂移）或**重拍版本对比**（新版 v2 vs 旧版 v1 谁更稳）时，在 `media_review` 传可选顶层 `label` 与 **`compareWith`**（最多 2 项对照素材）：
   - **定位与版本**：顶层与每项 `compareWith` 均支持 `nodeId`/`assetId`/`resourceId` 三选一（`nodeId` 与 `assetId` 互斥；多图角色卡只传 `nodeId` 默认取主图，查三视图可传 `nodeId + resourceId` 或单传已拥有的 `resourceId`；原地 `regenerate` 后若旧版留在素材库，可通过延迟操作 `asset.list` 查旧版 `assetId`）。`expectedVersion` 为可选参数：省略时直接审查当前最新资源，需要锁定版本防并发漂移时传 `media_overview` 返回的 `source.version`（传入过期版本仍返回 `stale_media_version`）。
   - **区间与模态**：`compareWith` 中每项必须显式传 `mode`（`"image"` | `"video"` | `"audio"`）；`"video"`/`"audio"` 必须传各自 15 秒内的 `startMs`/`endMs`（彼此独立 ≤15000ms），`"image"` 可省略 `startMs`/`endMs`（或传 `0`）。混合模态对照（如 `video` + `image`）要求审片模型的 `reviewModalities` 同时覆盖所选模态；未填 `label` 时模型默认称呼主素材为「待审主体」、对照项为「对照参考1/2」，返回附带 `comparedSources` 来源与哈希回执。
   独立音频节点（旁白、BGM、音效）直接使用 `mode="audio"`；需要逐字时间码时配合延迟操作 `media.transcribe`（外部 MCP 需经 `beeftv_discover` / `beeftv_call` 调用；省略 `model` 时桌面端走本机免费 Whisper，填云端模型会发起付费转写）。若需要一次性完整拆解 180 秒以内参考视频的切点、角色、场景、音轨与镜头并跨模型/分镜复用，可直接调用延迟操作 `media.analyze_facts`（调用多模态模型，会产生相应费用；官方算力默认使用 `coze-2-2-turbo-261215` 以 2fps 音画同看）抽取结构化 `MediaFactIR`（原片视听拆解卡），后续通过 `media.compile_facts` 即时切换输出形态（带参考视频换角走 ¥0 规则模板；纯文生重拍默认按目标模型写法轻量改写，首次约 ¥0.006 并缓存复用、再次切换 ¥0，可传 `rewriteMode: "template"` 强制 ¥0 规则模板），无需反复重看视频。
5. **透明底 PNG 验收以客观 Alpha 字段为准（不让视觉模型猜透明底）**：视觉模型读取透明 PNG 时预处理器常会自动合成不透明底色，且 `media_overview` 对 >256 KiB 大图会转为 JPEG 概览缩略图，仅凭肉眼容易把真透明底误判成黑/白底，或把画在 RGB 里的假棋盘格当成透明底；核验透明抠图素材时必须以 `media_overview` / `media_inspect` 返回的 `image.hasTransparentPixels`（对原图逐像素检测是否含 alpha < 100% 透明像素）为准，大模型视觉观察绝不能推翻该客观字段。
6. **外部 MCP 客户端双路径、最小调用示例与审片模型配置**（注：工具名默认下划线，兼容旧点号调用）：
   - **Codex / Claude Code（纯文本或仅看图）三步最小调用示例**（`media_overview` / `media_check` / `media_review` 均为只读工具，**不需要传 `operationId`**；`media_review` 为非幂等外部模型调用，重试前请先核对是否已有结果）：
     1. `media_overview`: `{"canvasId": "<c>", "nodeId": "<n>"}` → 读取 `source.version`、`durationMs`、`hasAudio`、`mediaReviewAvailable`
     2. `media_check`: `{"canvasId": "<c>", "nodeId": "<n>"}`（省略 `startMs`/`endMs` 时检测整段，上限 5 分钟；可选传 `expectedVersion`）
     3. `media_review`（单镜检查 / 跨镜定妆对照 / 新旧视频对比）：
        - **视频 + 角色定妆图对照**：`{"canvasId": "<c>", "nodeId": "<shot>", "startMs": 0, "endMs": 8000, "mode": "video", "label": "镜头2", "compareWith": [{"nodeId": "<hero>", "resourceId": "<可选副图ID>", "mode": "image", "label": "主角定妆图"}], "question": "对照定妆图检查镜头2主角长相、服装与道具是否漂移，并检查动作和音轨穿帮"}`
        - **新版视频 + 旧版视频同屏对比**：`{"canvasId": "<c>", "nodeId": "<v2>", "startMs": 0, "endMs": 8000, "mode": "video", "label": "新版v2", "compareWith": [{"nodeId": "<v1>", "mode": "video", "startMs": 0, "endMs": 8000, "label": "旧版v1"}], "question": "分别列出两版优缺点与具体秒数，并判断新版是否明显更稳定"}`（若旧版在素材库，把 `compareWith[0].nodeId` 换为 `assetId`）
        - **长片复刻对照原片（如 40s 成片按 ≤15s 分段核对 `0–15s` / `15–30s` / `30–40s`）**：每段分别把 `nodeId` 设为复刻成片、`compareWith[0].nodeId` 设为原片，两边传相同的 `startMs`/`endMs`（每段 ≤15000ms），`question` 要求逐镜核对机位、切镜拍点、动作走位及尾段世界观是否漏回原片；若返回未读到音轨，同区间补调 `mode="audio"`。
   - **按相对秒数逐秒核实再判误报**：审片观察里的时间点均从各自切片的 `startMs` 起算（原素材位置 = 对应 `source.startMs` + 审片秒数 × 1000）。当独立审片模型报出具体秒数的缺陷时，如需质疑或判定为误报，必须先用 `media_inspect(mode="frames")` 查看**换算后的那一秒**确认后再下结论，严禁未看对应秒数就凭印象驳回。
   - **自身具备多模态能力时**（例如 Antigravity 支持 `read_file` 打开 `localFilePath` 的 `.mp4`/`.wav`，或客户端支持直接消费 MCP `ImageContent` / `AudioContent`）：仍建议先调 `media_overview`（取 `version`）+ 免费 `media_check`（拿客观数值），再用 `media_inspect` 读取并自行审片，无需额外触发工作区 `media_review`；若本机 `read_file` 因编码或体积失败，再回退调用 `media_review`。
   - **未配置审片模型时**：如果 `media_overview` 返回 `mediaReviewAvailable: false` 或 `media_review` 返回 `media_review_unavailable`，先调 `model_catalog`（传 `{"capability": "text"}`）直接筛选 `reviewModalities` 包含目标模态（`"video"` / `"audio"` / `"image"`）的多模态模型（看 `channels[].id` 与 `models[].modelKey` 拼成 `<channelId>::<modelId>`；列表紧凑模式与单模型 `model_catalog({"model": "<channelId>::<modelId>"})` 均会返回 `reviewModalities`，纯文本模型无此字段；若目录均无 `reviewModalities` 标明音视频能力，请引导用户在设置页确认选择；纯图片视觉模型无法完成 `mode="video"`/`"audio"` 审片，并向用户提示调用会产生模型费用），再调 `beeftv_call(tool="workspace.settings.get")` 查看当前默认模型。经用户确认后用 `beeftv_call(tool="workspace.settings.update", args={"defaultModels":{"mediaReviewModel":"<channelId>::<modelId>"}}, operationId="<稳定幂等键>")` 局部更新（**`operationId` 放在 `beeftv_call` 顶层；`defaultModels` 按字段局部合并，不会清空其他默认模型；保存后立即生效，无需重启**），或用 `beeftv_call(tool="canvas.ui.control", args={"canvasId":"<canvasId>","action":"open_settings","settingsSection":"models"})` 打开「设置 → 模型与渠道」引导用户选择「默认审片模型」。
   - **结论表述与客观权威**：向用户汇报时明确区分来源——自审标明「本机直接查看 `<区间>` 片段」，委托审片标明「由工作区审片模型 `<model>` 观察返回」；未听音轨或仅抽静态帧时必须显式声明未检维度；主观观察**不得推翻** `media_check` 的黑场/冻帧/静音/响度数值与 `image.hasTransparentPixels`。通过 `beeftv_call` 调底层 `GET /resources/:id/file` 得到的视频 `localFilePath` 仅作会话期临时只读文件（无裁剪与元数据，退出即删），**禁止当作永久文件链接交付给用户**。

## 2. 先事实、后结论的审片清单

每轮审片先记录**实际看到的画面和听到的声音事实**（附时间点），再对照需求与分镜下结论，避免脑补：

- **主体与跨镜一致**：主角长相、毛色/发色、服装细节、核心道具数量与左右手关系是否与参考图或相邻镜头一致。
- **爆款复刻 / 对标重拍分镜硬门槛**：验收以原片为模板的复刻成片时，必须对照原片视频逐段核对机位、切镜拍点与动作走位，严禁仅看少量静态抽帧或仅凭单帧美观度就给“自由发挥、未跟原片分镜”的版本判优；具备直接看视频能力的助手须亲自看完动态成片与音轨再定排名。
- **物理与构图完整**：有无多手多脚、道具凭空复制、主体被裁切、背景文字乱码或明显闪烁畸变。
- **接镜连贯性（高潮优先/多镜短片）**：相邻镜头的切点处，光线方向、色温、景别和动势是否顺接。
- **声音与字幕**：原声/旁白/音乐电平是否平衡、有无突兀截断或爆音；烧录字幕有无错字、遮挡主体或异常换行。
- **技术健康度**：首尾有无黑帧、卡死静止帧或长达数秒的异常静音。

## 3. 精准局部修复（先代码/剪辑修，后单变量外科微调，绝不推倒重来）

发现明确有证据的缺陷时，按以下成本从低到高顺序处理，保住已经合格的镜头与表演：

### 3.1 零重拍优先阶梯（能剪/归一/擦除/超分就不重抽）

1. **区分工具错与素材错**：检查工具报错（超时、版本过期、格式不可读）时先重取 `version` 或重试，不要误判成素材不合格而花钱重生成。
2. **头尾瑕疵直接剪**：仅首帧过锐、尾帧突跳或开头 0.5 秒有杂音时，优先在时间线用 `sourceStartMs` + `durationMs` 裁掉问题头尾，不重拍整镜。
3. **响度过爆或偏轻直接归一**：例如 Wan 3.0 I2V 音轨偏响（-7 ~ -10 LUFS 削波）或各镜音量跳变时，直接在 `canvas.timeline.deliver` 开启 `normalizeLoudness: true` 压回 -14 LUFS，不重拍。
4. **硬字幕/水印/隐私瑕疵与「框选评论」定向修改**：
   - 当用户通过画布/看图器/多轨时间线预览的**框选直接评论**引用了画面局部区域（引用头会附带精确时间点 `时间 MM:SS.s`、`region={"x":...,"y":...,"width":...,"height":...}` 或 `maskRegion`、以及时间线命中的主画面/叠画层/字幕片段 ID）：
     - **去角标/水印/字幕/隐私目标**：直接调用 `canvas.video.smart_erase`（`eraseType: "subtitle" | "watermark" | "privacy"`，可先 `estimateOnly: true` 估价），把引用里的归一化 `region` 原样传入 `eraseMethod: "custom"` + `region`（去角标/文字水印首选 `watermarkModel: "basic"`）；
     - **叠画卡片/画中画挡字或位置不对**：直接根据命中的叠画片段 ID 调 `canvas.timeline.update` 调整该片段 `overlay.x / y / width / height / shape / opacity`，0 元立改；
     - **局部物体替换/换装/去穿帮物体（非字幕水印）**：优先对 `≤15s` 镜头调用自部署 **`minimax-h3-beeftv`** 的视频局部精修（`videoEditOperation: "inpaint"` 或 `"replace_element"`，支持自然语言自动追踪擦除/改色换材质/替换物体/移动位置，并可额外附带 **0–3 张参考图**按图精准替换商品/车辆/道具且参考图 0 元加价，锁死背景与原声、性价比最高）；超 `15s` 长镜、大幅表演换角或需全屏重算光影反光时，再选用 `happywan` 的元素替换（`replace_element`）或 `seedance-2.5` 多模态视频参考编辑，费用先透明报价确认后提交。
5. **表演构图已过关仅清晰度不够 → 只升清、绝不新种子重渲**：调用 `canvas.media.upscale` 提清（同提示词换高清从头重渲会变成另一场表演，保不住已通过的演技）。

### 3.2 精准定向改词表（重拍时保住已合格部分，一次修齐所有明确缺陷）

必须重拍单镜时，**避免盲目推倒重写整段提示词**：保留已通过的参考图绑定、画风与景别，把审片已取证的缺陷一次精准改齐（少浪费重生成次数）：

| 审片病症 | 单变量改法（只动这一处） |
| --- | --- |
| **脸像蜡像 / AI 证件照感** | 删除“完美无瑕/零毛孔/均匀柔光”；补分区域皮肤（鼻翼内颊细毛孔、唇纹、鬓角绒毛）+ 眉眼微不对称 + 侧前主光与鼻侧阴影 |
| **表情僵硬 / 假笑 / Mini 浮夸** | 删抽象情绪词，改写肌肉联动与先后反应链（听见→停顿半秒→眼神微偏→嘴角与下眼睑联动）；Mini 型号把情绪副词降一档 |
| **凭空多出道具（如桌上多出小印章）** | 删去易被字面具象化的复合名词或隐喻动词（如“印戒+章”改为“右手微蜷、指节轻叩深色木桌面”） |
| **突兀叹气 / 多余呼吸声（Seedance）** | 删除“轻呼半口气/叹气”等呼吸动词，改用纯视觉停顿（肩线微沉、目光停半秒后抬眼） |
| **画面画出生硬卡通特效（如 Mini 锯齿闪电）** | 把现象名词（“一道雷光/闪电”）改写为受光面变化（“窗面与镜片掠过一瞬淡冷反光”） |
| **吞掉开头 2–3 字（如 Wan 3.0 I2V）** | 开口前留 0.5–0.8s 动作落位缓冲，缩短台词至 ≤4 字/秒，或改用 12s `reference_to_video` |
| **静默镜开口 / 画外音带动画内嘴** | 正向显式写明“全程无台词，人物双唇轻闭不张合 / 非说话者闭唇”，避免在超长镜头里硬赌静默 |
| **偷加 BGM / 悬疑低音** | 在开头与声音段双向写明 `无背景音乐（无BGM），仅保留现场环境底噪与动作实声`；追求干声对白优先检查主力 `seedance-2.5*`（显式开声）或 `Seedance 2.0 Fast` |
| **招牌/古匾文字乱码或字序颠倒** | 非必要招牌写明“焦外虚化成色块、无任何可读文字”；必须清晰的横匾写明“从左到右横排书写‘……’”，含 6 字以上精细汉字升级 Fast/Wan3 |
| **脱卸贴身饰品克隆双份** | 去掉“摘下戒指/耳钉”动作，改写为佩戴状态下的轻叩或抚摸 |
| **跨镜换脸 / 越轴左右跳位** | 核查是否误连上一镜生成图（立即改回设定集一手母图）；补齐左屏/右屏站位与主光方位约束 |
| **多人同时机械做同一动作** | 给不同角色写清先后反应时间差（角色A先动→半秒后角色B反应），首帧也不摆对称同姿势 |
| **I2V 删不掉首帧杂物 / 变不出缺席角色** | **I2V 无法靠视频词删掉首帧已画死的道具（如预置眼镜、多余工具）或凭空变出首帧不存在的第三人**——遇到此类根因必须先退回原地重做首帧，再重拍视频 |

### 3.3 原地重做、局部刷新与复验交付

1. **只改根因再原地重做**：先用 `canvas.node.configure` / `canvas.node.update` 修好问题字段（如首帧有错先修首帧图，再修视频节点 `prompt` / `videoStartFrameNodeId`），确认回执中 `severity: "high"` 的 `promptWarnings` 已修复（`medium` 仅作参考）后直接调用 `canvas.generation.regenerate` 原地替换该节点（旧版本自动留在素材库可回退比较；外部 MCP 在 `ask` 模式下先走 `canvas.generation.propose` 批准后再 `regenerate`）。
2. **纯器乐 BGM 必做全段听审防“念词”**：音乐模型在长段英文风格描述下可能在中后段把提示词直接念/唱成外语人声；入轨前须用 `media.review(mode="audio")` 分段核验无人声污染，发现污染直接 0 元改用已确认纯净的器乐段或重出。
3. **局部刷新成片**：剪辑结构不变、仅替换了个别镜头时，直接调用 `canvas.timeline.deliver` 传 `refreshNodeIds: [<重做节点ID>]`，保留原有字幕、音轨与转场并免费本地重渲。
4. **引导用户核看问题点**：需要用户确认某个缺陷或切点时，用 `canvas.ui.control`（`focus_node`、`open_panel(panel="preview")`、`seek_timeline(timeMs=...)`）直接定位。
5. **复验交付**：重新渲染后对**新生成的成片节点**再做针对性复查，确认旧问题已消失且未引入新问题；未检查维度如实说明。
