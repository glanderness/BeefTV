---
name: beeftv-seedance25-prompt
description: 当使用 Seedance 2.5（seedance-2.5 / seedance-2.5-flash）在 BeefTV 画布中进行 480p 试样升清、4–30s 整数秒节拍分镜、多模态参考或设置原生音频开关时使用。不适合 Kling、HappyWan、H3 等其他模型或时间线剪辑交付。
---

# BeefTV Seedance 2.5（seedance-2.5 / seedance-2.5-flash）提示词契约

> 本文是写给内置助手的操作契约。面向用户解释时，请把 `draft_to_final`、`videoDraftTaskId`、`@[node:...]` 等字段名翻译成人话（界面里的「低价草稿开关」「转 1080P 成片」「@ 选节点」）。

**新手入口（3 步）**：打开画布 → 添加视频节点 → 模型选「Seedance 2.5」或「Seedance 2.5 Flash」。如需要声音或口型，记得打开底栏「有声」开关（两款模型默认都静音）。

本技能用于在 BeefTV 画布中调用 `seedance-2.5` 与极速版 `seedance-2.5-flash` 时，严格对齐实时能力边界与两阶段成本控制法则（兼容并可联动 `seedance-clip-writer` 的表演/微表情写作功底）。

## 1. 两个版本的关键差异与默认陷坑

配置节点前务必先查 `model.catalog`：

| 维度 | `seedance-2.5`（旗舰主力） | `seedance-2.5-flash`（高速直出） |
| --- | --- | --- |
| 分辨率 | `480p` / `720p`（默认）/ `1080p` | `480p` / `720p`（默认）/ `1080p` / `2k` / `4k` |
| 时长范围 | 正整数 `4–30` 秒（勿传负数秒数） | 正整数 `4–30` 秒（勿传负数秒数） |
| 多模态参考上限 | 最多 `30` 图 / `10` 视频 / `10` 音频 | 最多 `10` 图 / `5` 视频 / `5` 音频 |
| `480p` 草稿与尾帧 | 支持独立 `draft: "true"` 低价草稿开关、`returnLastFrame` 及 `draft_to_final` + `videoDraftTaskId` 原生升清正片（**与草稿分开二次计费**，也可改走 `canvas.media.upscale` 通用 AI 超分另计费；样片有效期与桌面按钮「转 1080P 成片」以 `model.catalog` 和界面提示为准） | **不支持**草稿开关与 `draft_to_final`（支持 `returnLastFrame`；`480p` 试样后只能走 `canvas.media.upscale` 超分或重配 `1080p` 重新生成） |
| 联网搜索增强 | 支持（`canvas.node.configure` 字段 `videoWebSearch: "true" \| "false"`） | 不支持 |
| **原生音频默认值** | **`default: false`**（支持开启） | **`default: false`**（支持开启） |

- **必防无声坑**：`seedance-2.5` 与 `seedance-2.5-flash` 的 `generateAudio` 默认都关闭！凡包含对白、口型、碰撞拟音或现场声景的镜头，配置节点时**必须显式设置 `generateAudio: "true"`**。
- **严禁未开放参数**：`canvas.node.configure` 不提供独立多镜数组参数，**严禁在正文写或传 `multi_prompt`、`multi_shot`、`shot_type`，也勿传负数秒数**；多镜统一用清晰镜头编号或时间步进写在正文中，需更精细表演控制时配合加载 `seedance-clip-writer`。

## 2. 最优工作流：480p 试样锁表演 → 升清成片

1. **多图参考 + 双锚命名**：在画布连线并通过 `@[node:id]` 引用上游锚点，同时在正文双写编号与对象名（如 `@图片1（林晚定妆）`、`@场景图2（雨夜古巷）`），绝不只写孤立编号。
2. **首轮 480p 试样过表演**：复杂打戏、多角色调度或情绪反转镜先选 `seedance-2.5` 配 `vquality: "480p"` **并显式开启 `draft: "true"`**（需要原声另传 `generateAudio: "true"`）生成低价样片；审片过关（人物不飘、视线不跑、嘴型幅度自然）后再通过 `videoDraftTaskId` + `videoEditOperation: "draft_to_final"`（或桌面端「转 1080P 成片」，二次计费）输出 `1080p`，也可走 `canvas.media.upscale` 通用 AI 超分（另计费）。
3. **直出高分辨单镜**：构图明确、静态首帧稳固时再选 `seedance-2.5-flash`（支持 `2k`/`4k`）一次性产出高清成片。

## 3. 提示词结构模板

```text
9:16 竖屏电影写实质感。镜头 1（0-2s）：中近景，雨水顺着霓虹招牌滴落，@[node:char1]（女主）低头看手中碎裂怀表，眼神瞬间凝住。镜头 2（2-5s）：微推至面部近景，她缓缓抬眼直视镜头外对手，声线冷冽克制，说：“三年前我就说过，你会回来。”全员自然呼吸微动不站桩，地面水洼倒影随脚步泛起涟漪；环境声为细雨与远街车流，无背景音乐，无画面文字与字幕。
```
