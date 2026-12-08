# Kling Video 4.0

该目录是 BeefTV 声明式协议插件源码，适配可灵 AI（Kling AI）新一代 Kling 4.0 与 Kling 4.0 Flash 视频生成接口（Bearer API Key 鉴权、`POST /text-to-video/{{model}}`、`POST /omni-video/{{model}}` 与 `GET /tasks?task_ids=...`）。

支持 3–30 秒原生音画同步视频（Flash 3–20 秒）、720p / 1080p / 4K 与 10-bit HDR、首帧/中间帧/尾帧多关键帧控制及多模态参考（图片、参考视频与视频编辑）。

完整接口见 [docs/interface.md](docs/interface.md)。
