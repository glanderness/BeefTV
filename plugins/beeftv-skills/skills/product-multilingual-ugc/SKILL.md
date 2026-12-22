---
name: product-multilingual-ugc
description: 当用户基于 1–3 张商品实拍图（可选商品链接）制作真人手持定妆首帧、按 15 秒 TikTok 三拍公式跑 480p 三版 5 秒钩子 A/B 试样并扩展多语种原生口播带货矩阵时使用。不适合剧情微短剧（走 14811816970252）或纯口播原片精剪（走 talking-head-auto-edit）。
---

# 产品图多语种 UGC 带货工作流

本技能面向出海电商与品牌投流场景：基于用户提供的 1–3 张商品实拍图（可选补充商品页链接或卖点说明），先锁商品外观生成真人手持定妆首帧，按 **15 秒 TikTok 3 拍带货公式** 先用 `480p` 并行跑 3 版 5 秒开头钩子 A/B 试样，选中优胜方向后升 `768p` / `1080p` 并扩展多语种原生口播带货矩阵。

## 1. 读图锁定产品锚点与模型能力

1. 对画布上的 1–3 张商品图调用 `media.overview` 与 `media.inspect`（需要核对包装文字、Logo 或接口细节时使用 `imageCrop` 局部放大），如实记录产品外形、配色、材质、比例与印刷文字，绝不脑补图片中不存在的外观。
2. 若用户提供了商品页链接或竞品信息，先调用 `web.fetch` / `web.search` 提炼核心卖点、痛点场景与信任背书。
3. 调用 `model.catalog` 确认当前可用的视频模型与生图模型：
   - **真人手持定妆与商品场景首帧默认优选 `gpt-image-2.5` / `gpt-image-2.6`**（仅在需要透明抠图层 `layers` 时改用 `seedream-5.5` 或免费抠图）；
   - **多语原生口播首选 `minimax-h3-beeftv`**（支持 `reference_to_video` 多参考、`480p` / `768p`、`5–15` 秒与原生音画，配 `beeftv-h3-prompt`）；
   - **长段多机位示范 / 原片换商品** 可搭配 `happywan`（`replace_element` ≤45s，配 `beeftv-happywan-prompt`）或 `seedance-2.5-flash`（高速质感出片，务必显式设 `generateAudio: "true"`，配 `beeftv-seedance25-prompt`）。
4. 明确首发语种、待扩展的出海语种矩阵（如英文、西语、日语、泰语、阿拉伯语等）、目标画幅（短视频默认 `9:16`）与目标主播画像，调用 `project.bible.update` 锁定商品外观与主播风格。

## 2. 制作真人手持定妆首帧（保证商品不走形）

1. 在画布创建 1–2 个图片节点，用 `canvas.edge.create` 把用户上传的商品实拍图连入生图节点，生成贴近真实 TikTok / Reels 手机自拍质感的「真人手持产品定妆图」（自然室内光、清晰露出产品正面与手部握持比例，避免硬广棚拍感）。
2. 生图完成后调用 `media.overview` / `media.inspect` 核对商品外形、颜色与标识是否和原图一致；有变形先原地 `canvas.generation.regenerate` 修准，再进入视频阶段。

## 3. 15 秒 TikTok 三拍带货公式 + 480p 三版 5 秒钩子 A/B 测

完整转化成片严格按 **「15 秒 3 拍节奏」** 设计：
- **第 1 拍（0–3s｜黄金停滑钩子）**：紧贴生活高频痛点或反差演示，开场第一句话直击结果，镜头贴脸/近手抓取注意力；
- **第 2 拍（3–10s｜上手实测与质感证据）**：大特写推近展示材质、流体/功能起效过程或对比前后差异，商品主体居中防畸变；
- **第 3 拍（10–15s｜真人种草证言与 CTA）**：切回主播真诚微笑眼神交流，给出清晰购买引导并预留 0.5 秒气口。

实操执行步骤：
1. 基于第 1 拍设计 **3 个不同转化角度的 5 秒开头钩子脚本**：
   - **版本 A（痛点直击）**：前 2 秒抛出高频烦恼并立刻举出产品给出解法；
   - **版本 B（实测反差 / 开箱演示）**：近景动手展示产品核心功能或质感细节；
   - **版本 C（场景共鸣 / 口碑种草）**：以第一人称朋友安利口吻快速建立信任。
2. 在画布并排创建 3 个视频节点，用 `canvas.edge.create` 同时连入商品原图与真人手持定妆图（走全能参考 `reference_to_video` 锁商品与人物一致）。
3. 调用 `canvas.nodes.configure` 统一设置：`vquality: "480p"`、`seconds: "5"`、`size: "9:16"`（按目标平台）、`generateAudio: "true"`。按对应模型提示词规范写清手机手持微抖、眼神交流、手部展示动作与真实室内声底，将首发语种口播台词写在引号中并标明自然语速与语气（5 秒内留出起止气口）。
4. 调用 `generation.estimate` 向用户展示 3 版 480p 试样费用，直接调用 `canvas.generation.submit` 并行提交并等待出片（外部 MCP 在 `ask` 模式下先走 `canvas.generation.propose` 批准后再 `submit` 并 `task.wait`）。
5. 试样完成后用 `media.overview`（带 `evidence`）逐条核对商品保真度、口型自然度与语音清晰度，呈报给用户选出优胜钩子。

## 4. 优胜版升 768p + 多语种原生口播矩阵扩产

1. 将用户选中的优胜版本（按需扩展至 `10–15` 秒完整三拍「钩子 + 实测证据 + CTA」结构）用 `canvas.nodes.configure` 升至 `vquality: "768p"`（或对应模型更高清档位）。
2. 为目标多语种矩阵创建并行视频节点，**复用同一组商品原图与定妆图参考连线**，仅把提示词中的口播台词、口音与本地消费习惯本土化改写，继续以 `generateAudio: "true"` 直接用原生音画同出生成各语种成片（口型与语气原生匹配，无需外接换嘴型步骤）。
3. 调用 `generation.estimate` 确认批量费用后提交并 `task.wait`；如某语种需要单独压低环境声或叠加品牌背景音，可用 `canvas.video.separate_audio` 拆轨微调。

## 5. 多语种字幕烧录与分语种成片交付

1. 按 `beeftv-timeline-deliver` 规范读取每个语种视频节点的真实 `metadata.durationMs`，先跑免费 `media.transcribe` 对齐出声时间轴，通过 `canvas.timeline.update` / `canvas.timeline.deliver` 为各语种分别编排时间线并开启 `burnSubtitles: true`，字幕用 `lines` 字符串数组控制合理断行，避开竖屏底部按钮区与产品展示区。
2. 对每个语种成片调用 `media.overview` 与 `media.check` 确认无黑帧、字幕显示完整无乱码方框、人声电平清晰平衡，成片已直接绑定到画布节点；按需用 `canvas.project.export` 导出可编辑工程 ZIP，或用 `file.export` 导出多语种 `.srt` 字幕与带货文案。
