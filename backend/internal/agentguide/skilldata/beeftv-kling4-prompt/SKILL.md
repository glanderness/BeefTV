---
name: beeftv-kling4-prompt
description: 当使用可灵 Kling 4.0（kling-4.0）或 Kling 4.5 Preview（kling-4.5-preview）在 BeefTV 画布中编写 3–45s 高动态电影运镜提示词、关键帧桥接、480p 样片转 1080p 正片以及适配默认常驻原生声效时使用。不适合需要视频参考输入（replace_element / style_transfer）的工作流。
---

# BeefTV 可灵 Kling 4.0 / 4.5 Preview 提示词与关键帧契约

本技能用于在 BeefTV 画布中调用 `kling-4.0` 与 `kling-4.5-preview` 时，精准利用其高动态物理表现、长镜叙事与关键帧桥接优势，同时规避参考输入上限与强制原生音频的常见踩坑。

## 1. 两个版本的能力与红线边界（必须遵守）

调用 `model.catalog` 后重点核对所用型号的实际边界：

| 维度 | `kling-4.0` | `kling-4.5-preview` |
| --- | --- | --- |
| 分辨率 | `720p` / `1080p`（默认）/ `2k` / `4k`（`1080p` 与 `4k` 支持 `videoDynamicRange: "hdr"`） | `480p`（样片）/ `1080p`（正片，默认） |
| 时长范围 | `3–30` 秒（部分通道含 `-1` 智能时长） | `3–45` 秒（画布默认 `5` 秒）；选 `-1` 智能时长时由模型按提示词或默认 `30` 秒决定，按 `45` 秒预占、完成后按实际秒数结算 |
| 样片转正片 | 不支持 | 文生与首/首尾帧图生均支持先出 `480p` 样片（开启样片模式或选 `480p`），14 天内可从原样片节点点击「转 1080P 成片」一键出 1080p 正片 |
| 关键帧图生 | 首帧 + 尾帧 或 首帧 + 中间帧（画布图生管线每镜最多 2 图） | 仅首帧或首+尾帧（最多 2 图，**不支持中间帧、不支持仅尾帧**） |
| 视频/音频/主体/音色参考 | 画布标准通道不支持视频/音频参考 | 不支持参考视频、音频、主体库与音色库 |
| 原生音频 | 始终开启（不支持传 `generateAudio: "false"`） | 始终开启（不支持传 `generateAudio: "false"`） |

1. **参考输入边界**：
   - `kling-4.0` 与 `kling-4.5-preview` 在 BeefTV 中均只开放 `text_to_video` 与 `image_to_video`（`kling-4.5-preview` 额外支持 `draft_to_final`）；无 `replace_element` / `style_transfer`；**当前 BeefTV 画布图生管线每镜最多接受 `2` 张关键帧图（`kling-4.0` 支持 `首+尾` 或 `首+中`，`kling-4.5-preview` 仅支持 `首帧` 或 `首+尾`，否则会触发校验拦截）**，且不支持视频或音频参考输入。
   - 如果用户要拿参考视频直接换主角、迁移画风或做 3+ 张图的多主体一致性，**请改选 `happywan` 或 `seedance-2.5`**；若仍想走 Kling，须先用免费本地 `canvas.video.extract_frames` 抽取不超过 2 张关键帧图片再走 `image_to_video`。
2. **原生音频默认常驻开启（不支持关音参数）**：
   - `kling-4.0` 与 `kling-4.5-preview` 始终生成原生音画，**不要在节点或文案里强行要求传 `generateAudio: "false"` 来关闭声音**。
   - 若不需要原片声音或需要另配纯口播/纯配乐，请在提示词写实动作与环境声底（降低随机杂音干扰），生成后再用免费本地 `canvas.video.separate_audio` 拆出无声画面或静音处理，绝不让两段音乐打架。
3. **严禁把 JSON 塞进 prompt**：严禁在 prompt 中夹带 `multi_prompt` JSON 数组；多镜叙事请用自然语言分镜段落写清时间推进、景别转换、动作衔接与声景。

## 2. 推荐工作流：480p 样片试拍 → 1080p 正片（`kling-4.5-preview`）

- 无论是文生还是首/首尾帧图生，制作 15–45 秒复杂长镜、多段对白或大幅物理动作时，优先在 `kling-4.5-preview` 开启样片模式（`480p`，单价约为 `1080p` 的 1/4，具体实时价格以 `model.catalog` 为准），先确认动作连贯、人物稳定、口型与声效过关。
- 480p 样片生成完成后，点击画布上该视频节点，节点顶部操作栏会出现「转 1080P 成片」按钮（14 天内有效，锁定原样片构图与表演直接升清 1080p）。注：一键样片转正片目前仅在桌面画布界面触发；Agent 侧需要出高清成片时，请调用 `canvas.media.upscale` 或将节点重配为 `vquality: "1080p"` 后生成。

## 3. 关键帧桥接写法

- `kling-4.0`：每次 `canvas.node.configure` 最多绑定 2 个关键帧：`videoStartFrameNodeId`（首帧）+ `videoEndFrameNodeId`（尾帧），**或者** `videoStartFrameNodeId`（首帧）+ `videoMiddleFrameNodeId`（中间动作转折关键帧），**不要在单镜同时传入 3 张关键帧图**。
- `kling-4.5-preview`：仅绑定 `videoStartFrameNodeId`（首帧）或 `videoStartFrameNodeId` + `videoEndFrameNodeId`（首+尾），**不要绑定 `videoMiddleFrameNodeId` 或仅绑尾帧**。
- 统一用 `@[node:<真实节点ID>]` 在自然语言中交代起止姿态与过渡（`<真实节点ID>` 请填 `canvas.digest` 返回的实际图片节点 ID，不要照抄字面量），写清机身运动路径（推轨、跟拍、环绕、低角度仰摇）、受光面变化与衣料/水雾/金属的物理惯性。

## 4. 推荐模板（高动态电影一镜 · 首尾关键帧）

```text
16:9 电影实拍宽银幕质感，高速摄影与跟拍推进。竹林暴雨夜，@[node:<首帧节点ID>] 中的黑衣剑客收剑回身踏水跃起，竹叶随劲风剧烈震落；中段半空转身劈开雨幕带出清晰水弧；末尾稳落于 @[node:<尾帧节点ID>] 的石桥栏杆定格，胸口轻微起伏，衣摆贴水滴落。环境声仅为密集雨点拍打竹叶、踏水爆溅与金属破风啸声，无人声旁白，无背景音乐，无画面文字与字幕。
```
