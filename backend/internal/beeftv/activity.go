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

type AccountActivityUsageItem struct {
	ID        int64  `json:"id"`
	CreatedAt int64  `json:"created_at"`
	Kind      string `json:"kind"`
	ModelName string `json:"model_name,omitempty"`
	Summary   string `json:"summary"`
	Quota     int64  `json:"quota"`
	AmountCNY string `json:"amount_cny"`
	Credits   int64  `json:"credits,omitempty"`
}

type AccountActivityTopUpItem struct {
	ID            int64  `json:"id"`
	TradeNo       string `json:"trade_no"`
	PaymentMethod string `json:"payment_method"`
	Status        string `json:"status"`
	AmountCNY     string `json:"amount_cny"`
	CreditCNY     string `json:"credit_cny"`
	Credits       int64  `json:"credits,omitempty"`
	CreatedAt     int64  `json:"created_at"`
	CompletedAt   int64  `json:"completed_at,omitempty"`
}

type AccountActivityLotItem struct {
	ID               int64  `json:"id"`
	SourceType       string `json:"source_type"`
	TotalCredits     int64  `json:"total_credits"`
	RemainingCredits int64  `json:"remaining_credits"`
	ExpiredCredits   int64  `json:"expired_credits"`
	ExpiresAt        int64  `json:"expires_at"`
	Status           string `json:"status"`
	CreatedAt        int64  `json:"created_at"`
}

type AccountActivityView struct {
	Tab                 string          `json:"tab"`
	Page                int             `json:"page"`
	PageSize            int             `json:"pageSize"`
	Total               int64           `json:"total"`
	HasMore             bool            `json:"hasMore"`
	Items               json.RawMessage `json:"items"`
	BillingUnit         string          `json:"billingUnit,omitempty"`
	CreditsPerCNY       int             `json:"creditsPerCny,omitempty"`
	CreditsBalance      *int64          `json:"creditsBalance,omitempty"`
	BalanceCNY          string          `json:"balanceCny,omitempty"`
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
			BalanceCNY string          `json:"balance_cny"`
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
	}
	return AccountActivityView{
		Tab:                 envelope.Data.Tab,
		Page:                envelope.Data.Page,
		PageSize:            envelope.Data.PageSize,
		Total:               envelope.Data.Total,
		HasMore:             envelope.Data.HasMore,
		Items:               items,
		BillingUnit:         envelope.Data.BillingUnit,
		CreditsPerCNY:       envelope.Data.CreditsPerCNY,
		CreditsBalance:      envelope.Data.CreditsBalance,
		BalanceCNY:          envelope.Data.BalanceCNY,
		Edition:             envelope.Data.Edition,
		CreditsExpiryPolicy: envelope.Data.CreditsExpiryPolicy,
	}, nil
}
