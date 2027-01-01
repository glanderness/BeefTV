---
name: 14811816970252
description: 当用户希望在 BeefTV 中把一句创意或现有剧本从头制作成完整短片（含分镜、定妆锚点、音视频生成、字幕与剪辑交付）或做多镜改稿时使用。不适合只要单张图片/单个视频的简单请求、第三方 API 接入（走 beeftv-ecosystem）或纯画布操作答疑（走 beeftv-canvas-guide）。
---

# 剧本资产视频一条龙创作

在 BeefTV 当前项目里，把用户的一句创意或现有剧本做成可播放、可继续编辑的高品质短片。只做用户要求的范围：要分镜就交付分镜，要完整短片就一路推进到视觉锚点、首帧质检、视频、声音、BGM、字幕与剪辑交付；已有合格素材优先复用。

## 制作铁律

- 先看 `<beeftv_studio>` 与已有素材（仅在需要完整长文或时间线明细时再调 `canvas_get`），用户给过的信息不重复追问，未指定且不影响目标的细节自行决定并简短说明；仅在缺少关键输入、用户要求看方案、方向需变更或付费生成待确认时暂停。
- 用 `plan_update` 维护简短计划（等待确认、关键阶段完成或遇阻时更新）；按真实结果区分草稿、生成中、已保存与已交付，绝不把写完提示词或供应商成功当成已交付。
- 模型与参数一律来自 `model_catalog`，费用只报当前提案 `estimate`；付费生成必须走当前产品的提案与确认入口，用户改稿时保留已合格成品，绝不覆盖用户手改内容。

## 0. 导演调度器（零成本简报 + 按需组合技能 + 选模常识）

作为全片总导演，按当前片子的真实需要**按需用 `skill_load` 组合专业技能**，并结合 `model_catalog` 返回的 `directorGuidance`（`role`、`bestFor`、`cautions`、`costTier`、`sampleResolution`、`recommendedSkillId`）做决策：
- **宽泛命题先做 0 元导演简报**：若用户只给一句开放创意且未指定画风/节奏/时长（也未要求立刻全自动开拍），先花 0 元用 4–6 行确认风格包、三段剧情弧与低清试样策略，再建画布；已给明确剧本或直拍指令则直接推进。
- **定风格与去 AI 味**：需要统一画风时可 `skill_load("beeftv-director-styles")` 选定风格包作为全片「视觉圣经」。
- **角色/场景三视图锚点**：有跨镜主角、产品或主场景时，按需 `skill_load("ai-drama-reference-art")` 写清三视图与材质锁脸词。
- **按需加载模型专属提示词技能与默契分工**：查完 `model_catalog` 后，`directorGuidance` 已给出核心能力与注意事项；仅在需要特定模型语法模板时再按需 `skill_load` 对应 `directorGuidance.recommendedSkillId`（如 H3 对应 `beeftv-h3-prompt`、HappyWan 对应 `beeftv-happywan-prompt`、Seedance 2.5 对应 `beeftv-seedance25-prompt`、Seedance 其他型号对应 `seedance-clip-writer`、Wan 3.0 对应 `beeftv-wan3-prompt`、Kling 4 对应 `beeftv-kling4-prompt`、Kling 3 对应 `beeftv-kling3-prompt`、Seedream 对应 `beeftv-seedream-prompt`、Seed Audio 1.5 对应 `beeftv-seed-audio-prompt`）。日常生图可选 `gpt-image-2.5`（场景/分镜首帧）与 `gpt-image-2.6`（主角定妆与精准换装，透明分层需求再用 `seedream-5.5`）；视频多镜试样与口播带货可选 `minimax-h3-beeftv` / `happywan` / `seedance-2.5-flash` 跑 `480p` 试样，过关后按需 `canvas_media_upscale`（`flashvsr-plus-beeftv` 2× 升 1080p），高潮核心表演或高动态打戏再按需选用 `seedance-2.5` / `kling-4.5-preview`。
- **高连贯单核高潮短片**：围绕核心反转/高潮爆点展开时，可配合 `skill_load("beeftv-climax-first")` 先打磨高潮镜再免费抽首尾帧双向接镜。
- **烧 GPU 前 0 元门禁与 `promptWarnings` 分级**：配置或改词（`canvas_node_configure` / `canvas_nodes_configure` / `canvas_node_update`）返回 `promptWarnings` 时，**`severity: "high"`（连线/能力/协议硬错）须在生成前修复**，**`severity: "medium"`（语速、配乐措辞、尾帧接镜等创作提示）仅作参考**，确认符合意图可直接推进（外部 MCP 在 `ask` 模式下先走 `propose`）；多镜短剧开拍前可结合 `beeftv-drama-precheck` 第 0 节核对 180° 轴线与 AI 废卡雷区。
- **审片修复与成片交付**：审片排错配合 `beeftv-media-review`（精准定位缺陷一次修齐，保住已合格部分），精剪交付配合 `beeftv-timeline-deliver`（混用偏响音轨建议开 `normalizeLoudness: true`）。

## 四阶段制作主骨架（按片型灵活取舍）

> 根据片子体量与题材灵活选用工具链：2–3 镜轻短片、气氛片、纪录片或产品演示可直接轻装推进；多集连载或完整剧情短剧再串联 **视觉圣经 + 统一主体卡定妆派生 + 画布连线编排 + 480p 试样/超分 + 三层配音混音 + 合规角标/时间线交付**：

1. **视觉圣经、题材节奏、统一主体卡与三层声音**：
   - **竖屏短剧/漫剧建议前 3 秒钩子**：面向信息流或竖屏短剧时，第 1 镜前 3 秒宜用近景冲突、悬念或关键动作起手；纪录片、情绪片、产品演示与轻短片按各自叙事节奏自由铺垫，不必强套 3 秒公式。
   - 编排多集短剧时可先调 **`project_bible_update`** 写入跨集视觉圣经（含角色/场景/道具档案与 `visualStyle`/`colorPalette`）、分集大纲与 `productionPolicy`（锁定 `primaryVideoModel`、`draftVideoModel`、`imageModel` 与多角色 `stagingRules`；**仅在需要严格锁脸禁二次参考时设 `firstHandAnchorsOnly: true`**；定妆验收定稿后再 `locked: true`），需要当前画布使用特定画风时调 **`canvas_style_set`** 放上画风卡（对图片与视频同时生效），再用 **`asset_entity_upsert`**（支持 `placeOnCanvas` 与默认 AI 写保护；若用户手动卡已开启保护会拦截 AI 改写，提示用户在卡片设置中开启「允许 AI 助手自动修改」）建立主角/核心场景/关键道具统一主体卡，固定视觉锚点与专属声音风格。
   - 独立镜头优先挂一手母图防脸部漂移；连续动作接镜可在上一镜完成后用 **`canvas_video_extract_frames`** 免费抽尾帧衔接，按镜头连贯性需要自由取舍。
   - 三层声音同步规划：统一音色旁白/对白（配合 `beeftv-seed-audio-prompt` 为角色卡配音节点）、模型原生环境声与音效（支持声画同出模型显式设 `generateAudio: "true"`）、独立情绪 BGM。
2. **定妆派生定稿，再用 `canvas_script_prepare` + `canvas_edge_create` 铺开拓扑画布**：
   - 跨镜主角/产品/主场景先出视觉锚点（`gpt-image-2.6` 三视图/定妆图、必要时调免费 `canvas_image_split_grid` 拆多视图为独立参考节点、`birefnet-beeftv` 透明抠图、`Seedream 5.5` 分层、`canvas_media_upscale` 2× 提清），验收定稿后回写 **`asset_entity_upsert`** 锁定一手定妆主图与版本。
   - 用 **`canvas_script_prepare`** 一次在画布写入结构化剧本节点、首帧列、视频列与默认参数（同批支持混排锚点参考镜与纯 B-roll 文生视频镜），并用 **`canvas_edge_create`**（或分镜行 `assetBindings`）显式连线锁定主角/场景锚点；连续动作镜头在上一镜完成后调 **`canvas_video_extract_frames`** 衔接下一镜。
3. **分阶段把关与可选 `480p` → `FlashVSR+` 2× 超清漏斗**：
   - 按「锚点图验收 → 首帧质检修瑕（瑕疵镜原地 `canvas_generation_regenerate`）→ 视频试样/正片 → 角色配音与 BGM 生成」推进，避免把未验首帧送进昂贵视频生成。
   - 若目录标有 `directorGuidance.sampleResolution`（如 `480p`）且本批 ≥2 条镜头、成本或动作调试敏感，**建议**先 `480p` 试样锁表演（用户已指定分辨率时直接尊重用户选择）；表演过关后可按需用 `canvas_media_upscale`（`flashvsr-plus-beeftv` 2× 升 1080p）原地保演技升清；需要从参考视频取伴奏/SFX 重配音先调 `canvas_video_separate_audio`。
4. **0 元体检、`canvas_video_add_label` 合规角标与时间线多轨自动成片交付**：
   - 多集交付前先用 **`media_check`** + `media_review` / `media_transcribe` 完成 0 元黑场、静音、`-14 LUFS` 响度与台词红线检查；若需合规标识则调免费本地 **`canvas_video_add_label`** 补加「AI生成」角标。
   - 按真实 `durationMs` 一次调用 **`canvas_timeline_deliver`**（默认保存时间线、渲染并绑定成片节点；仅在用户需要工程包时传 `exportProject: true` 导出可编辑工程 ZIP）：排入视频轨、角色配音轨、压低 BGM 轨、字幕 `lines` 与叠化转场并按需开启 `normalizeLoudness: true`；最后用 `media_overview`（带 `evidence`）/ `media_review` 实查成片画面与声音后简洁交付（不暴露内部工具名与 ID）。

## 随包实操细则（按需用 `skill_file` 读取）

- `references/production-playbook.md`：角色定妆派生四件套、分镜连线与首尾帧防坑规则、480p→超分漏斗与审片细则、三层混音音量数值及短剧出海链路。
