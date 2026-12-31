package operations

import "testing"

func TestFormatStemLabel(t *testing.T) {
	if got := formatStemLabel("vocals", "", 0); got != "人声" {
		t.Fatalf("got %q, want 人声", got)
	}
	if got := formatStemLabel("accompaniment", "accompaniment", 1); got != "伴奏" {
		t.Fatalf("got %q, want 伴奏", got)
	}
	if got := formatStemLabel("sfx", "footsteps and rain", 2); got != "音效 · footsteps and rain" {
		t.Fatalf("got %q", got)
	}
	if got := formatStemLabel("", "", 3); got != "音轨 4" {
		t.Fatalf("got %q, want 音轨 4", got)
	}
}

func TestParseSubtitleEntries(t *testing.T) {
	srt := "1\n00:00:00,500 --> 00:00:02,250\nHello world\n\n2\n00:00:03,000 --> 00:00:05,100\nSecond line\n"
	entries := parseSubtitleEntries(srt)
	if len(entries) != 2 {
		t.Fatalf("expected 2 entries, got %d", len(entries))
	}
	if entries[0]["startMs"] != int64(500) || entries[0]["endMs"] != int64(2250) || entries[0]["text"] != "Hello world" {
		t.Fatalf("unexpected entry 0: %#v", entries[0])
	}
	vtt := "WEBVTT\n\n00:01.000 --> 00:03.500\nCue text\n"
	vttEntries := parseSubtitleEntries(vtt)
	if len(vttEntries) != 1 || vttEntries[0]["startMs"] != int64(1000) || vttEntries[0]["text"] != "Cue text" {
		t.Fatalf("unexpected vtt entries: %#v", vttEntries)
	}
}
