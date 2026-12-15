# Kling Video 4.0 / 4.5 Preview 接口字段

> **两种接入方式区分**：本插件用于**自带可灵 API Key 直连可灵官方接口**（BYOK）；直连时 4.5 Preview 样片转正片的 `draft_id` / `draft_task_id` 须填上游查询结果里的 **`outputs[0].id`**（样片输出 ID）。如果你是通过 BeefTV 官方云端算力（`https://beeftv.cn/v1/media/tasks`）调用，`options.draft_task_id` 直接传 BeefTV 返回的样片任务 ID（`task_...`），服务端会自动换算。

## 协议身份

- 插件 ID：`kling-v4-video`。
- Provider ID：`kling-v4-video`。
- 能力：`video`。
- 默认 Base URL：`https://api-beijing.klingai.com`。
- 鉴权驱动：`bearer`（新版可灵开发者平台单 API Key，格式 `api-key-kling-...`，在桌面版「设置 → 模型渠道 → 添加自定义渠道」安装本插件后填入）。
- 创建：
  - `kling-4.0` / `kling-4.0-flash`：纯文本走 `POST /text-to-video/{model}`；纯关键帧（未指定固定画幅与原声模式）走 `POST /image-to-video/{model}`；含参考图、参考/编辑视频、主体、音色或显式画幅/原声参数走 `POST /omni-video/{model}`。
  - `kling-4.5-preview`：纯文本走 `POST /text-to-video/kling-4.5-preview`；首帧或首+尾帧图生走 `POST /image-to-video/kling-4.5-preview`（文生与图生均支持输出 `480p` 样片）；携带 `extra.draft_task_id` 或 `providerOptions.kling-v4-video.draft_id`（填已完成 480p 样片任务返回中 `outputs[0].id`，14 天内有效）走 `POST /draft-to-video/kling-4.5-preview`（仅输出 `1080p`）。
  - 全部端点均为根路径（无 `/v1`），兼容带供应商前缀的模型写法（如 `kling/kling-4.5-preview`）。
- 查询：`GET /tasks?task_ids={{taskId}}`。

## 配置字段

| 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `apiKey` | secret | 是 | 新版可灵开发者平台单 API Key (`api-key-kling-...`) |

## 统一字段映射

| 统一字段 | 类型 | 必填 | 上游映射 | 说明 |
| --- | --- | --- | --- | --- |
| `model` | string | 是 | URL path `{model}` | `kling-4.0`、`kling-4.0-flash` 或 `kling-4.5-preview`。 |
| `prompt` | string | 条件必填 | `prompt` / `contents[0].text` | 文生与图生必填；样片转正片（`draft_to_final`）不发送 `prompt`。`kling-4.0` 全能参考可用 `@first_frame_1` / `@middle_frame_1` / `@image_1` / `@last_frame_1` / `@video_1` / `@element_1` / `@voice_1` 引用素材；`kling-4.5-preview` 建议直接用自然语言描述首尾帧变化（或按 `id` 引用）。 |
| `images` | media[] | 否 | `contents` (`first_frame`/`middle_frame`/`refer_image`/`last_frame`) | 支持 JPG / PNG，单图 ≤30MB，宽高 ≥300px、宽高比 2:5–5:2。`kling-4.0` 最多 10 张；`kling-4.0-flash` 仅首帧与参考图；`kling-4.5-preview` 仅首帧或首+尾帧（最多 2 张，不支持仅尾帧、中间帧或参考图；单张未标角色图自动作为首帧）。 |
| `videos` | media[] | 否 | `contents` (`feature_video`/`base_video`) | 参考视频或待编辑视频（最多 5 段，需公开 URL；`kling-4.5-preview` 不支持）。 |
| `duration` | integer | 否 | `settings.duration` | 整数秒：`kling-4.0` 为 3–30，`kling-4.0-flash` 为 3–20，`kling-4.5-preview` 为 3–45（直连插件中省略或传 `-1` 时不传 `settings.duration`，由可灵模型按提示词或默认 30 秒生成）。 |
| `aspectRatio` | string | 否 | `settings.aspect_ratio` | `21:9` / `16:9` / `9:16` / `1:1` / `4:3` / `3:4` / `adaptive`（`kling-4.5-preview` 文生默认 `adaptive`，图生自动跟随首帧画幅不发此字段；`kling-4.0` 文生默认 `16:9`）。 |
| `resolution` | string | 否 | `settings.resolution` | 直连官方接口：`kling-4.0` 支持 `720p` / `1080p`（默认）/ `4k`（注：`2k` 为部分托管通道规格，直连不提供）；`kling-4.0-flash` 仅 `720p`；`kling-4.5-preview` 支持 `480p`（样片）/ `1080p`（默认，样片生正片固定 `1080p`）。 |
| `watermark` | boolean | 否 | `options.watermark_info.enabled` | 是否同时生成含水印版本。 |
| `extra` | object | 否 | 样片与转正片控制 | `kling-4.5-preview` 支持 `extra.draft: true`（默认分辨率切为 `480p`）与 `extra.draft_task_id`（直连时传已完成 480p 样片的 `outputs[0].id` 发起 `POST /draft-to-video/kling-4.5-preview`）。 |
| `providerOptions` | object | 否 | `contents` / `settings` / `options` / 顶层扩展 | 写在 `providerOptions["kling-v4-video"]` 下：`kling-4.0` 支持 `dynamic_range`（`sdr`/`hdr`，仅 1080p/4k）、`audio`（`native`/`original`）、`elements`（≤7）、`voices`（≤3）；`kling-4.5-preview` 支持 `prompt_mode`（`director` 默认导演自动优化 / `precision` 严格遵循提示词，后者需官方白名单）与 `draft_id`；全部型号支持 `external_task_id`、`callback_url` 与顶层浅合并 `body`。 |

### `providerOptions` 嵌套示例（`kling-4.5-preview`）

```json
{
  "model": "kling-4.5-preview",
  "operation": "draft_to_final",
  "resolution": "1080p",
  "providerOptions": {
    "kling-v4-video": {
      "draft_id": "959936926239691806"
    }
  }
}
```

## 响应与错误

插件把上游 `data.id` / `data[0].status` / `data[0].outputs[type=video]` 与 `usage`/`billing` 映射为统一结果，优先读取任务级错误描述（`data[0].error.message` / `data[0].message` / `data[0].task_status_msg` / `data[0].fail_reason`）。上游视频下载链接有时效限制，宿主拿到后会自动下载保存到本地；HTTP 失败或上游返回非零错误码时按失败处理。

## 兼容边界

本插件使用 `beeftv.plugin/v3` 清单（含 `variables`），适配可灵新一代 Kling 4.0 / 4.0 Flash / 4.5 Preview Bearer API；旧版 v1/v2/v3 AK+SK JWT 接口请继续使用 `kling-video`。

<!-- BEEFTV_PLUGIN_MANIFEST_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "beeftv.plugin/v3",
  "id": "kling-v4-video",
  "name": "Kling Video 4.0 / 4.5 Preview",
  "version": "1.1.0",
  "author": "BeefTV",
  "description": "Kling 4.0 / 4.0 Flash / 4.5 Preview 新版视频 API（Bearer API Key，支持 3–45s、480p 样片转 1080p 正片、4K 10-bit HDR、多关键帧与全能参考）。",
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
        "id": "kling-v4-video",
        "label": "Kling Video 4.0 / 4.5 Preview",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "user.custom-channel",
          "canvas",
          "creation",
          "agent"
        ],
        "baseUrl": "https://api-beijing.klingai.com",
        "requiresPublicMediaUrls": false,
        "mediaTransport": {
          "image": "inline",
          "video": "url"
        },
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "path",
            "description": "视频模型 ID：kling-4.0、kling-4.0-flash 或 kling-4.5-preview。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": false,
            "mapping": "prompt / contents[0].text",
            "description": "视频提示词（文生/图生必填；4.5 Preview 样片生正片无需提示词）。"
          },
          {
            "name": "images",
            "type": "media[]",
            "required": false,
            "mapping": "contents[first_frame/middle_frame/refer_image/last_frame]",
            "description": "关键帧与参考图（4.0 最多 10 张；4.0 Flash 仅首帧与参考图；4.5 Preview 仅首帧或首+尾帧最多 2 张）。"
          },
          {
            "name": "videos",
            "type": "media[]",
            "required": false,
            "mapping": "contents[feature_video/base_video]",
            "description": "特征参考视频或待编辑视频（最多 5 段，需公开 URL；4.5 Preview 不支持）。"
          },
          {
            "name": "duration",
            "type": "integer",
            "required": false,
            "mapping": "settings.duration",
            "description": "输出时长秒数（4.0: 3–30，4.0 Flash: 3–20，4.5 Preview: 3–45 或 -1 智能时长）。"
          },
          {
            "name": "aspectRatio",
            "type": "string",
            "required": false,
            "mapping": "settings.aspect_ratio",
            "description": "画幅比例（21:9/16:9/9:16/1:1/4:3/3:4/adaptive）。"
          },
          {
            "name": "resolution",
            "type": "string",
            "required": false,
            "mapping": "settings.resolution",
            "description": "清晰度档位（4.0: 720p/1080p/4k；4.0 Flash: 720p；4.5 Preview: 480p 样片 / 1080p 正片）。"
          },
          {
            "name": "watermark",
            "type": "boolean",
            "required": false,
            "mapping": "options.watermark_info.enabled",
            "description": "是否同时生成含水印版本。"
          },
          {
            "name": "providerOptions",
            "type": "object",
            "required": false,
            "mapping": "contents/settings/options/body",
            "description": "支持 dynamic_range、audio、elements（≤7）、voices（≤3，仅 4.0）、prompt_mode（director/precision，仅 4.5 Preview）、draft_id（仅 4.5 Preview）、external_task_id、callback_url 与顶层浅合并 body。"
          }
        ],
        "variables": [
          {
            "name": "modelId",
            "value": {
              "$lower": {
                "$trim": {
                  "$last": {
                    "$split": [
                      {
                        "$trim": {
                          "$coalesce": [
                            {
                              "$ref": "request.model"
                            },
                            ""
                          ]
                        }
                      },
                      "/"
                    ]
                  }
                }
              }
            }
          },
          {
            "name": "isFlash",
            "value": {
              "$eq": [
                {
                  "$ref": "vars.modelId"
                },
                "kling-4.0-flash"
              ]
            }
          },
          {
            "name": "isV45Preview",
            "value": {
              "$eq": [
                {
                  "$ref": "vars.modelId"
                },
                "kling-4.5-preview"
              ]
            }
          },
          {
            "name": "elements",
            "value": {
              "$coalesce": [
                {
                  "$ref": "request.providerOptions.kling-v4-video.elements"
                },
                []
              ]
            }
          },
          {
            "name": "voices",
            "value": {
              "$coalesce": [
                {
                  "$ref": "request.providerOptions.kling-v4-video.voices"
                },
                []
              ]
            }
          },
          {
            "name": "isDraft",
            "value": {
              "$toBool": {
                "$coalesce": [
                  {
                    "$ref": "request.extra.draft"
                  },
                  false
                ]
              }
            }
          },
          {
            "name": "draftId",
            "value": {
              "$trim": {
                "$coalesce": [
                  {
                    "$ref": "request.extra.draft_task_id"
                  },
                  {
                    "$ref": "request.providerOptions.kling-v4-video.draft_id"
                  },
                  ""
                ]
              }
            }
          },
          {
            "name": "isDraftToVideo",
            "value": {
              "$or": [
                {
                  "$ne": [
                    {
                      "$ref": "vars.draftId"
                    },
                    ""
                  ]
                },
                {
                  "$eq": [
                    {
                      "$lower": {
                        "$trim": {
                          "$coalesce": [
                            {
                              "$ref": "request.operation"
                            },
                            ""
                          ]
                        }
                      }
                    },
                    "draft_to_final"
                  ]
                }
              ]
            }
          },
          {
            "name": "promptMode",
            "value": {
              "$lower": {
                "$trim": {
                  "$coalesce": [
                    {
                      "$ref": "request.providerOptions.kling-v4-video.prompt_mode"
                    },
                    ""
                  ]
                }
              }
            }
          },
          {
            "name": "rawResolution",
            "value": {
              "$lower": {
                "$trim": {
                  "$coalesce": [
                    {
                      "$ref": "request.resolution"
                    },
                    ""
                  ]
                }
              }
            }
          },
          {
            "name": "resolution",
            "value": {
              "$if": {
                "condition": {
                  "$in": [
                    {
                      "$ref": "vars.rawResolution"
                    },
                    [
                      "",
                      "auto",
                      "any"
                    ]
                  ]
                },
                "then": {
                  "$if": {
                    "condition": {
                      "$and": [
                        {
                          "$ref": "vars.isV45Preview"
                        },
                        {
                          "$ref": "vars.isDraft"
                        }
                      ]
                    },
                    "then": "480p",
                    "else": {
                      "$if": {
                        "condition": {
                          "$ref": "vars.isFlash"
                        },
                        "then": "720p",
                        "else": "1080p"
                      }
                    }
                  }
                },
                "else": {
                  "$ref": "vars.rawResolution"
                }
              }
            }
          },
          {
            "name": "aspectRatio",
            "value": {
              "$lower": {
                "$trim": {
                  "$coalesce": [
                    {
                      "$ref": "request.aspectRatio"
                    },
                    ""
                  ]
                }
              }
            }
          },
          {
            "name": "dynamicRange",
            "value": {
              "$lower": {
                "$trim": {
                  "$coalesce": [
                    {
                      "$ref": "request.providerOptions.kling-v4-video.dynamic_range"
                    },
                    ""
                  ]
                }
              }
            }
          },
          {
            "name": "audio",
            "value": {
              "$lower": {
                "$trim": {
                  "$coalesce": [
                    {
                      "$ref": "request.providerOptions.kling-v4-video.audio"
                    },
                    ""
                  ]
                }
              }
            }
          },
          {
            "name": "firstFrameCount",
            "value": {
              "$len": {
                "$filter": {
                  "from": {
                    "$sortByOrder": {
                      "$coalesce": [
                        {
                          "$ref": "request.images"
                        },
                        []
                      ]
                    }
                  },
                  "as": "media",
                  "where": {
                    "$in": [
                      {
                        "$lower": {
                          "$trim": {
                            "$coalesce": [
                              {
                                "$ref": "media.role"
                              },
                              ""
                            ]
                          }
                        }
                      },
                      [
                        "first_frame"
                      ]
                    ]
                  }
                }
              }
            }
          },
          {
            "name": "middleFrameCount",
            "value": {
              "$len": {
                "$filter": {
                  "from": {
                    "$sortByOrder": {
                      "$coalesce": [
                        {
                          "$ref": "request.images"
                        },
                        []
                      ]
                    }
                  },
                  "as": "media",
                  "where": {
                    "$in": [
                      {
                        "$lower": {
                          "$trim": {
                            "$coalesce": [
                              {
                                "$ref": "media.role"
                              },
                              ""
                            ]
                          }
                        }
                      },
                      [
                        "middle_frame"
                      ]
                    ]
                  }
                }
              }
            }
          },
          {
            "name": "lastFrameCount",
            "value": {
              "$len": {
                "$filter": {
                  "from": {
                    "$sortByOrder": {
                      "$coalesce": [
                        {
                          "$ref": "request.images"
                        },
                        []
                      ]
                    }
                  },
                  "as": "media",
                  "where": {
                    "$in": [
                      {
                        "$lower": {
                          "$trim": {
                            "$coalesce": [
                              {
                                "$ref": "media.role"
                              },
                              ""
                            ]
                          }
                        }
                      },
                      [
                        "last_frame"
                      ]
                    ]
                  }
                }
              }
            }
          },
          {
            "name": "untypedImageCount",
            "value": {
              "$len": {
                "$filter": {
                  "from": {
                    "$sortByOrder": {
                      "$coalesce": [
                        {
                          "$ref": "request.images"
                        },
                        []
                      ]
                    }
                  },
                  "as": "media",
                  "where": {
                    "$in": [
                      {
                        "$lower": {
                          "$trim": {
                            "$coalesce": [
                              {
                                "$ref": "media.role"
                              },
                              ""
                            ]
                          }
                        }
                      },
                      [
                        "",
                        "reference",
                        "reference_image"
                      ]
                    ]
                  }
                }
              }
            }
          },
          {
            "name": "singleUntypedV45AsFirst",
            "value": {
              "$and": [
                {
                  "$ref": "vars.isV45Preview"
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$coalesce": [
                          {
                            "$ref": "request.images"
                          },
                          []
                        ]
                      }
                    },
                    1
                  ]
                },
                {
                  "$eq": [
                    {
                      "$ref": "vars.untypedImageCount"
                    },
                    1
                  ]
                }
              ]
            }
          },
          {
            "name": "referImageCount",
            "value": {
              "$len": {
                "$filter": {
                  "from": {
                    "$coalesce": [
                      {
                        "$ref": "request.images"
                      },
                      []
                    ]
                  },
                  "as": "media",
                  "where": {
                    "$not": {
                      "$in": [
                        {
                          "$lower": {
                            "$trim": {
                              "$coalesce": [
                                {
                                  "$ref": "media.role"
                                },
                                ""
                              ]
                            }
                          }
                        },
                        [
                          "first_frame",
                          "middle_frame",
                          "last_frame"
                        ]
                      ]
                    }
                  }
                }
              }
            }
          },
          {
            "name": "isTextOnly",
            "value": {
              "$and": [
                {
                  "$not": {
                    "$ref": "vars.isDraftToVideo"
                  }
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$coalesce": [
                          {
                            "$ref": "request.images"
                          },
                          []
                        ]
                      }
                    },
                    0
                  ]
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$coalesce": [
                          {
                            "$ref": "request.videos"
                          },
                          []
                        ]
                      }
                    },
                    0
                  ]
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$ref": "vars.elements"
                      }
                    },
                    0
                  ]
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$ref": "vars.voices"
                      }
                    },
                    0
                  ]
                }
              ]
            }
          },
          {
            "name": "isPureI2V",
            "value": {
              "$and": [
                {
                  "$not": {
                    "$ref": "vars.isDraftToVideo"
                  }
                },
                {
                  "$gt": [
                    {
                      "$len": {
                        "$coalesce": [
                          {
                            "$ref": "request.images"
                          },
                          []
                        ]
                      }
                    },
                    0
                  ]
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$coalesce": [
                          {
                            "$ref": "request.videos"
                          },
                          []
                        ]
                      }
                    },
                    0
                  ]
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$ref": "vars.elements"
                      }
                    },
                    0
                  ]
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$ref": "vars.voices"
                      }
                    },
                    0
                  ]
                },
                {
                  "$or": [
                    {
                      "$ref": "vars.isV45Preview"
                    },
                    {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$ref": "vars.referImageCount"
                            },
                            0
                          ]
                        },
                        {
                          "$in": [
                            {
                              "$ref": "vars.aspectRatio"
                            },
                            [
                              "",
                              "adaptive"
                            ]
                          ]
                        },
                        {
                          "$in": [
                            {
                              "$ref": "vars.audio"
                            },
                            [
                              "",
                              "native"
                            ]
                          ]
                        }
                      ]
                    }
                  ]
                }
              ]
            }
          }
        ],
        "validations": [
          {
            "assert": {
              "$in": [
                {
                  "$ref": "vars.modelId"
                },
                [
                  "kling-4.0",
                  "kling-4.0-flash",
                  "kling-4.5-preview"
                ]
              ]
            },
            "message": "Kling Video 4.0 / 4.5 Preview 插件仅支持 kling-4.0、kling-4.0-flash 与 kling-4.5-preview"
          },
          {
            "assert": {
              "$or": [
                {
                  "$ref": "vars.isV45Preview"
                },
                {
                  "$and": [
                    {
                      "$not": {
                        "$ref": "vars.isDraft"
                      }
                    },
                    {
                      "$not": {
                        "$ref": "vars.isDraftToVideo"
                      }
                    }
                  ]
                }
              ]
            },
            "message": "样片模式与样片生正片仅支持 kling-4.5-preview"
          },
          {
            "assert": {
              "$or": [
                {
                  "$not": {
                    "$ref": "vars.isDraftToVideo"
                  }
                },
                {
                  "$and": [
                    {
                      "$ne": [
                        {
                          "$ref": "vars.draftId"
                        },
                        ""
                      ]
                    },
                    {
                      "$not": {
                        "$ref": "vars.isDraft"
                      }
                    }
                  ]
                }
              ]
            },
            "message": "Kling 4.5 Preview 样片生正片需要提供有效的 draft_task_id / draft_id，且不可同时开启 draft 模式"
          },
          {
            "assert": {
              "$or": [
                {
                  "$not": {
                    "$ref": "vars.isDraftToVideo"
                  }
                },
                {
                  "$and": [
                    {
                      "$eq": [
                        {
                          "$ref": "vars.resolution"
                        },
                        "1080p"
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$len": {
                            "$coalesce": [
                              {
                                "$ref": "request.images"
                              },
                              []
                            ]
                          }
                        },
                        0
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$len": {
                            "$coalesce": [
                              {
                                "$ref": "request.videos"
                              },
                              []
                            ]
                          }
                        },
                        0
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$len": {
                            "$ref": "vars.elements"
                          }
                        },
                        0
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$len": {
                            "$ref": "vars.voices"
                          }
                        },
                        0
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$ref": "vars.promptMode"
                        },
                        ""
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "Kling 4.5 Preview 样片生正片仅支持输出 1080p，且不可传入参考素材或 prompt_mode"
          },
          {
            "assert": {
              "$or": [
                {
                  "$not": {
                    "$ref": "vars.isDraft"
                  }
                },
                {
                  "$eq": [
                    {
                      "$ref": "vars.resolution"
                    },
                    "480p"
                  ]
                }
              ]
            },
            "message": "Kling 4.5 Preview 样片模式仅支持 480p 分辨率"
          },
          {
            "assert": {
              "$or": [
                {
                  "$not": {
                    "$ref": "vars.isV45Preview"
                  }
                },
                {
                  "$and": [
                    {
                      "$lte": [
                        {
                          "$len": {
                            "$coalesce": [
                              {
                                "$ref": "request.images"
                              },
                              []
                            ]
                          }
                        },
                        2
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$len": {
                            "$coalesce": [
                              {
                                "$ref": "request.videos"
                              },
                              []
                            ]
                          }
                        },
                        0
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$len": {
                            "$ref": "vars.elements"
                          }
                        },
                        0
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$len": {
                            "$ref": "vars.voices"
                          }
                        },
                        0
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "Kling 4.5 Preview 最多支持 2 张关键帧图（首帧及可选尾帧），不支持参考视频、主体或音色库"
          },
          {
            "assert": {
              "$or": [
                {
                  "$not": {
                    "$ref": "vars.isV45Preview"
                  }
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$coalesce": [
                          {
                            "$ref": "request.images"
                          },
                          []
                        ]
                      }
                    },
                    0
                  ]
                },
                {
                  "$ref": "vars.singleUntypedV45AsFirst"
                },
                {
                  "$and": [
                    {
                      "$eq": [
                        {
                          "$ref": "vars.referImageCount"
                        },
                        0
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$ref": "vars.middleFrameCount"
                        },
                        0
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$ref": "vars.firstFrameCount"
                        },
                        1
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "Kling 4.5 Preview 图生视频仅支持首帧或首+尾帧，不支持中间帧、参考图或仅尾帧"
          },
          {
            "assert": {
              "$or": [
                {
                  "$not": {
                    "$ref": "vars.isV45Preview"
                  }
                },
                {
                  "$in": [
                    {
                      "$ref": "vars.resolution"
                    },
                    [
                      "480p",
                      "1080p"
                    ]
                  ]
                }
              ]
            },
            "message": "Kling 4.5 Preview 分辨率仅支持 480p 或 1080p"
          },
          {
            "assert": {
              "$or": [
                {
                  "$ref": "vars.isV45Preview"
                },
                {
                  "$eq": [
                    {
                      "$ref": "vars.promptMode"
                    },
                    ""
                  ]
                }
              ]
            },
            "message": "prompt_mode 仅支持 kling-4.5-preview"
          },
          {
            "assert": {
              "$in": [
                {
                  "$ref": "vars.promptMode"
                },
                [
                  "",
                  "director",
                  "precision"
                ]
              ]
            },
            "message": "Kling 4.5 Preview 的 prompt_mode 仅支持 director 或 precision"
          },
          {
            "assert": {
              "$lte": [
                {
                  "$len": {
                    "$coalesce": [
                      {
                        "$ref": "request.images"
                      },
                      []
                    ]
                  }
                },
                10
              ]
            },
            "message": "Kling 4.0 最多支持 10 张图片输入"
          },
          {
            "assert": {
              "$lte": [
                {
                  "$len": {
                    "$coalesce": [
                      {
                        "$ref": "request.videos"
                      },
                      []
                    ]
                  }
                },
                5
              ]
            },
            "message": "Kling 4.0 最多支持 5 段参考视频"
          },
          {
            "assert": {
              "$lte": [
                {
                  "$len": {
                    "$ref": "vars.elements"
                  }
                },
                7
              ]
            },
            "message": "Kling 4.0 最多支持 7 个参考主体"
          },
          {
            "assert": {
              "$lte": [
                {
                  "$len": {
                    "$ref": "vars.voices"
                  }
                },
                3
              ]
            },
            "message": "Kling 4.0 最多支持 3 个参考音色"
          },
          {
            "assert": {
              "$or": [
                {
                  "$not": {
                    "$ref": "vars.isFlash"
                  }
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$ref": "vars.voices"
                      }
                    },
                    0
                  ]
                }
              ]
            },
            "message": "Kling 4.0 Flash 不支持音色参考（voices），请使用 kling-4.0"
          },
          {
            "assert": {
              "$lte": [
                {
                  "$add": [
                    {
                      "$add": [
                        {
                          "$len": {
                            "$coalesce": [
                              {
                                "$ref": "request.images"
                              },
                              []
                            ]
                          }
                        },
                        {
                          "$len": {
                            "$coalesce": [
                              {
                                "$ref": "request.videos"
                              },
                              []
                            ]
                          }
                        }
                      ]
                    },
                    {
                      "$add": [
                        {
                          "$len": {
                            "$ref": "vars.elements"
                          }
                        },
                        {
                          "$len": {
                            "$ref": "vars.voices"
                          }
                        }
                      ]
                    }
                  ]
                },
                15
              ]
            },
            "message": "Kling 4.0 图片、视频、主体与音色参考总数不能超过 15"
          },
          {
            "assert": {
              "$lte": [
                {
                  "$ref": "vars.firstFrameCount"
                },
                1
              ]
            },
            "message": "Kling 4.0 最多只能指定 1 张首帧"
          },
          {
            "assert": {
              "$lte": [
                {
                  "$ref": "vars.lastFrameCount"
                },
                1
              ]
            },
            "message": "Kling 4.0 最多只能指定 1 张尾帧"
          },
          {
            "assert": {
              "$or": [
                {
                  "$not": {
                    "$ref": "vars.isFlash"
                  }
                },
                {
                  "$and": [
                    {
                      "$eq": [
                        {
                          "$ref": "vars.middleFrameCount"
                        },
                        0
                      ]
                    },
                    {
                      "$eq": [
                        {
                          "$ref": "vars.lastFrameCount"
                        },
                        0
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "Kling 4.0 Flash 仅支持首帧与参考图，不支持中间帧或尾帧"
          },
          {
            "assert": {
              "$or": [
                {
                  "$not": {
                    "$ref": "vars.isFlash"
                  }
                },
                {
                  "$eq": [
                    {
                      "$ref": "vars.resolution"
                    },
                    "720p"
                  ]
                }
              ]
            },
            "message": "Kling 4.0 Flash 仅支持 720p 分辨率"
          },
          {
            "assert": {
              "$or": [
                {
                  "$ref": "vars.isV45Preview"
                },
                {
                  "$in": [
                    {
                      "$ref": "vars.resolution"
                    },
                    [
                      "720p",
                      "1080p",
                      "4k"
                    ]
                  ]
                }
              ]
            },
            "message": "Kling 4.0 分辨率仅支持 720p、1080p 或 4k"
          },
          {
            "assert": {
              "$or": [
                {
                  "$lte": [
                    {
                      "$coalesce": [
                        {
                          "$ref": "request.duration"
                        },
                        0
                      ]
                    },
                    0
                  ]
                },
                {
                  "$and": [
                    {
                      "$gte": [
                        {
                          "$ref": "request.duration"
                        },
                        3
                      ]
                    },
                    {
                      "$lte": [
                        {
                          "$ref": "request.duration"
                        },
                        {
                          "$if": {
                            "condition": {
                              "$ref": "vars.isV45Preview"
                            },
                            "then": 45,
                            "else": {
                              "$if": {
                                "condition": {
                                  "$ref": "vars.isFlash"
                                },
                                "then": 20,
                                "else": 30
                              }
                            }
                          }
                        }
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "Kling 4.0 时长须在 3–30 秒之间（Flash 为 3–20 秒，4.5 Preview 为 3–45 秒或 -1 智能时长）"
          },
          {
            "assert": {
              "$in": [
                {
                  "$ref": "vars.dynamicRange"
                },
                [
                  "",
                  "sdr",
                  "hdr"
                ]
              ]
            },
            "message": "Kling 4.0 的 dynamic_range 仅支持 sdr 或 hdr"
          },
          {
            "assert": {
              "$or": [
                {
                  "$ne": [
                    {
                      "$ref": "vars.dynamicRange"
                    },
                    "hdr"
                  ]
                },
                {
                  "$and": [
                    {
                      "$not": {
                        "$ref": "vars.isFlash"
                      }
                    },
                    {
                      "$not": {
                        "$ref": "vars.isV45Preview"
                      }
                    },
                    {
                      "$in": [
                        {
                          "$ref": "vars.resolution"
                        },
                        [
                          "1080p",
                          "4k"
                        ]
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "Kling 4.0 HDR 仅支持 kling-4.0 的 1080p 或 4k 分辨率"
          },
          {
            "assert": {
              "$in": [
                {
                  "$ref": "vars.audio"
                },
                [
                  "",
                  "native",
                  "original"
                ]
              ]
            },
            "message": "Kling 4.0 的 audio 仅支持 native 或 original"
          },
          {
            "assert": {
              "$or": [
                {
                  "$ne": [
                    {
                      "$ref": "vars.audio"
                    },
                    "original"
                  ]
                },
                {
                  "$and": [
                    {
                      "$not": {
                        "$ref": "vars.isV45Preview"
                      }
                    },
                    {
                      "$gt": [
                        {
                          "$len": {
                            "$coalesce": [
                              {
                                "$ref": "request.videos"
                              },
                              []
                            ]
                          }
                        },
                        0
                      ]
                    }
                  ]
                }
              ]
            },
            "message": "Kling 4.0 设置 audio=original 时须至少传入 1 段参考或待编辑视频（kling-4.5-preview 不支持）"
          },
          {
            "assert": {
              "$or": [
                {
                  "$ne": [
                    {
                      "$ref": "vars.audio"
                    },
                    "original"
                  ]
                },
                {
                  "$eq": [
                    {
                      "$len": {
                        "$ref": "vars.voices"
                      }
                    },
                    0
                  ]
                }
              ]
            },
            "message": "Kling 4.0 设置 audio=original 时不可同时引用音色（voices）"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/omni-video/kling-4.0",
          "originPath": true,
          "pathTemplate": {
            "$concat": [
              {
                "$if": {
                  "condition": {
                    "$ref": "vars.isDraftToVideo"
                  },
                  "then": "/draft-to-video/",
                  "else": {
                    "$if": {
                      "condition": {
                        "$ref": "vars.isTextOnly"
                      },
                      "then": "/text-to-video/",
                      "else": {
                        "$if": {
                          "condition": {
                            "$ref": "vars.isPureI2V"
                          },
                          "then": "/image-to-video/",
                          "else": "/omni-video/"
                        }
                      }
                    }
                  }
                }
              },
              {
                "$ref": "vars.modelId"
              }
            ]
          },
          "contentType": "application/json",
          "body": {
            "$merge": [
              {
                "$if": {
                  "condition": {
                    "$ref": "vars.isDraftToVideo"
                  },
                  "then": {
                    "draft_id": {
                      "$ref": "vars.draftId"
                    },
                    "settings": {
                      "resolution": "1080p"
                    },
                    "options": {
                      "callback_url": {
                        "$omitEmpty": {
                          "$ref": "request.providerOptions.kling-v4-video.callback_url"
                        }
                      },
                      "external_task_id": {
                        "$omitEmpty": {
                          "$ref": "request.providerOptions.kling-v4-video.external_task_id"
                        }
                      },
                      "watermark_info": {
                        "enabled": {
                          "$toBool": {
                            "$ref": "request.watermark"
                          }
                        }
                      }
                    }
                  },
                  "else": {
                    "$if": {
                      "condition": {
                        "$ref": "vars.isTextOnly"
                      },
                      "then": {
                        "prompt": {
                          "$ref": "request.prompt"
                        },
                        "settings": {
                          "resolution": {
                            "$ref": "vars.resolution"
                          },
                          "dynamic_range": {
                            "$omitEmpty": {
                              "$if": {
                                "condition": {
                                  "$and": [
                                    {
                                      "$not": {
                                        "$ref": "vars.isFlash"
                                      }
                                    },
                                    {
                                      "$not": {
                                        "$ref": "vars.isV45Preview"
                                      }
                                    }
                                  ]
                                },
                                "then": {
                                  "$ref": "vars.dynamicRange"
                                },
                                "else": null
                              }
                            }
                          },
                          "aspect_ratio": {
                            "$if": {
                              "condition": {
                                "$or": [
                                  {
                                    "$in": [
                                      {
                                        "$ref": "vars.aspectRatio"
                                      },
                                      [
                                        "21:9",
                                        "16:9",
                                        "9:16",
                                        "1:1",
                                        "4:3",
                                        "3:4"
                                      ]
                                    ]
                                  },
                                  {
                                    "$and": [
                                      {
                                        "$ref": "vars.isV45Preview"
                                      },
                                      {
                                        "$eq": [
                                          {
                                            "$ref": "vars.aspectRatio"
                                          },
                                          "adaptive"
                                        ]
                                      }
                                    ]
                                  }
                                ]
                              },
                              "then": {
                                "$ref": "vars.aspectRatio"
                              },
                              "else": {
                                "$if": {
                                  "condition": {
                                    "$ref": "vars.isV45Preview"
                                  },
                                  "then": "adaptive",
                                  "else": "16:9"
                                }
                              }
                            }
                          },
                          "duration": {
                            "$omitEmpty": {
                              "$if": {
                                "condition": {
                                  "$gte": [
                                    {
                                      "$ref": "request.duration"
                                    },
                                    3
                                  ]
                                },
                                "then": {
                                  "$toInt": {
                                    "$ref": "request.duration"
                                  }
                                },
                                "else": null
                              }
                            }
                          },
                          "prompt_mode": {
                            "$omitEmpty": {
                              "$if": {
                                "condition": {
                                  "$ref": "vars.isV45Preview"
                                },
                                "then": {
                                  "$ref": "vars.promptMode"
                                },
                                "else": null
                              }
                            }
                          }
                        },
                        "options": {
                          "callback_url": {
                            "$omitEmpty": {
                              "$ref": "request.providerOptions.kling-v4-video.callback_url"
                            }
                          },
                          "external_task_id": {
                            "$omitEmpty": {
                              "$ref": "request.providerOptions.kling-v4-video.external_task_id"
                            }
                          },
                          "watermark_info": {
                            "enabled": {
                              "$toBool": {
                                "$ref": "request.watermark"
                              }
                            }
                          }
                        }
                      },
                      "else": {
                        "$if": {
                          "condition": {
                            "$ref": "vars.isPureI2V"
                          },
                          "then": {
                            "contents": {
                              "$concatArrays": [
                                [
                                  {
                                    "type": "prompt",
                                    "text": {
                                      "$ref": "request.prompt"
                                    }
                                  }
                                ],
                                {
                                  "$map": {
                                    "from": {
                                      "$if": {
                                        "condition": {
                                          "$ref": "vars.singleUntypedV45AsFirst"
                                        },
                                        "then": {
                                          "$sortByOrder": {
                                            "$coalesce": [
                                              {
                                                "$ref": "request.images"
                                              },
                                              []
                                            ]
                                          }
                                        },
                                        "else": {
                                          "$filter": {
                                            "from": {
                                              "$sortByOrder": {
                                                "$coalesce": [
                                                  {
                                                    "$ref": "request.images"
                                                  },
                                                  []
                                                ]
                                              }
                                            },
                                            "as": "media",
                                            "where": {
                                              "$in": [
                                                {
                                                  "$lower": {
                                                    "$trim": {
                                                      "$coalesce": [
                                                        {
                                                          "$ref": "media.role"
                                                        },
                                                        ""
                                                      ]
                                                    }
                                                  }
                                                },
                                                [
                                                  "first_frame"
                                                ]
                                              ]
                                            }
                                          }
                                        }
                                      }
                                    },
                                    "as": "media",
                                    "in": {
                                      "type": "first_frame",
                                      "url": {
                                        "$ref": "media.value"
                                      },
                                      "id": {
                                        "$omitEmpty": {
                                          "$if": {
                                            "condition": {
                                              "$ref": "vars.isFlash"
                                            },
                                            "then": null,
                                            "else": {
                                              "$concat": [
                                                "first_frame_",
                                                {
                                                  "$add": [
                                                    {
                                                      "$ref": "mediaIndex"
                                                    },
                                                    1
                                                  ]
                                                }
                                              ]
                                            }
                                          }
                                        }
                                      }
                                    }
                                  }
                                },
                                {
                                  "$map": {
                                    "from": {
                                      "$filter": {
                                        "from": {
                                          "$sortByOrder": {
                                            "$ref": "request.images"
                                          }
                                        },
                                        "as": "media",
                                        "where": {
                                          "$eq": [
                                            {
                                              "$lower": {
                                                "$trim": {
                                                  "$ref": "media.role"
                                                }
                                              }
                                            },
                                            "middle_frame"
                                          ]
                                        }
                                      }
                                    },
                                    "as": "media",
                                    "in": {
                                      "type": "middle_frame",
                                      "url": {
                                        "$ref": "media.value"
                                      },
                                      "id": {
                                        "$concat": [
                                          "middle_frame_",
                                          {
                                            "$add": [
                                              {
                                                "$ref": "mediaIndex"
                                              },
                                              1
                                            ]
                                          }
                                        ]
                                      }
                                    }
                                  }
                                },
                                {
                                  "$map": {
                                    "from": {
                                      "$filter": {
                                        "from": {
                                          "$sortByOrder": {
                                            "$ref": "request.images"
                                          }
                                        },
                                        "as": "media",
                                        "where": {
                                          "$eq": [
                                            {
                                              "$lower": {
                                                "$trim": {
                                                  "$ref": "media.role"
                                                }
                                              }
                                            },
                                            "last_frame"
                                          ]
                                        }
                                      }
                                    },
                                    "as": "media",
                                    "in": {
                                      "type": "last_frame",
                                      "url": {
                                        "$ref": "media.value"
                                      },
                                      "id": {
                                        "$concat": [
                                          "last_frame_",
                                          {
                                            "$add": [
                                              {
                                                "$ref": "mediaIndex"
                                              },
                                              1
                                            ]
                                          }
                                        ]
                                      }
                                    }
                                  }
                                }
                              ]
                            },
                            "settings": {
                              "resolution": {
                                "$ref": "vars.resolution"
                              },
                              "dynamic_range": {
                                "$omitEmpty": {
                                  "$if": {
                                    "condition": {
                                      "$and": [
                                        {
                                          "$not": {
                                            "$ref": "vars.isFlash"
                                          }
                                        },
                                        {
                                          "$not": {
                                            "$ref": "vars.isV45Preview"
                                          }
                                        }
                                      ]
                                    },
                                    "then": {
                                      "$ref": "vars.dynamicRange"
                                    },
                                    "else": null
                                  }
                                }
                              },
                              "duration": {
                                "$omitEmpty": {
                                  "$if": {
                                    "condition": {
                                      "$gte": [
                                        {
                                          "$ref": "request.duration"
                                        },
                                        3
                                      ]
                                    },
                                    "then": {
                                      "$toInt": {
                                        "$ref": "request.duration"
                                      }
                                    },
                                    "else": null
                                  }
                                }
                              },
                              "prompt_mode": {
                                "$omitEmpty": {
                                  "$if": {
                                    "condition": {
                                      "$ref": "vars.isV45Preview"
                                    },
                                    "then": {
                                      "$ref": "vars.promptMode"
                                    },
                                    "else": null
                                  }
                                }
                              }
                            },
                            "options": {
                              "callback_url": {
                                "$omitEmpty": {
                                  "$ref": "request.providerOptions.kling-v4-video.callback_url"
                                }
                              },
                              "external_task_id": {
                                "$omitEmpty": {
                                  "$ref": "request.providerOptions.kling-v4-video.external_task_id"
                                }
                              },
                              "watermark_info": {
                                "enabled": {
                                  "$toBool": {
                                    "$ref": "request.watermark"
                                  }
                                }
                              }
                            }
                          },
                          "else": {
                            "contents": {
                              "$concatArrays": [
                                [
                                  {
                                    "type": "prompt",
                                    "text": {
                                      "$ref": "request.prompt"
                                    }
                                  }
                                ],
                                {
                                  "$map": {
                                    "from": {
                                      "$filter": {
                                        "from": {
                                          "$sortByOrder": {
                                            "$ref": "request.images"
                                          }
                                        },
                                        "as": "media",
                                        "where": {
                                          "$eq": [
                                            {
                                              "$lower": {
                                                "$trim": {
                                                  "$ref": "media.role"
                                                }
                                              }
                                            },
                                            "first_frame"
                                          ]
                                        }
                                      }
                                    },
                                    "as": "media",
                                    "in": {
                                      "type": "first_frame",
                                      "url": {
                                        "$ref": "media.value"
                                      },
                                      "id": {
                                        "$concat": [
                                          "first_frame_",
                                          {
                                            "$add": [
                                              {
                                                "$ref": "mediaIndex"
                                              },
                                              1
                                            ]
                                          }
                                        ]
                                      }
                                    }
                                  }
                                },
                                {
                                  "$map": {
                                    "from": {
                                      "$filter": {
                                        "from": {
                                          "$sortByOrder": {
                                            "$ref": "request.images"
                                          }
                                        },
                                        "as": "media",
                                        "where": {
                                          "$eq": [
                                            {
                                              "$lower": {
                                                "$trim": {
                                                  "$ref": "media.role"
                                                }
                                              }
                                            },
                                            "middle_frame"
                                          ]
                                        }
                                      }
                                    },
                                    "as": "media",
                                    "in": {
                                      "type": "middle_frame",
                                      "url": {
                                        "$ref": "media.value"
                                      },
                                      "id": {
                                        "$concat": [
                                          "middle_frame_",
                                          {
                                            "$add": [
                                              {
                                                "$ref": "mediaIndex"
                                              },
                                              1
                                            ]
                                          }
                                        ]
                                      }
                                    }
                                  }
                                },
                                {
                                  "$map": {
                                    "from": {
                                      "$filter": {
                                        "from": {
                                          "$sortByOrder": {
                                            "$ref": "request.images"
                                          }
                                        },
                                        "as": "media",
                                        "where": {
                                          "$not": {
                                            "$in": [
                                              {
                                                "$lower": {
                                                  "$trim": {
                                                    "$ref": "media.role"
                                                  }
                                                }
                                              },
                                              [
                                                "first_frame",
                                                "middle_frame",
                                                "last_frame"
                                              ]
                                            ]
                                          }
                                        }
                                      }
                                    },
                                    "as": "media",
                                    "in": {
                                      "type": "refer_image",
                                      "url": {
                                        "$ref": "media.value"
                                      },
                                      "id": {
                                        "$concat": [
                                          "image_",
                                          {
                                            "$add": [
                                              {
                                                "$ref": "mediaIndex"
                                              },
                                              1
                                            ]
                                          }
                                        ]
                                      }
                                    }
                                  }
                                },
                                {
                                  "$map": {
                                    "from": {
                                      "$filter": {
                                        "from": {
                                          "$sortByOrder": {
                                            "$ref": "request.images"
                                          }
                                        },
                                        "as": "media",
                                        "where": {
                                          "$eq": [
                                            {
                                              "$lower": {
                                                "$trim": {
                                                  "$ref": "media.role"
                                                }
                                              }
                                            },
                                            "last_frame"
                                          ]
                                        }
                                      }
                                    },
                                    "as": "media",
                                    "in": {
                                      "type": "last_frame",
                                      "url": {
                                        "$ref": "media.value"
                                      },
                                      "id": {
                                        "$concat": [
                                          "last_frame_",
                                          {
                                            "$add": [
                                              {
                                                "$ref": "mediaIndex"
                                              },
                                              1
                                            ]
                                          }
                                        ]
                                      }
                                    }
                                  }
                                },
                                {
                                  "$map": {
                                    "from": {
                                      "$sortByOrder": {
                                        "$ref": "request.videos"
                                      }
                                    },
                                    "as": "media",
                                    "in": {
                                      "type": {
                                        "$if": {
                                          "condition": {
                                            "$eq": [
                                              {
                                                "$lower": {
                                                  "$trim": {
                                                    "$ref": "media.role"
                                                  }
                                                }
                                              },
                                              "base_video"
                                            ]
                                          },
                                          "then": "base_video",
                                          "else": "feature_video"
                                        }
                                      },
                                      "url": {
                                        "$ref": "media.value"
                                      },
                                      "id": {
                                        "$concat": [
                                          "video_",
                                          {
                                            "$add": [
                                              {
                                                "$ref": "mediaIndex"
                                              },
                                              1
                                            ]
                                          }
                                        ]
                                      }
                                    }
                                  }
                                },
                                {
                                  "$map": {
                                    "from": {
                                      "$ref": "vars.elements"
                                    },
                                    "as": "elem",
                                    "in": {
                                      "type": "element",
                                      "element_id": {
                                        "$ref": "elem.element_id"
                                      },
                                      "id": {
                                        "$coalesce": [
                                          {
                                            "$ref": "elem.id"
                                          },
                                          {
                                            "$concat": [
                                              "element_",
                                              {
                                                "$add": [
                                                  {
                                                    "$ref": "elemIndex"
                                                  },
                                                  1
                                                ]
                                              }
                                            ]
                                          }
                                        ]
                                      }
                                    }
                                  }
                                },
                                {
                                  "$map": {
                                    "from": {
                                      "$ref": "vars.voices"
                                    },
                                    "as": "voice",
                                    "in": {
                                      "type": "voice",
                                      "voice_id": {
                                        "$ref": "voice.voice_id"
                                      },
                                      "id": {
                                        "$coalesce": [
                                          {
                                            "$ref": "voice.id"
                                          },
                                          {
                                            "$concat": [
                                              "voice_",
                                              {
                                                "$add": [
                                                  {
                                                    "$ref": "voiceIndex"
                                                  },
                                                  1
                                                ]
                                              }
                                            ]
                                          }
                                        ]
                                      }
                                    }
                                  }
                                }
                              ]
                            },
                            "settings": {
                              "audio": {
                                "$omitEmpty": {
                                  "$ref": "vars.audio"
                                }
                              },
                              "resolution": {
                                "$ref": "vars.resolution"
                              },
                              "dynamic_range": {
                                "$omitEmpty": {
                                  "$if": {
                                    "condition": {
                                      "$not": {
                                        "$ref": "vars.isFlash"
                                      }
                                    },
                                    "then": {
                                      "$ref": "vars.dynamicRange"
                                    },
                                    "else": null
                                  }
                                }
                              },
                              "aspect_ratio": {
                                "$if": {
                                  "condition": {
                                    "$in": [
                                      {
                                        "$ref": "vars.aspectRatio"
                                      },
                                      [
                                        "21:9",
                                        "16:9",
                                        "9:16",
                                        "1:1",
                                        "4:3",
                                        "3:4",
                                        "adaptive"
                                      ]
                                    ]
                                  },
                                  "then": {
                                    "$ref": "vars.aspectRatio"
                                  },
                                  "else": "adaptive"
                                }
                              },
                              "duration": {
                                "$omitEmpty": {
                                  "$if": {
                                    "condition": {
                                      "$gte": [
                                        {
                                          "$ref": "request.duration"
                                        },
                                        3
                                      ]
                                    },
                                    "then": {
                                      "$toInt": {
                                        "$ref": "request.duration"
                                      }
                                    },
                                    "else": null
                                  }
                                }
                              }
                            },
                            "options": {
                              "callback_url": {
                                "$omitEmpty": {
                                  "$ref": "request.providerOptions.kling-v4-video.callback_url"
                                }
                              },
                              "external_task_id": {
                                "$omitEmpty": {
                                  "$ref": "request.providerOptions.kling-v4-video.external_task_id"
                                }
                              },
                              "watermark_info": {
                                "enabled": {
                                  "$toBool": {
                                    "$ref": "request.watermark"
                                  }
                                }
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                }
              },
              {
                "$coalesce": [
                  {
                    "$ref": "request.providerOptions.kling-v4-video.body"
                  },
                  {
                    "$ref": "request.providerOptions.kling-v4-video.extra_body"
                  },
                  {}
                ]
              }
            ]
          }
        },
        "poll": {
          "method": "GET",
          "path": "/tasks",
          "originPath": true,
          "query": {
            "task_ids": {
              "$ref": "taskId"
            }
          }
        },
        "response": {
          "taskId": {
            "$coalesce": [
              {
                "$ref": "response.data.id"
              },
              {
                "$ref": "response.data.0.id"
              },
              {
                "$ref": "taskId"
              }
            ]
          },
          "status": {
            "$coalesce": [
              {
                "$ref": "response.data.0.status"
              },
              {
                "$ref": "response.data.status"
              },
              "pending"
            ]
          },
          "message": {
            "$coalesce": [
              {
                "$ref": "response.data.0.error.message"
              },
              {
                "$ref": "response.data.0.message"
              },
              {
                "$ref": "response.data.0.task_status_msg"
              },
              {
                "$ref": "response.data.0.fail_reason"
              },
              {
                "$ref": "response.error.message"
              },
              {
                "$ref": "response.message"
              }
            ]
          },
          "videos": {
            "$filter": {
              "from": {
                "$coalesce": [
                  {
                    "$ref": "response.data.0.outputs"
                  },
                  []
                ]
              },
              "as": "item",
              "where": {
                "$eq": [
                  {
                    "$ref": "item.type"
                  },
                  "video"
                ]
              }
            }
          },
          "usage": {
            "$coalesce": [
              {
                "$ref": "response.data.0.usage"
              },
              {
                "$ref": "response.data.0.billing.0"
              }
            ]
          },
          "errorPaths": [
            "code",
            "error.code"
          ],
          "resultEphemeral": true
        }
      }
    ]
  },
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>"
}
```
<!-- BEEFTV_PLUGIN_MANIFEST_END -->
