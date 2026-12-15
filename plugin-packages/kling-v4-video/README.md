# Kling Video 4.0 / 4.5 Preview

该目录是 BeefTV 声明式协议插件源码，适配可灵 AI（Kling AI）新一代 Kling 4.0、Kling 4.0 Flash 与 Kling 4.5 Preview 视频生成接口（Bearer API Key 鉴权、`POST /text-to-video/{{model}}`、`POST /image-to-video/{{model}}`、`POST /omni-video/{{model}}`、`POST /draft-to-video/kling-4.5-preview` 与 `GET /tasks?task_ids=...`）。

- `kling-4.0` / `kling-4.0-flash`：支持 3–30 秒（Flash 3–20 秒）原生音画同步视频、720p / 1080p / 4K 与 10-bit HDR、首帧/多中间帧/尾帧关键帧控制，以及图片、参考视频、视频编辑、主体库（`elements`）与音色库（`voices`）全能参考。
- `kling-4.5-preview`：支持 3–45 秒（或省略时长由模型智能决定）连续叙事、480p 样片预演与 14 天内基于样片输出 ID 转 1080p 正片（`POST /draft-to-video/kling-4.5-preview`）、首帧及可选尾帧图生，以及 `prompt_mode`（`director` / `precision`）。

完整接口见 [docs/interface.md](docs/interface.md)。
