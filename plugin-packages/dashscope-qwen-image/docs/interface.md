# DashScope Qwen / Wan Image 接口字段

## 协议身份

- 插件 ID：`dashscope-qwen-image`。
- Provider ID：`dashscope-qwen-image`。
- 能力：`image`。
- 默认 Base URL：`https://dashscope.aliyuncs.com`（中国北京节点；如使用国际版/新加坡等其他区域的 API Key，请在通道设置中改为对应区域网关地址）。
- 鉴权驱动：`bearer`。
- 创建：`POST /api/v1/services/aigc/image-generation/generation`（`originPath: true`，请求头 `X-DashScope-Async: enable`）。
- 查询：`GET /api/v1/tasks/{{taskId}}`（`originPath: true`）。

## 配置字段

| 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `apiKey` | secret | 是 | 阿里云百炼 API Key |

## 统一字段映射

| 统一字段 | 类型 | 必填 | 上游映射 | 说明 |
| --- | --- | --- | --- | --- |
| `model` | string | 是 | `model` | 图片模型 ID（如 `qwen-image-3.0-pro`、`qwen-image-2.1-pro`、`qwen-image-2.1-turbo`、`wan2.7-image-pro`）。 |
| `prompt` | string | 是 | `input.messages[0].content[].text` | 图片提示词。 |
| `images` | media[] | 否 | `input.messages[0].content[].image` | 参考图或编辑源图，优先发送 Base64 Data URL。 |
| `imageCount` | integer | 否 | `parameters.n` | 输出数量（1–6；省略或 ≤0 时按 1 处理）。 |
| `aspectRatio` | string | 否 | `parameters.size` | 比例或尺寸，转换为 DashScope `宽*高` 格式。支持的比例与尺寸见下方说明；未命中预设时省略 `size` 字段。 |
| `output.options.transparent` | string / boolean | 否 | `parameters.force_rgba` | 传 `"true"` 或 `true` 时自动开启透明背景 PNG 输出（`force_rgba: true`），并与 `consistent_edit` 互斥（同时开启时优先 `force_rgba` 并自动忽略 `consistent_edit`）。 |
| `watermark` | boolean | 否 | `parameters.watermark` | 是否添加水印。 |
| `providerOptions` | object | 否 | `parameters.*` | 插件命名空间 `providerOptions["dashscope-qwen-image"]` 下的厂商扩展字段。 |

### 支持的 `aspectRatio` 预设

- 比例：`1:1`（`1024*1024`）、`3:4`（`960*1280`）、`4:3`（`1280*960`）、`2:3`（`1024*1536`）、`3:2`（`1536*1024`）、`9:16`（`864*1536`）、`16:9`（`1536*864`）。
- 像素尺寸（小写 `x`）：`1024x1024`、`2048x2048`、`1024x1536`、`1536x1024`、`1024x1280`、`1280x1024`、`960x1280`、`1280x960`、`864x1536`、`1536x864`。
- 其他值（如 `21:9` 或 `1024*1024`）不会报错，而是省略 `parameters.size` 交由上游决定。

## Provider 扩展参数（`providerOptions["dashscope-qwen-image"]`）

> 在 BeefTV 官方渠道的画布节点配置（`canvas.node.configure`）中，扩展参数统一写在 `imageControls` 对象下，透明背景写在 `transparentBackground`；在自带百炼 Key 插件直调时，则填入 `providerOptions["dashscope-qwen-image"]`。

| 参数键 | 类型 | 默认值 | 枚举 / 范围 | 含义与适用范围 |
| --- | --- | --- | --- | --- |
| `prompt_extend` | boolean | `true` | `true` / `false` | 是否开启提示词改写（省略时默认 `true`）。 |
| `prompt_extend_mode` | string | 省略 | `direct` / `agent` | 改写模式（仅在支持改写模式的模型且 `prompt_extend: true` 时传入）。 |
| `enable_thinking` | boolean | `false` | `true` / `false` | 改写思考开关（仅在 `prompt_extend: true` 时生效，省略时默认 `false`）。 |
| `consistent_edit` | boolean | 省略 | `true` / `false` | 持续一致编辑（需传参考图）。**与透明背景（`force_rgba` / `output.options.transparent`）互斥**：同时开启时优先保留透明背景并自动忽略 `consistent_edit`。 |
| `force_rgba` | boolean | 省略 | `true` / `false` | 透明背景 PNG（RGBA）输出。未显式填写时跟随 `output.options.transparent`（`"true"` 或 `true`）。与 `consistent_edit` 互斥。 |
| `negative_prompt` | string | 省略 | 字符串 | 负向提示词（建议不超过 500 字）。 |
| `seed` | integer | 省略 | 非负整数 | 随机种子。 |

## 响应与错误

插件把上游 `output.task_id`、`output.task_status`（兼容顶层 `task_status`/`status`）、`output.choices[].message.content[].image`（同时兼容 `output.results`、`output.image_url`、`data` 及 `data:` 内联图）与 `usage` 映射为统一结果。临时媒体 URL 标记为 ephemeral，由宿主立即下载持久化。HTTP 错误、业务 `code`/`output.code` 及 `FAILED`/`UNKNOWN` 状态均保持失败语义，不会把未知任务状态当成排队中而无限轮询至超时。

## 兼容边界

百炼多模态图像异步端点（`/api/v1/services/aigc/image-generation/generation`）。文生图与图生图共用同一入口：不传 image 为文生图，传 1–10 张（`qwen-image-2.1` 系列）或 1–3 张（`qwen-image-3.0` 系列）image 为图生图。如需官方推荐的同步多模态接口（或调用仅支持同步的 `qwen-image-2.0` 系列），请在插件市场搜索并改用 `dashscope-qwen-image-sync`。

<!-- BEEFTV_PLUGIN_MANIFEST_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "beeftv.plugin/v2",
  "id": "dashscope-qwen-image",
  "name": "DashScope Qwen / Wan Image",
  "version": "2.1.0",
  "author": "影策 / Open AI Canvas contributors",
  "description": "DashScope Qwen / Wan Image 异步图像生成与编辑协议插件。",
  "permissions": [
    "generation.run",
    "media.read"
  ],
  "configuration": {
    "fields": [
      {
        "name": "apiKey",
        "type": "secret",
        "label": "API Key",
        "required": true
      }
    ]
  },
  "contributes": {
    "providers": [
      {
        "id": "dashscope-qwen-image",
        "label": "DashScope Qwen / Wan Image",
        "capabilities": [
          "image"
        ],
        "scopes": [
          "admin.system-channel",
          "user.custom-channel",
          "canvas",
          "creation",
          "agent"
        ],
        "baseUrl": "https://dashscope.aliyuncs.com",
        "requiresPublicMediaUrls": false,
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "model",
            "description": "图片模型 ID（如 qwen-image-3.0-pro、qwen-image-2.1-pro、qwen-image-2.1-turbo、wan2.7-image-pro）。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": true,
            "mapping": "input.messages[0].content[].text",
            "description": "图片提示词。"
          },
          {
            "name": "images",
            "type": "media[]",
            "required": false,
            "mapping": "input.messages[0].content[].image",
            "description": "参考图或编辑源图，优先发送 Base64 Data URL。"
          },
          {
            "name": "imageCount",
            "type": "integer",
            "required": false,
            "mapping": "parameters.n",
            "description": "输出数量（1–6）。"
          },
          {
            "name": "aspectRatio",
            "type": "string",
            "required": false,
            "mapping": "parameters.size",
            "description": "比例（1:1/3:4/4:3/2:3/3:2/9:16/16:9）或像素尺寸（1024x1024/2048x2048/1024x1536/1536x1024/1024x1280/1280x1024/960x1280/1280x960/864x1536/1536x864），转换为 DashScope 宽*高 格式；未命中时省略 size。"
          },
          {
            "name": "providerOptions",
            "type": "object",
            "required": false,
            "mapping": "parameters.*",
            "description": "填入 providerOptions[\"dashscope-qwen-image\"] 下的扩展字段（prompt_extend、prompt_extend_mode、enable_thinking、consistent_edit、force_rgba、negative_prompt、seed）。"
          },
          {
            "name": "output.options.transparent",
            "type": "string|boolean",
            "required": false,
            "mapping": "parameters.force_rgba",
            "description": "传 \"true\" 或 true 开启透明背景 PNG 输出；与 consistent_edit 互斥（冲突时优先 force_rgba 并省略 consistent_edit）。"
          },
          {
            "name": "watermark",
            "type": "boolean",
            "required": false,
            "mapping": "parameters.watermark",
            "description": "是否添加水印。"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/api/v1/services/aigc/image-generation/generation",
          "contentType": "application/json",
          "body": {
            "model": {
              "$ref": "request.model"
            },
            "input": {
              "messages": [
                {
                  "role": "user",
                  "content": {
                    "$concatArrays": [
                      {
                        "$map": {
                          "from": {
                            "$sortByOrder": {
                              "$ref": "request.images"
                            }
                          },
                          "as": "media",
                          "in": {
                            "image": {
                              "$coalesce": [
                                {
                                  "$ref": "media.dataUrl"
                                },
                                {
                                  "$ref": "media.url"
                                }
                              ]
                            }
                          }
                        }
                      },
                      [
                        {
                          "text": {
                            "$ref": "request.prompt"
                          }
                        }
                      ]
                    ]
                  }
                }
              ]
            },
            "parameters": {
              "size": {
                "$omitEmpty": {
                  "$switch": {
                    "cases": [
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "1:1"
                          ]
                        },
                        "then": "1024*1024"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "3:4"
                          ]
                        },
                        "then": "960*1280"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "4:3"
                          ]
                        },
                        "then": "1280*960"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "2:3"
                          ]
                        },
                        "then": "1024*1536"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "3:2"
                          ]
                        },
                        "then": "1536*1024"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "9:16"
                          ]
                        },
                        "then": "864*1536"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "16:9"
                          ]
                        },
                        "then": "1536*864"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "1024x1024"
                          ]
                        },
                        "then": "1024*1024"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "2048x2048"
                          ]
                        },
                        "then": "2048*2048"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "1024x1536"
                          ]
                        },
                        "then": "1024*1536"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "1536x1024"
                          ]
                        },
                        "then": "1536*1024"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "1024x1280"
                          ]
                        },
                        "then": "1024*1280"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "1280x1024"
                          ]
                        },
                        "then": "1280*1024"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "960x1280"
                          ]
                        },
                        "then": "960*1280"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "1280x960"
                          ]
                        },
                        "then": "1280*960"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "864x1536"
                          ]
                        },
                        "then": "864*1536"
                      },
                      {
                        "when": {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "1536x864"
                          ]
                        },
                        "then": "1536*864"
                      }
                    ],
                    "default": null
                  }
                }
              },
              "n": {
                "$if": {
                  "condition": {
                    "$gt": [
                      {
                        "$toInt": {
                          "$ref": "request.imageCount"
                        }
                      },
                      0
                    ]
                  },
                  "then": {
                    "$toInt": {
                      "$ref": "request.imageCount"
                    }
                  },
                  "else": 1
                }
              },
              "prompt_extend": {
                "$coalesce": [
                  {
                    "$ref": "request.providerOptions.dashscope-qwen-image.prompt_extend"
                  },
                  true
                ]
              },
              "prompt_extend_mode": {
                "$omitEmpty": {
                  "$ref": "request.providerOptions.dashscope-qwen-image.prompt_extend_mode"
                }
              },
              "enable_thinking": {
                "$coalesce": [
                  {
                    "$ref": "request.providerOptions.dashscope-qwen-image.enable_thinking"
                  },
                  false
                ]
              },
              "consistent_edit": {
                "$omitEmpty": {
                  "$if": {
                    "condition": {
                      "$or": [
                        {
                          "$eq": [
                            {
                              "$ref": "request.providerOptions.dashscope-qwen-image.force_rgba"
                            },
                            true
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.output.options.transparent"
                            },
                            "true"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.output.options.transparent"
                            },
                            true
                          ]
                        }
                      ]
                    },
                    "then": null,
                    "else": {
                      "$ref": "request.providerOptions.dashscope-qwen-image.consistent_edit"
                    }
                  }
                }
              },
              "force_rgba": {
                "$omitEmpty": {
                  "$coalesce": [
                    {
                      "$ref": "request.providerOptions.dashscope-qwen-image.force_rgba"
                    },
                    {
                      "$if": {
                        "condition": {
                          "$or": [
                            {
                              "$eq": [
                                {
                                  "$ref": "request.output.options.transparent"
                                },
                                "true"
                              ]
                            },
                            {
                              "$eq": [
                                {
                                  "$ref": "request.output.options.transparent"
                                },
                                true
                              ]
                            }
                          ]
                        },
                        "then": true,
                        "else": null
                      }
                    }
                  ]
                }
              },
              "negative_prompt": {
                "$omitEmpty": {
                  "$ref": "request.providerOptions.dashscope-qwen-image.negative_prompt"
                }
              },
              "seed": {
                "$omitEmpty": {
                  "$ref": "request.providerOptions.dashscope-qwen-image.seed"
                }
              },
              "watermark": {
                "$omitEmpty": {
                  "$ref": "request.watermark"
                }
              }
            }
          },
          "headers": {
            "X-DashScope-Async": "enable"
          },
          "originPath": true
        },
        "poll": {
          "method": "GET",
          "path": "/api/v1/tasks/{{taskId}}",
          "originPath": true
        },
        "response": {
          "taskId": {
            "$coalesce": [
              {
                "$ref": "response.output.task_id"
              },
              {
                "$ref": "response.task_id"
              },
              {
                "$ref": "taskId"
              }
            ]
          },
          "status": {
            "$coalesce": [
              {
                "$ref": "response.output.task_status"
              },
              {
                "$ref": "response.task_status"
              },
              {
                "$ref": "response.status"
              },
              "pending"
            ]
          },
          "message": {
            "$coalesce": [
              {
                "$ref": "response.output.message"
              },
              {
                "$ref": "response.message"
              }
            ]
          },
          "images": {
            "$coalesce": [
              {
                "$flatMap": {
                  "from": {
                    "$ref": "response.output.choices"
                  },
                  "as": "choice",
                  "in": {
                    "$map": {
                      "from": {
                        "$ref": "choice.message.content"
                      },
                      "as": "item",
                      "in": {
                        "$omitEmpty": {
                          "$ref": "item.image"
                        }
                      }
                    }
                  }
                }
              },
              {
                "$ref": "response.output.results"
              },
              {
                "$ref": "response.output.image_url"
              },
              {
                "$ref": "response.data"
              }
            ]
          },
          "usage": {
            "$ref": "response.usage"
          },
          "errorPaths": [
            "code",
            "output.code"
          ],
          "resultEphemeral": true,
          "messagePaths": [
            "message",
            "output.message"
          ]
        }
      }
    ]
  },
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>"
}
```
<!-- BEEFTV_PLUGIN_MANIFEST_END -->
