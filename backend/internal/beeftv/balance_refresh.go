package beeftv

import "time"

const defaultBalanceRefreshDelay = 1500 * time.Millisecond

func int64PtrEqual(a, b *int64) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}

// ScheduleBalanceRefresh debounces rapid task completions and refreshes the
// connected account balance in the background without blocking callers.
func (s *Service) ScheduleBalanceRefresh() {
	if s == nil || s.webMode {
		return
	}
	s.mu.Lock()
	if s.closed || s.balanceRefreshPending || !s.state.hasCredential() || s.state.Status != StateConnected {
		s.mu.Unlock()
		return
	}
	s.balanceRefreshPending = true
	delay := s.balanceRefreshDelay
	if delay <= 0 {
		delay = defaultBalanceRefreshDelay
	}
	s.workers.Add(1)
	s.mu.Unlock()

	go func() {
		defer s.workers.Done()
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-s.lifecycle.Done():
			s.mu.Lock()
			s.balanceRefreshPending = false
			s.mu.Unlock()
			return
		case <-timer.C:
		}
		// Clear pending flag before calling RefreshBalance so a new completion
		// arriving while this HTTP request is in flight triggers a follow-up.
		s.mu.Lock()
		s.balanceRefreshPending = false
		closed := s.closed
		connected := s.state.hasCredential() && s.state.Status == StateConnected
		s.mu.Unlock()
		if closed || !connected {
			return
		}
		_, _ = s.RefreshBalance(s.lifecycle)
	}()
}
