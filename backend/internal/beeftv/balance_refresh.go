package beeftv

import "time"

const defaultBalanceRefreshDelay = 1500 * time.Millisecond

func (s *Service) canRefreshBalanceLocked() bool {
	if !s.state.hasCredential() || !s.state.Acked {
		return false
	}
	return s.state.Status == StateConnected || s.state.Status == StateCatalogFailed
}

// ScheduleBalanceRefresh debounces rapid task completions and runs a single
// in-flight RefreshBalance in the background without dropping trailing updates.
func (s *Service) ScheduleBalanceRefresh() {
	if s == nil || s.webMode {
		return
	}
	s.mu.Lock()
	if s.closed || !s.canRefreshBalanceLocked() {
		s.mu.Unlock()
		return
	}
	if s.balanceRefreshInFlight {
		s.balanceRefreshDirty = true
		s.mu.Unlock()
		return
	}
	s.balanceRefreshInFlight = true
	s.balanceRefreshDirty = false
	delay := s.balanceRefreshDelay
	if delay <= 0 {
		delay = defaultBalanceRefreshDelay
	}
	s.workers.Add(1)
	s.mu.Unlock()

	go func() {
		defer s.workers.Done()
		for {
			timer := time.NewTimer(delay)
			select {
			case <-s.lifecycle.Done():
				timer.Stop()
				s.mu.Lock()
				s.balanceRefreshInFlight = false
				s.balanceRefreshDirty = false
				s.mu.Unlock()
				return
			case <-timer.C:
			}

			s.mu.Lock()
			closed := s.closed
			eligible := s.canRefreshBalanceLocked()
			s.mu.Unlock()
			if closed || !eligible {
				s.mu.Lock()
				s.balanceRefreshInFlight = false
				s.balanceRefreshDirty = false
				s.mu.Unlock()
				return
			}

			_, _ = s.RefreshBalance(s.lifecycle)

			s.mu.Lock()
			if !s.balanceRefreshDirty || s.closed || !s.canRefreshBalanceLocked() {
				s.balanceRefreshInFlight = false
				s.balanceRefreshDirty = false
				s.mu.Unlock()
				return
			}
			s.balanceRefreshDirty = false
			delay = s.balanceRefreshDelay
			if delay <= 0 {
				delay = defaultBalanceRefreshDelay
			}
			s.mu.Unlock()
		}
	}()
}
