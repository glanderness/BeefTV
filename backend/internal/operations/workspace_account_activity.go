package operations

import (
	"context"
	"encoding/json"
	"strings"

	"infinite-canvas/backend/internal/beeftv"
)

// AccountActivityHost exposes strictly read-only wallet balance, consumption,
// pre-deduct/refund adjustments, top-up orders, and credit lots from the
// connected BeefTV account.
type AccountActivityHost interface {
	AccountActivity(ctx context.Context, tab string, page, pageSize int) (beeftv.AccountActivityView, error)
}

func registerWorkspaceAccountActivityOp(r *Registry) {
	r.Register(Op{
		ID:              "workspace.account.activity",
		Category:        "workspace",
		Summary:         "只读查询当前 BeefTV 账号钱包余额、消费扣费、预扣退差、充值订单与积分有效期批次（不含任何密钥或支付动作）",
		ReadOnly:        true,
		AssistantCanvas: true,
		NoTurnCanvas:    true,
		Scope:           ScopeWorkspaceRead,
		Params: json.RawMessage(`{
			"type": "object",
			"properties": {
				"tab": {
					"type": "string",
					"enum": ["usage", "topups", "lots"],
					"description": "查询明细类型：usage 消费与预扣/退差（默认）、topups 充值订单、lots 积分批次与有效期"
				},
				"page": {
					"type": "integer",
					"minimum": 1,
					"maximum": 1000,
					"description": "页码（默认 1）"
				},
				"pageSize": {
					"type": "integer",
					"minimum": 1,
					"maximum": 50,
					"description": "每页条数（默认 20，最大 50）"
				}
			},
			"additionalProperties": false
		}`),
		Handler: opWorkspaceAccountActivity,
	})
}

func opWorkspaceAccountActivity(ctx *Context, raw json.RawMessage) (any, error) {
	if ctx.AccountActivity == nil {
		return nil, Unsupported("account_activity_unavailable", "当前运行环境尚未连接 BeefTV 账户，无法查询余额与消费明细")
	}
	var args struct {
		Tab      string `json:"tab"`
		Page     int    `json:"page"`
		PageSize int    `json:"pageSize"`
	}
	if len(raw) > 0 {
		if err := decodeParams(raw, &args); err != nil {
			return nil, err
		}
	}
	tab := strings.ToLower(strings.TrimSpace(args.Tab))
	if tab == "" {
		tab = "usage"
	}
	if tab != "usage" && tab != "topups" && tab != "lots" {
		return nil, InvalidArg("invalid_tab", "tab 仅支持 usage、topups 或 lots")
	}
	page := args.Page
	if page <= 0 {
		page = 1
	} else if page > 1000 {
		page = 1000
	}
	pageSize := args.PageSize
	if pageSize <= 0 {
		pageSize = 20
	} else if pageSize > 50 {
		pageSize = 50
	}
	view, err := ctx.AccountActivity.AccountActivity(ctx.Context, tab, page, pageSize)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return view, nil
}
