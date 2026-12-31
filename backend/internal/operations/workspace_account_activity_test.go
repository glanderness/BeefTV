package operations

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/beeftv"
)

type stubAccountActivityHost struct {
	gotTab      string
	gotPage     int
	gotPageSize int
	view        beeftv.AccountActivityView
	err         error
}

func (s *stubAccountActivityHost) AccountActivity(_ context.Context, tab string, page, pageSize int) (beeftv.AccountActivityView, error) {
	s.gotTab, s.gotPage, s.gotPageSize = tab, page, pageSize
	return s.view, s.err
}

func TestWorkspaceAccountActivityOp(t *testing.T) {
	if _, err := opWorkspaceAccountActivity(&Context{UserID: "owner"}, json.RawMessage(`{}`)); err == nil || !strings.Contains(err.Error(), "account_activity_unavailable") {
		t.Fatalf("expected account_activity_unavailable when host missing, got %v", err)
	}
	host := &stubAccountActivityHost{
		view: beeftv.AccountActivityView{
			Tab:        "usage",
			Page:       1,
			PageSize:   10,
			Total:      2,
			BalanceCNY: "18.00",
			Items:      json.RawMessage(`[{"kind":"consume","amount_cny":"-6.00"},{"kind":"refund","amount_cny":"4.00"}]`),
		},
	}
	res, err := opWorkspaceAccountActivity(&Context{UserID: "owner", AccountActivity: host}, json.RawMessage(`{"pageSize":10}`))
	if err != nil {
		t.Fatalf("default usage query failed: %v", err)
	}
	if host.gotTab != "usage" || host.gotPage != 1 || host.gotPageSize != 10 {
		t.Fatalf("unexpected forwarded args: tab=%q page=%d size=%d", host.gotTab, host.gotPage, host.gotPageSize)
	}
	view := res.(beeftv.AccountActivityView)
	if view.BalanceCNY != "18.00" || !strings.Contains(string(view.Items), "refund") {
		t.Fatalf("unexpected view: %+v", view)
	}
	if _, err := opWorkspaceAccountActivity(&Context{UserID: "owner", AccountActivity: host}, json.RawMessage(`{"tab":"bad"}`)); err == nil || !strings.Contains(err.Error(), "invalid_tab") {
		t.Fatalf("expected invalid_tab error, got %v", err)
	}
	for _, tab := range []string{"topups", "lots"} {
		if _, err := opWorkspaceAccountActivity(&Context{UserID: "owner", AccountActivity: host}, json.RawMessage(`{"tab":"`+tab+`","page":5000,"pageSize":200}`)); err != nil {
			t.Fatalf("tab %s failed: %v", tab, err)
		}
		if host.gotTab != tab || host.gotPage != 1000 || host.gotPageSize != 50 {
			t.Fatalf("expected clamped args for %s, got tab=%q page=%d size=%d", tab, host.gotTab, host.gotPage, host.gotPageSize)
		}
	}
	if _, err := opWorkspaceAccountActivity(&Context{UserID: "owner", AccountActivity: host}, json.RawMessage(`{"page":0,"pageSize":-3}`)); err != nil {
		t.Fatalf("non-positive paging coercion failed: %v", err)
	}
	if host.gotPage != 1 || host.gotPageSize != 20 {
		t.Fatalf("expected default paging 1/20, got %d/%d", host.gotPage, host.gotPageSize)
	}
	host.err = PermissionDenied("not_connected", "未连接账户")
	if _, err := opWorkspaceAccountActivity(&Context{UserID: "owner", AccountActivity: host}, json.RawMessage(`{}`)); err == nil || !strings.Contains(err.Error(), "not_connected") {
		t.Fatalf("expected host error passthrough, got %v", err)
	}
}
