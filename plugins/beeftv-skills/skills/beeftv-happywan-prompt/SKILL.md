---
name: beeftv-happywan-prompt
description: 当使用 HappyWan（happywan / happywan-prime / happywan-lite）在 BeefTV 画布中编写 2–45s 长镜头提示词、多参考视频换角与元素替换（replace_element）、视频编辑/延长或连续接镜时使用。不适合 Seedance、Kling、H3 等其他视频模型或时间线剪辑交付。
---

# BeefTV HappyWan（happywan / happywan-prime / happywan-lite）提示词契约

本技能用于在 BeefTV 画布中调用 `happywan`、优速版 `happywan-prime` 或轻量版 `happywan-lite` 时，充分发挥其 **最长 45 秒（`happywan-lite` 最长 30 秒）单镜直出、多模态参考与视频元素替换 / 编辑** 的优势，写出稳定连贯的高完成度提示词。

## 1. 先核对实时能力边界（`model.catalog`）

- **型号差异**：
  - `happywan`：标准版主力全能长镜模型，支持 `480p` / `720p`（默认）/ `1080p`（仅 SDR）。
  - `happywan-prime`：优速版，除 `480p` / `720p` / `1080p` 外**独家支持 `4k` 与 `HDR`（高动态范围，10-bit HEVC MP4）**：
    - `videoDynamicRange: "hdr"` 仅在 `happywan-prime` 且 `vquality: "4k"` 时生效（普通 `480p/720p/1080p` 与 `happywan` 均不支持 HDR）；
    - 含参考视频输入时，参考视频按对应分辨率 **SDR 输出单价的 `0.6×`** 独立计费（HDR 附加费仅计于输出成片秒数，不对参考视频叠加）；若非 4K 任务在高峰期自动降级为标准版且价格更低，按实际提供服务型号扣费并退差价（4K 任务不会降级到不支持 4K 的标准版）。
  - `happywan-lite`：轻量版，支持 `480p` / `720p` / `1080p`（默认）/ `2k` / `4k`（无 HDR）、`2–30s` 或 `-1` 智能时长（**有参考视频时输入 ≤15s 且「输入向上取整 + 输出 ≤30s」**）、最多 `10` 图 / `5` 视频 / `5` 音频参考及 `edit`/`extend`（画布参数中 `edit` 传 `seconds: -1` 与 `size: "adaptive"`，`extend` 传 `size: "adaptive"`；对应公开 API 字段 `duration` / `ratio`；不支持 `draft`）。**实测注意**：对参考视频姿态跟随较死，接粗方块白模时切忌写「1:1 遵循动作」，须明写「白模仅参考硬切时间点、机位与左右站位，严禁照抄僵硬站姿」；参考视频带人声且写入新台词时原声可能串入（建议先用 `canvas.video.separate_audio` 拆出无声视频），`extend` 可能从开头重演延展。
- **时长与画幅**：`happywan` / `happywan-prime` 通过 `canvas.node.configure` 传入正整数 `seconds`（支持 `2`–`45` 秒，**勿传负数秒数**，也**勿传未开放的 `multi_prompt` / `multi_shot` 参数**）；通用比例支持 `adaptive`、`21:9`、`16:9`、`4:3`、`1:1`、`3:4`、`9:16`；`happywan-prime` 选择 `4k` 且为文生视频（`text_to_video`）或全能参考（`reference_to_video`）时，额外支持 `UHD`（`3840×2160`）与 `DCI`（`4096×2160`）（图生首尾帧 `image_to_video` 及视频编辑/续写不支持 `UHD`/`DCI`，请使用 `16:9` 或 `adaptive`）。
- **操作与参考上限**：
  - `image_to_video`：最多 `2` 张图（首帧 / 首尾帧），支持单尾帧接镜与抽取首尾帧供下一镜续写。
  - `reference_to_video` / `replace_element` / `inpaint` / `style_transfer`：`happywan` / `happywan-prime` 最多 `50` 张图片、`10` 个视频、`10` 条音频（参考视频/音频单个与总时长范围 `2–45s`），`extend` 支持最多 `10` 个视频参考；`happywan-lite` 最多 `10` 张图片、`5` 个视频、`5` 条音频（输入视频 `≤15s` 且输入+输出 `≤30s`）。
  - `generateAudio` 默认开启（`default: true`，支持开启或关闭）。

## 2. 两类核心场景写作法则

### 场景 A：`replace_element`（原片运镜不变、一键换主角/换商品）
1. **点名清原特征**：先明确「将 `@视频1` 中的原主角完整替换为 `@图片1` 的新主体」，并逐项点名清除原主体的发型、服饰、手持物品，避免两张脸/两套衣服融合残影。
2. **锁住环境与动势**：明确保留 `@视频1` 原有的构图、前景/群演互动、光影闪烁、爆炸或霓虹特效、运镜轨迹与切镜节奏。
3. **跨语种无声参考**：若目标配音语种与 `@视频1` 原人声不同，**先用免费本地 `canvas.video.separate_audio` 拆出无声视频再接入**，否则容易混入原片外语人声。
4. **低清试样**：先在关键片段上以 `480p`、`videoEditOperation: "replace_element"` 试样，过检后再走 `canvas.media.upscale` 升清到 `1080p`。

### 场景 B：20–45 秒长镜头与整段多镜复刻
- 把整段长镜按时间步进（例如前 5 秒建立环境、中段人物走位与动作交互、后段镜头推进特写收口）用自然语言串联，同一镜头只维持一套光影逻辑。
- **≤45s 爆款视频换世界观 / 强动作复刻实测建议**：原片 **≤45 秒** 且需要逐镜跟拍时，用 `happywan` **`reference_to_video`（全能参考）** 单条整段直出（不拆段，输出时长 = 原片时长）可在同一上下文内锁住全片场景与道具一致，显著避免拆段后半段“失忆”漏回原片背景或特效（同样适用于 `style_transfer` / `replace_element` 整段参考场景）；代价是长时长渲染耗时长（**45s 单条实测可达约 1–2 小时**，下单前须提前告知用户预期；试样建议先截 ≤15s）。`720p` 为默认及本轮 45s 实测档（`1080p` 直出本轮未测，可能更慢更贵；需要 `1080p`+ 建议先 `720p` 再配合 `canvas.media.upscale` 2× 超分或先查估价）。**`>45s` 长片 / 多集长剧仍需拆段，跨段一致性尚待系统实测**，切勿直接外推。
- 长片段配音如需节奏精确卡点，写清各段落说话角色、逐字台词（`约 3.5–4 字/秒`）及动作空隙；不需要配乐时写明 `无背景音乐（无 BGM），无画面文字与字幕`。

## 3. 交付前必检
- 是否已先跑 `canvas.video.separate_audio`（当原参考视频带外语人声且需改配时）？
- 是否按型号传对 `seconds`（`happywan` / `happywan-prime` 为正整数 `2–45`，`happywan-lite` 为 `2–30` 或 `edit`/`extend` 下 `-1`），未截断原片关键动作？
- 试样 `480p` 是否已通过 `media.overview` / `media.review` 检查（无融合残影、手部/商品无畸变、无多余文字）？
