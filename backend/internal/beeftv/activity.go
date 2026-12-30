package beeftv

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"infinite-canvas/backend/internal/kernel"
)

const maxAccountActivityPage = 1000

type AccountActivityView struct {
	Tab                 string          `json:"tab"`
	Page                int             `json:"page"`
	PageSize            int             `json:"pageSize"`
	Total               int64           `json:"total"`
	HasMore             bool            `json:"hasMore"`
	Items               json.RawMessage `json:"items"`
	Currency            string          `json:"currency,omitempty"`
	BillingUnit         string          `json:"billingUnit,omitempty"`
	CreditsPerCNY       int             `json:"creditsPerCny,omitempty"`
	CreditsBalance      *int64          `json:"creditsBalance,omitempty"`
	BalanceCNY          string          `json:"balanceCny,omitempty"`
	BalanceUSD          string          `json:"balanceUsd,omitempty"`
	Edition             string          `json:"edition,omitempty"`
	CreditsExpiryPolicy string          `json:"creditsExpiryPolicy,omitempty"`
}

func (s *Service) AccountActivity(ctx context.Context, tab string, page, pageSize int) (AccountActivityView, error) {
	tab = strings.ToLower(strings.TrimSpace(tab))
	if tab == "" {
		tab = "usage"
	}
	if tab != "usage" && tab != "topups" && tab != "lots" {
		return AccountActivityView{}, kernel.BadAuthRequest("不支持的明细类型")
	}
	if page < 1 {
		page = 1
	}
	if page > maxAccountActivityPage {
		page = maxAccountActivityPage
	}
	if pageSize < 1 {
		pageSize = 20
	}
	if pageSize > 50 {
		pageSize = 50
	}

	q := url.Values{}
	q.Set("tab", tab)
	q.Set("page", strconv.Itoa(page))
	q.Set("page_size", strconv.Itoa(pageSize))
	path := fmt.Sprintf("/beeftv/account/activity?%s", q.Encode())

	status, raw, err := s.authedJSONRequest(ctx, 15*time.Second, http.MethodGet, path, nil)
	if err != nil {
		return AccountActivityView{}, err
	}
	if status >= 300 {
		return AccountActivityView{}, s.mapUpstreamStatusError(status, raw, "账户明细暂时不可用，请稍后重试")
	}

	var envelope struct {
		Success bool   `json:"success"`
		Message string `json:"message"`
		Data    struct {
			Tab        string          `json:"tab"`
			Page       int             `json:"page"`
			PageSize   int             `json:"page_size"`
			Total      int64           `json:"total"`
			HasMore    bool            `json:"has_more"`
			Items      json.RawMessage `json:"items"`
			Currency   string          `json:"currency"`
			BalanceCNY string          `json:"balance_cny"`
			BalanceUSD string          `json:"balance_usd"`
			bizWalletFields
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return AccountActivityView{}, kernel.WrapAppError(http.StatusBadGateway, "账户明细响应解析失败，请稍后重试", err)
	}
	if !envelope.Success {
		return AccountActivityView{}, s.mapUpstreamEnvelopeError(raw, "账户明细读取失败，请稍后重试")
	}
	items := envelope.Data.Items
	if len(items) == 0 || string(items) == "null" {
		items = json.RawMessage("[]")
	} else {
		var check []json.RawMessage
		if err := json.Unmarshal(items, &check); err != nil {
			return AccountActivityView{}, kernel.WrapAppError(http.StatusBadGateway, "账户明细格式异常，请稍后重试", err)
		}
	}
	return AccountActivityView{
		Tab:                 envelope.Data.Tab,
		Page:                envelope.Data.Page,
		PageSize:            envelope.Data.PageSize,
		Total:               envelope.Data.Total,
		HasMore:             envelope.Data.HasMore,
		Items:               items,
		Currency:            strings.TrimSpace(envelope.Data.Currency),
		BillingUnit:         envelope.Data.BillingUnit,
		CreditsPerCNY:       envelope.Data.CreditsPerCNY,
		CreditsBalance:      envelope.Data.CreditsBalance,
		BalanceCNY:          envelope.Data.BalanceCNY,
		BalanceUSD:          envelope.Data.BalanceUSD,
		Edition:             envelope.Data.Edition,
		CreditsExpiryPolicy: envelope.Data.CreditsExpiryPolicy,
	}, nil
}
