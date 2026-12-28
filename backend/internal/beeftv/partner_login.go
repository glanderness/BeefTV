package beeftv

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"infinite-canvas/backend/internal/kernel"
)

// PartnerTicketInput carries a short-lived partner-signed ticket issued by an
// enterprise partner backend for seamless BeefTV login.
type PartnerTicketInput struct {
	Partner   string `json:"partner"`
	UID       string `json:"uid"`
	Timestamp int64  `json:"ts"`
	Nonce     string `json:"nonce"`
	Signature string `json:"sig"`
}

type partnerExchangeRequest struct {
	Partner       string `json:"partner"`
	UID           string `json:"uid"`
	Timestamp     int64  `json:"ts"`
	Nonce         string `json:"nonce"`
	Signature     string `json:"sig"`
	Hostname      string `json:"hostname"`
	ClientVersion string `json:"client_version"`
}

type partnerExchangeResponse struct {
	tokenSuccess
	PartnerCode     string `json:"partner_code,omitempty"`
	ExternalUID     string `json:"external_uid,omitempty"`
	MigratedCredits int64  `json:"migrated_credits,omitempty"`
}

func formatInlinePartnerLabel(label string) string {
	trimmed := strings.TrimSpace(label)
	if trimmed == "" {
		return "合作软件"
	}
	runes := []rune(trimmed)
	isEdgeASCII := func(r rune) bool {
		return (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9')
	}
	lead := ""
	if isEdgeASCII(runes[0]) {
		lead = " "
	}
	tail := ""
	if isEdgeASCII(runes[len(runes)-1]) {
		tail = " "
	}
	return lead + trimmed + tail
}

func hasControlChars(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] == 0x7f {
			return true
		}
	}
	return false
}

// AllowCustomChannels reports whether third-party BYOK channels are permitted.
// Enterprise/Biz mode disables BYOK unless the server explicitly permits it.
func (s *Service) AllowCustomChannels() bool {
	if IsBizEditionEnv() {
		return false
	}
	if s == nil {
		return true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.AllowCustomChannels != nil {
		return *s.state.AllowCustomChannels
	}
	origin := s.state.AuthorizationOrigin
	if origin == "" {
		origin = s.origin
	}
	if strings.EqualFold(strings.TrimSpace(s.state.Edition), EditionBiz) || strings.EqualFold(origin, BizOrigin) {
		return false
	}
	return true
}

func cloneInt64Ptr(src *int64) *int64 {
	if src == nil {
		return nil
	}
	v := *src
	return &v
}

func cloneBoolPtr(src *bool) *bool {
	if src == nil {
		return nil
	}
	v := *src
	return &v
}

func (s *Service) resetBizWalletFieldsLocked() {
	s.state.Edition = ""
	s.state.BillingUnit = ""
	s.state.CreditsPerCNY = 0
	s.state.CreditsBalance = nil
	s.state.NextExpiringCredits = nil
	s.state.NextExpiringAt = 0
	s.state.ExpiringSoon = false
	s.state.CreditsExpiryPolicy = ""
	s.state.AllowCustomChannels = nil
}

func (s *Service) applyBizWalletFieldsLocked(fields bizWalletFields) {
	if trimmed := strings.TrimSpace(fields.Edition); trimmed != "" {
		s.state.Edition = trimmed
	}
	if trimmed := strings.TrimSpace(fields.BillingUnit); trimmed != "" {
		s.state.BillingUnit = trimmed
		if trimmed != "credits" {
			s.state.CreditsPerCNY = 0
			s.state.CreditsBalance = nil
			s.state.NextExpiringCredits = nil
			s.state.NextExpiringAt = 0
			s.state.ExpiringSoon = false
			s.state.CreditsExpiryPolicy = ""
		}
	}
	if fields.CreditsPerCNY > 0 {
		s.state.CreditsPerCNY = fields.CreditsPerCNY
	}
	if fields.CreditsBalance != nil {
		s.state.CreditsBalance = cloneInt64Ptr(fields.CreditsBalance)
	}
	// Treat expiry bucket as authoritative whenever a credits payload arrives so
	// depleted/cleared expiring lots never leave a stale warning behind.
	if fields.BillingUnit == "credits" || fields.CreditsBalance != nil || fields.NextExpiringCredits != nil {
		s.state.NextExpiringCredits = cloneInt64Ptr(fields.NextExpiringCredits)
		s.state.NextExpiringAt = fields.NextExpiringAt
		s.state.ExpiringSoon = fields.ExpiringSoon
	}
	if trimmed := strings.TrimSpace(fields.CreditsExpiryPolicy); trimmed != "" {
		s.state.CreditsExpiryPolicy = trimmed
	}
	if fields.AllowCustomChannels != nil {
		s.state.AllowCustomChannels = cloneBoolPtr(fields.AllowCustomChannels)
	}
}

func (s *Service) populateBizSummaryLocked(summary *Summary) {
	if summary == nil {
		return
	}
	isBiz := IsBizEditionEnv() ||
		strings.EqualFold(strings.TrimSpace(s.state.Edition), EditionBiz) ||
		strings.EqualFold(strings.TrimSpace(s.state.AuthorizationOrigin), BizOrigin) ||
		strings.EqualFold(strings.TrimSpace(s.origin), BizOrigin)

	summary.Edition = s.state.Edition
	summary.BillingUnit = s.state.BillingUnit
	summary.CreditsPerCNY = s.state.CreditsPerCNY
	summary.CreditsExpiryPolicy = s.state.CreditsExpiryPolicy
	if s.state.hasCredential() {
		summary.CreditsBalance = cloneInt64Ptr(s.state.CreditsBalance)
		summary.NextExpiringCredits = cloneInt64Ptr(s.state.NextExpiringCredits)
		summary.NextExpiringAt = s.state.NextExpiringAt
		summary.ExpiringSoon = s.state.ExpiringSoon
	}
	if s.state.AllowCustomChannels != nil {
		summary.AllowCustomChannels = cloneBoolPtr(s.state.AllowCustomChannels)
	} else if isBiz {
		disabled := false
		summary.AllowCustomChannels = &disabled
	}
	if isBiz {
		if summary.Edition == "" {
			summary.Edition = EditionBiz
		}
		if summary.BillingUnit == "" {
			summary.BillingUnit = "credits"
		}
		if summary.CreditsPerCNY <= 0 {
			summary.CreditsPerCNY = 100
		}
		if summary.CreditsExpiryPolicy == "" {
			summary.CreditsExpiryPolicy = "next_month_end"
		}
		if partnerName := PartnerName(); partnerName != "" {
			summary.PartnerName = partnerName
		}
	}
}

// PartnerLogin exchanges a short-lived HMAC-signed partner ticket at
// POST <configuredOrigin>/api/beeftv/partner/exchange, saves the resulting
// managed API key directly without a browser device-code poll loop, and syncs
// the model catalog. Always binds strictly to the process-configured origin.
func (s *Service) PartnerLogin(ctx context.Context, input PartnerTicketInput) (Summary, error) {
	if s == nil {
		return Summary{}, kernel.NewAppError(http.StatusServiceUnavailable, "企业连接服务尚未初始化")
	}
	if s.webMode {
		return Summary{}, kernel.Forbidden("网页版不支持合作方票据登录")
	}
	partner := strings.ToLower(strings.TrimSpace(input.Partner))
	uid := strings.TrimSpace(input.UID)
	nonce := strings.TrimSpace(input.Nonce)
	sig := strings.TrimSpace(input.Signature)
	if partner == "" || uid == "" || len(uid) > 128 || input.Timestamp <= 0 || len(nonce) < 16 || len(nonce) > 128 || sig == "" ||
		hasControlChars(partner) || hasControlChars(uid) || hasControlChars(nonce) || hasControlChars(sig) {
		return Summary{}, kernel.BadAuthRequest("合作方登录票据参数无效")
	}
	targetOrigin := s.origin
	if targetOrigin == "" {
		targetOrigin = s.Origin()
	}
	if err := s.beginWork(); err != nil {
		return Summary{}, kernel.NewAppError(http.StatusServiceUnavailable, err.Error())
	}
	defer s.workers.Done()

	reqCtx := ctx
	if reqCtx == nil {
		reqCtx = s.lifecycle
	}
	boundedCtx, cancel := context.WithTimeout(reqCtx, 15*time.Second)
	defer cancel()

	bodyBytes, err := json.Marshal(partnerExchangeRequest{
		Partner:       partner,
		UID:           uid,
		Timestamp:     input.Timestamp,
		Nonce:         nonce,
		Signature:     sig,
		Hostname:      s.hostname,
		ClientVersion: s.clientVersion,
	})
	if err != nil {
		return Summary{}, kernel.WrapAppError(http.StatusInternalServerError, "编码合作方登录请求失败", err)
	}
	req, err := http.NewRequestWithContext(boundedCtx, http.MethodPost, ProviderBaseURL(targetOrigin)+"/api/beeftv/partner/exchange", bytes.NewReader(bodyBytes))
	if err != nil {
		return Summary{}, kernel.WrapAppError(http.StatusInternalServerError, "构建合作方登录请求失败", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return s.Status(), mapTransportError(err, "无法连接 BeefTV 企业版服务，请检查网络后重试")
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if readErr != nil {
		return s.Status(), kernel.WrapAppError(http.StatusBadGateway, "读取合作方登录响应失败", readErr)
	}
	if resp.StatusCode >= 300 {
		partnerInline := formatInlinePartnerLabel(PartnerName())
		code := parseOAuthError(raw)
		switch code {
		case "ticket_expired", "ticket_replayed":
			return s.Status(), kernel.Unauthorized("登录状态已过期，请回到" + partnerInline + "重新打开 BeefTV")
		case "invalid_signature", "invalid_partner":
			return s.Status(), kernel.Unauthorized("登录验证未通过，请回到" + partnerInline + "重新打开 BeefTV")
		case "account_disabled":
			return s.Status(), kernel.Forbidden("当前账号已被停用，请联系管理员")
		case "biz_edition_disabled":
			return s.Status(), kernel.Forbidden("当前服务端未开启企业版合作登录")
		}
		if resp.StatusCode == http.StatusUnauthorized {
			return s.Status(), kernel.Unauthorized("登录验证未通过，请回到" + partnerInline + "重新打开 BeefTV")
		}
		if resp.StatusCode == http.StatusTooManyRequests {
			if rawRetry := strings.TrimSpace(resp.Header.Get("Retry-After")); rawRetry != "" {
				if secs, convErr := strconv.Atoi(rawRetry); convErr == nil && secs > 0 {
					return s.Status(), kernel.RateLimited(fmt.Sprintf("登录请求过于频繁，请等待 %d 秒后重试", secs))
				}
			}
			return s.Status(), kernel.RateLimited("登录请求过于频繁，请稍后重试")
		}
		if resp.StatusCode >= 500 {
			return s.Status(), kernel.NewAppError(http.StatusBadGateway, "BeefTV 企业版登录服务暂时不可用，请稍后重试")
		}
		return s.Status(), kernel.BadAuthRequest("登录请求未通过，请回到" + partnerInline + "重试")
	}

	var parsed partnerExchangeResponse
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return s.Status(), kernel.WrapAppError(http.StatusBadGateway, "合作方登录响应格式无效", err)
	}
	accountID, tokenID, err := validateTokenSuccess(targetOrigin, parsed.tokenSuccess)
	if err != nil {
		return s.Status(), kernel.NewAppError(http.StatusBadGateway, err.Error())
	}
	encrypted, err := encryptSecret(s.dataDir, parsed.APIKey)
	if err != nil {
		return s.Status(), kernel.WrapAppError(http.StatusInternalServerError, errStore.Error(), err)
	}

	s.mu.Lock()
	if s.pollCancel != nil {
		s.pollCancel()
		s.pollCancel = nil
	}
	previousAccount := ""
	if s.state.Account != nil {
		previousAccount = s.state.Account.ID.String()
	}
	previousEncrypted := s.state.EncryptedAPIKey
	previousOrigin := s.state.AuthorizationOrigin
	if previousOrigin == "" {
		previousOrigin = s.state.ProviderBaseURL
	}
	account := parsed.Account
	account.ID = wireID(accountID)
	s.state.AuthorizationOrigin = targetOrigin
	s.state.ProviderBaseURL = ProviderBaseURL(targetOrigin)
	s.state.EncryptedAPIKey = encrypted
	s.state.Market = "enterprise"
	s.state.Group = "enterprise"
	s.state.Account = &account
	s.state.KeyName = parsed.KeyName
	s.state.TokenID = tokenID
	s.state.Device = nil
	s.state.Acked = true
	s.state.CatalogOK = false
	s.state.CatalogETag = ""
	s.state.CatalogSyncedAt = ""
	s.state.CatalogClientVersion = ""
	s.state.CatalogParserVersion = 0
	s.pendingCatalogETag = ""
	s.lastCatalogCheckAt = time.Time{}
	s.lastCatalogAttemptAt = time.Time{}
	s.catalogFailures = 0
	s.state.AssistantDefaultPending = true
	s.state.Status = StateConnected
	s.state.ConnectedAt = s.now().UTC().Format(time.RFC3339Nano)
	s.state.LastError = ""
	s.balanceSeq++
	s.state.QuotaPerUnit = parsed.QuotaPerUnit
	s.state.Balance, s.state.BalanceCNY = normalizeRemoteBalance(parsed.BalanceCNY, parsed.Quota, BalanceUnknown, "")
	s.resetBizWalletFieldsLocked()
	s.applyBizWalletFieldsLocked(parsed.bizWalletFields)
	if previousAccount == "" || previousAccount != accountID {
		s.state.ActiveTeamID = ""
		s.state.ActiveTeamName = ""
		s.state.Teams = nil
		s.state.TeamsSynced = false
	}
	if parsed.Teams != nil {
		s.state.Teams = normalizeConnectionTeams(parsed.Teams, parsed.QuotaPerUnit)
		s.state.TeamsSynced = true
	}
	if rev, changed, syncErr := syncBeefTVBaseURL(s.provider, s.state.ProviderBaseURL); syncErr == nil && rev > 0 && changed {
		s.state.CatalogConfigRevision = rev
	}
	if err := s.persistState(s.state); err != nil {
		s.state.Status = StateStoreError
		s.state.LastError = errStore.Error()
		s.mu.Unlock()
		return s.Status(), kernel.WrapAppError(http.StatusInternalServerError, errStore.Error(), err)
	}
	s.mu.Unlock()

	if previousEncrypted != "" && previousAccount != "" && previousAccount != accountID && strings.EqualFold(previousOrigin, targetOrigin) {
		if oldKey, decryptErr := decryptSecret(s.dataDir, previousEncrypted); decryptErr == nil && oldKey != "" && oldKey != parsed.APIKey {
			_ = s.revokeRemote(oldKey)
		}
	}
	// Best-effort catalog refresh immediately so models are ready right after SSO login.
	_ = s.finalizeSavedCredential(boundedCtx, previousAccount)
	s.notifySpaceChanged()
	summary := s.Status()
	summary.MigratedCredits = parsed.MigratedCredits
	return summary, nil
}
