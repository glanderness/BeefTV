# Kling Image 4.0 接口字段

## 协议身份

- 插件 ID：`kling-v4-image`。
- Provider ID：`kling-v4-image`。
- 能力：`image`。
- 默认 Base URL：`https://api-beijing.klingai.com`。
- 鉴权驱动：`bearer`（新版可灵开发者平台单 API Key）。
- 创建：`POST /image-generation/kling-4.0`（根路径，无 `/v1` 前缀）。
- 查询：`GET /tasks?task_ids={{taskId}}`。

## 配置字段

| 字段 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `apiKey` | secret | 是 | Kling API Key (`api-key-kling-...`) |

## 统一字段映射

| 统一字段 | 类型 | 必填 | 上游映射 | 说明 |
| --- | --- | --- | --- | --- |
| `model` | string | 是 | URL path 校验 | `kling-image-4.0` 或 `kling-4.0`（兼容带前缀写法）。 |
| `prompt` | string | 是 | `contents[0].text` | 图片提示词，支持 `@image_1` 引用参考图。 |
| `images` | media[] | 否 | `contents[type=refer_image]` | 最多 10 张参考图，按顺序自动编号 `image_1`…`image_10`；单张建议不超过 30 MB。 |
| `imageCount` | integer | 否 | `settings.n` | 单图模式输出张数（1–9）。 |
| `aspectRatio` | string | 否 | `settings.aspect_ratio` | `16:9` / `9:16` / `1:1` / `4:3` / `3:4` / `3:2` / `2:3` / `21:9` / `auto`。 |
| `resolution` | string | 否 | `settings.resolution` | `2k` / `4k` / `8k`（未指定或 `auto` 时默认 `2k`）。 |
| `watermark` | boolean | 否 | `options.watermark_info.enabled` | 是否同时生成含水印版本。 |
| `providerOptions` | object | 否 | `settings` / 顶层扩展 | 支持 `result_type`（`single`/`series`）、`series_amount`（仅 `series` 生效：`2–10`/`auto`）与顶层浅合并 `body`。 |

## 响应与错误

插件把上游 `data.id` / `data[0].status` / `data[0].outputs[type=image]` 与 `usage`/`billing` 映射为统一结果，优先读取任务级错误描述（`data[0].error.message` / `data[0].message` / `data[0].task_status_msg` / `data[0].fail_reason`）。临时图片 URL 标记为 ephemeral，由宿主立即下载持久化；HTTP 错误、非零业务 `code` 与 `error.code` 保持失败语义。

## 兼容边界

本插件使用 `beeftv.plugin/v3` 清单（含 `variables`），仅适配可灵新一代 Kling 4.0 Bearer API（`POST /image-generation/kling-4.0` + `GET /tasks?task_ids=...`）；旧版 v1/v2 AK+SK JWT 接口请继续使用 `kling-image`。

<!-- BEEFTV_PLUGIN_MANIFEST_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "beeftv.plugin/v3",
  "id": "kling-v4-image",
  "name": "Kling Image 4.0",
  "version": "1.0.0",
  "author": "BeefTV",
  "description": "Kling Image 4.0 新版 API（Bearer API Key，支持 2K/4K/8K、多图参考与连贯组图）。",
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
        "id": "kling-v4-image",
        "label": "Kling Image 4.0",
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
        "baseUrl": "https://api-beijing.klingai.com",
        "requiresPublicMediaUrls": false,
        "mediaTransport": {
          "image": "inline"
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
            "description": "模型标识（kling-image-4.0 或 kling-4.0）。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": true,
            "mapping": "contents[0].text",
            "description": "图片提示词。"
          },
          {
            "name": "images",
            "type": "media[]",
            "required": false,
            "mapping": "contents[type=refer_image]",
            "description": "参考图，最多 10 张，自动分配 image_1..image_N 引用 ID。"
          },
          {
            "name": "imageCount",
            "type": "integer",
            "required": false,
            "mapping": "settings.n",
            "description": "单图模式输出数量（1–9）。"
          },
          {
            "name": "aspectRatio",
            "type": "string",
            "required": false,
            "mapping": "settings.aspect_ratio",
            "description": "画面比例，默认 auto。"
          },
          {
            "name": "resolution",
            "type": "string",
            "required": false,
            "mapping": "settings.resolution",
            "description": "分辨率档位：2k / 4k / 8k（未指定或 auto 时默认 2k）。"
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
            "mapping": "settings/body",
            "description": "支持 result_type（single/series）、series_amount（2-10/auto）与顶层浅合并扩展字段 body。"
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
            "name": "resultType",
            "value": {
              "$coalesce": [
                {
                  "$lower": {
                    "$trim": {
                      "$coalesce": [
                        {
                          "$ref": "request.providerOptions.kling-v4-image.result_type"
                        },
                        ""
                      ]
                    }
                  }
                },
                "single"
              ]
            }
          },
          {
            "name": "reqResolution",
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
            "name": "reqQuality",
            "value": {
              "$lower": {
                "$trim": {
                  "$coalesce": [
                    {
                      "$ref": "request.quality"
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
                  "$not": {
                    "$in": [
                      {
                        "$ref": "vars.reqResolution"
                      },
                      [
                        "",
                        "auto",
                        "any"
                      ]
                    ]
                  }
                },
                "then": {
                  "$ref": "vars.reqResolution"
                },
                "else": {
                  "$if": {
                    "condition": {
                      "$not": {
                        "$in": [
                          {
                            "$ref": "vars.reqQuality"
                          },
                          [
                            "",
                            "auto",
                            "any"
                          ]
                        ]
                      }
                    },
                    "then": {
                      "$ref": "vars.reqQuality"
                    },
                    "else": "2k"
                  }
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
                  "kling-image-4.0",
                  "kling-4.0"
                ]
              ]
            },
            "message": "Kling Image 4.0 插件仅支持 kling-image-4.0 或 kling-4.0 模型"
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
            "message": "Kling Image 4.0 最多支持 10 张参考图"
          },
          {
            "assert": {
              "$in": [
                {
                  "$ref": "vars.resultType"
                },
                [
                  "single",
                  "series"
                ]
              ]
            },
            "message": "Kling Image 4.0 的 result_type 仅支持 single 或 series"
          },
          {
            "assert": {
              "$or": [
                {
                  "$eq": [
                    {
                      "$ref": "vars.resultType"
                    },
                    "series"
                  ]
                },
                {
                  "$lte": [
                    {
                      "$coalesce": [
                        {
                          "$ref": "request.imageCount"
                        },
                        1
                      ]
                    },
                    9
                  ]
                }
              ]
            },
            "message": "Kling Image 4.0 单图模式每次最多生成 9 张"
          },
          {
            "assert": {
              "$in": [
                {
                  "$ref": "vars.resolution"
                },
                [
                  "2k",
                  "4k",
                  "8k"
                ]
              ]
            },
            "message": "Kling Image 4.0 分辨率仅支持 2k、4k 或 8k"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/image-generation/kling-4.0",
          "originPath": true,
          "contentType": "application/json",
          "body": {
            "$merge": [
              {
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
                          "$sortByOrder": {
                            "$ref": "request.images"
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
                    }
                  ]
                },
                "settings": {
                  "result_type": {
                    "$ref": "vars.resultType"
                  },
                  "n": {
                    "$omitEmpty": {
                      "$if": {
                        "condition": {
                          "$and": [
                            {
                              "$ne": [
                                {
                                  "$ref": "vars.resultType"
                                },
                                "series"
                              ]
                            },
                            {
                              "$gt": [
                                {
                                  "$ref": "request.imageCount"
                                },
                                0
                              ]
                            }
                          ]
                        },
                        "then": {
                          "$toInt": {
                            "$ref": "request.imageCount"
                          }
                        },
                        "else": null
                      }
                    }
                  },
                  "series_amount": {
                    "$omitEmpty": {
                      "$if": {
                        "condition": {
                          "$eq": [
                            {
                              "$ref": "vars.resultType"
                            },
                            "series"
                          ]
                        },
                        "then": {
                          "$ref": "request.providerOptions.kling-v4-image.series_amount"
                        },
                        "else": null
                      }
                    }
                  },
                  "resolution": {
                    "$ref": "vars.resolution"
                  },
                  "aspect_ratio": {
                    "$if": {
                      "condition": {
                        "$in": [
                          {
                            "$ref": "vars.aspectRatio"
                          },
                          [
                            "16:9",
                            "9:16",
                            "1:1",
                            "4:3",
                            "3:4",
                            "3:2",
                            "2:3",
                            "21:9",
                            "auto"
                          ]
                        ]
                      },
                      "then": {
                        "$ref": "vars.aspectRatio"
                      },
                      "else": "auto"
                    }
                  }
                },
                "options": {
                  "watermark_info": {
                    "enabled": {
                      "$toBool": {
                        "$ref": "request.watermark"
                      }
                    }
                  }
                }
              },
              {
                "$coalesce": [
                  {
                    "$ref": "request.providerOptions.kling-v4-image.body"
                  },
                  {
                    "$ref": "request.providerOptions.kling-v4-image.extra_body"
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
          "images": {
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
                  "image"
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
