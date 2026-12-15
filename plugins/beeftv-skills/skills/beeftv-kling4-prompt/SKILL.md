---
name: beeftv-kling4-prompt
description: 当使用可灵 Kling 4.0（kling-4.0）在 BeefTV 画布中编写 3–30s 高动态电影运镜提示词、两帧关键帧桥接以及适配默认常驻原生声效时使用。不适合需要视频参考输入（replace_element / style_transfer）或三帧同时绑定的工作流。
---

# BeefTV 可灵 Kling 4.0（kling-4.0）提示词与关键帧契约

本技能用于在 BeefTV 画布中调用 `kling-4.0` 时，精准利用其高动态物理表现与关键帧桥接优势，同时规避参考输入上限与强制原生音频的常见踩坑。

## 1. 实时能力与三大红线边界（必须遵守）

调用 `model.catalog` 后重点核对 `kling-4.0` 的实际边界：

1. **仅开放文生与图生，且画布每镜最多绑 2 张关键帧图片（不支持视频/音频参考）**：
   - `kling-4.0` 仅支持 `text_to_video` 与 `image_to_video`（无 `reference_to_video` / `replace_element` / `style_transfer`）；虽然上游模型目录声明 `image_to_video` 上限为 `10` 张，但**当前 BeefTV 画布图生校验管线每镜最多接受 `2` 张关键帧图（`首+尾` 或 `首+中`，否则会触发 `video_reference_image_limit` 拦截）**，且不支持视频或音频参考输入。
   - 如果用户要拿参考视频直接换主角、迁移画风或做 3+ 张图的多主体一致性，**请改选 `happywan` 或 `seedance-2.5`**；若仍想走 Kling 4.0，须先用免费本地 `canvas.video.extract_frames` 抽取不超过 2 张关键帧图片再走 `image_to_video`。
2. **原生音频默认常驻开启（不支持关音参数）**：
   - `kling-4.0` 始终生成原生音画，**不要在节点或文案里强行要求传 `generateAudio: "false"` 来关闭声音**。
   - 若不需要原片声音或需要另配纯口播/纯配乐，请在提示词写实动作与环境声底（降低随机杂音干扰），生成后再用免费本地 `canvas.video.separate_audio` 拆出无声画面或静音处理，绝不让两段音乐打架。
3. **画质与时长**：支持 `720p` / `1080p`（默认）/ `2k` / `4k`，画布 `canvas.node.configure` 传正整数 `seconds`（`3–30` 秒，勿传负数秒数，严禁在 prompt 中夹带 `multi_prompt` JSON）。

## 2. 两帧关键帧桥接写法（首+尾 或 首+中）

- 每次 `canvas.node.configure` 最多绑定 2 个关键帧：`videoStartFrameNodeId`（首帧）+ `videoEndFrameNodeId`（尾帧），**或者** `videoStartFrameNodeId`（首帧）+ `videoMiddleFrameNodeId`（中间动作转折关键帧），**不要在单镜同时传入 3 张关键帧图**，并用 `@[node:id]` 在自然语言中交代起止姿态与过渡。
- **物理与运镜具体化**：清晰写明机身运动路径（推轨、跟拍、环绕、低角度仰摇）、受光面变化与衣料/水雾/金属的物理惯性。

## 3. 推荐模板（高动态电影一镜 · 首尾关键帧）

```text
16:9 电影实拍宽银幕质感，高速摄影与跟拍推进。竹林暴雨夜，@[node:start] 中的黑衣剑客收剑回身踏水跃起，竹叶随劲风剧烈震落；中段半空转身劈开雨幕带出清晰水弧；末尾稳落于 @[node:end] 的石桥栏杆定格，胸口轻微起伏，衣摆贴水滴落。环境声仅为密集雨点拍打竹叶、踏水爆溅与金属破风啸声，无人声旁白，无背景音乐，无画面文字与字幕。
```
