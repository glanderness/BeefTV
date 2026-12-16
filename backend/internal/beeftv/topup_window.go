package beeftv

import (
	"errors"
	"strings"
)

func checkoutWindowTitleForMethod(method string) string {
	switch strings.ToLower(strings.TrimSpace(method)) {
	case "card":
		return "国际银行卡支付"
	case "alipay":
		return "支付宝收银台"
	case "wxpay":
		return "微信支付"
	default:
		return "账户充值"
	}
}

func (s *Service) clearCheckoutWindowError(tradeNo string) {
	if s == nil {
		return
	}
	trimmed := strings.TrimSpace(tradeNo)
	s.checkoutWindowMu.Lock()
	if trimmed == "" || s.checkoutWindowErrTradeNo == trimmed {
		s.checkoutWindowErrTradeNo = ""
		s.checkoutWindowErr = ""
	}
	s.checkoutWindowMu.Unlock()
}

func (s *Service) recordCheckoutWindowFailure(tradeNo string, gen uint64, reason string) {
	if s == nil {
		return
	}
	msg := strings.TrimSpace(reason)
	if msg == "" {
		msg = "应用内支付窗口加载失败，请点击「在系统浏览器中打开」完成付款。"
	}
	s.checkoutWindowMu.Lock()
	if s.activeCheckoutWindowGen == gen && s.activeCheckoutTradeNo == tradeNo {
		s.activeCheckoutTradeNo = ""
		s.checkoutWindowErrTradeNo = tradeNo
		s.checkoutWindowErr = msg
	}
	s.checkoutWindowMu.Unlock()
}

func (s *Service) checkoutWindowErrorForTrade(tradeNo string) string {
	if s == nil {
		return ""
	}
	trimmed := strings.TrimSpace(tradeNo)
	if trimmed == "" {
		return ""
	}
	s.checkoutWindowMu.Lock()
	defer s.checkoutWindowMu.Unlock()
	if s.checkoutWindowErrTradeNo == trimmed {
		return s.checkoutWindowErr
	}
	return ""
}

func (s *Service) openCheckoutWindowForTrade(tradeNo, targetURL, title, returnOrigin string) error {
	if s == nil || s.openCheckoutWindow == nil {
		return errors.New("当前平台不支持应用内支付窗口")
	}
	trimmedTrade := strings.TrimSpace(tradeNo)
	s.checkoutWindowMu.Lock()
	s.activeCheckoutWindowGen++
	gen := s.activeCheckoutWindowGen
	s.activeCheckoutTradeNo = trimmedTrade
	if s.checkoutWindowErrTradeNo == trimmedTrade {
		s.checkoutWindowErrTradeNo = ""
		s.checkoutWindowErr = ""
	}
	s.checkoutWindowMu.Unlock()

	err := s.openCheckoutWindow(targetURL, title, returnOrigin, func(reason string) {
		s.recordCheckoutWindowFailure(trimmedTrade, gen, reason)
	})
	if err != nil {
		s.checkoutWindowMu.Lock()
		if s.activeCheckoutWindowGen == gen && s.activeCheckoutTradeNo == trimmedTrade {
			s.activeCheckoutTradeNo = ""
		}
		s.checkoutWindowMu.Unlock()
		return err
	}
	return nil
}

// CloseCheckoutWindow closes the in-app checkout window. When tradeNo is
// non-empty, only a window owned by that trade is closed so stale polls or
// another pane cannot dismiss an active checkout for a different order.
func (s *Service) CloseCheckoutWindow(tradeNo string) bool {
	if s == nil {
		return false
	}
	trimmed := strings.TrimSpace(tradeNo)
	s.checkoutWindowMu.Lock()
	if trimmed != "" && s.activeCheckoutTradeNo != trimmed {
		if s.checkoutWindowErrTradeNo == trimmed {
			s.checkoutWindowErrTradeNo = ""
			s.checkoutWindowErr = ""
		}
		s.checkoutWindowMu.Unlock()
		return false
	}
	s.activeCheckoutWindowGen++
	s.activeCheckoutTradeNo = ""
	if trimmed == "" || s.checkoutWindowErrTradeNo == trimmed {
		s.checkoutWindowErrTradeNo = ""
		s.checkoutWindowErr = ""
	}
	closeFn := s.closeCheckoutWindow
	s.checkoutWindowMu.Unlock()
	if closeFn != nil {
		closeFn()
	}
	return true
}
