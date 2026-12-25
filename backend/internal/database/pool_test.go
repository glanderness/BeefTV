package database

import "testing"

func TestPostgresPoolLimitsFromEnv(t *testing.T) {
	t.Setenv("CANVAS_DB_MAX_OPEN_CONNS", "")
	t.Setenv("CANVAS_DB_MAX_IDLE_CONNS", "")
	open, idle := postgresPoolLimitsFromEnv()
	if open != 16 || idle != 5 {
		t.Fatalf("default limits = (%d, %d), want (16, 5)", open, idle)
	}

	t.Setenv("CANVAS_DB_MAX_OPEN_CONNS", "10")
	t.Setenv("CANVAS_DB_MAX_IDLE_CONNS", "20")
	open, idle = postgresPoolLimitsFromEnv()
	if open != 10 || idle != 10 {
		t.Fatalf("clamped idle = (%d, %d), want (10, 10)", open, idle)
	}

	t.Setenv("CANVAS_DB_MAX_OPEN_CONNS", "999")
	t.Setenv("CANVAS_DB_MAX_IDLE_CONNS", "-1")
	open, idle = postgresPoolLimitsFromEnv()
	if open != 100 || idle != 5 {
		t.Fatalf("clamped max/invalid idle = (%d, %d), want (100, 5)", open, idle)
	}
}
