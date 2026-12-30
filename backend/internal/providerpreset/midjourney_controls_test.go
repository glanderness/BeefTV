package providerpreset

import (
	"strings"
	"testing"
)

func TestMidjourneyPromptControls(t *testing.T) {
	c, ok := BeefTVImageContract("midjourney-v8.2")
	if !ok {
		t.Fatal("missing contract")
	}
	if len(c.Presets) != 30 {
		t.Fatalf("expected 30 presets (17 1K + 13 2K), got %d", len(c.Presets))
	}
	for _, preset := range c.Presets {
		got, err := c.GenerationPrompt("a red cube", preset.Size)
		expected := "a red cube"
		if preset.Ratio != "1:1" {
			expected += " --ar " + preset.Ratio
		}
		if preset.Tier == "2k" {
			expected += " --hd"
		}
		if err != nil || got != expected {
			t.Fatalf("%s: got %q err=%v, want %q", preset.Size, got, err, expected)
		}
	}
	if gotLegacy, err := c.GenerationPrompt("a red cube", "3360x1440"); err != nil || gotLegacy != "a red cube --ar 21:9 --hd" {
		t.Fatalf("legacy 3360x1440 alias failed: got %q err=%v", gotLegacy, err)
	}
	got, err := c.GenerationPrompt("a cube --ar 16:9", "1456x816")
	if err != nil || strings.Count(got, "--ar") != 1 {
		t.Fatalf("duplicate flags: %q %v", got, err)
	}
	// Prompt --ar, --hd, --q, --raw, --s, --p override UI defaults cleanly.
	gotOverride, err := c.GenerationPrompt("a cube --ar 16:9 --hd --q 2 --raw --s 500 --p m1234", "1024x1024")
	if err != nil || gotOverride != "a cube --ar 16:9 --hd --q 2 --raw --s 500 --p m1234" {
		t.Fatalf("prompt override failed: %q %v", gotOverride, err)
	}
	for _, prompt := range []string{"a cube --v 7", "a cube --repeat 4", "a cube --fast", "a cube --hd=1", "--ar 16:9"} {
		if _, err := c.GenerationPrompt(prompt, "1456x816"); err == nil {
			t.Fatalf("accepted invalid prompt %q", prompt)
		}
	}
	if _, err := c.GenerationPrompt(strings.Repeat("x", 12000), "1456x816"); err != nil {
		t.Fatalf("long prompt should be delegated to upstream, got %v", err)
	}
	if _, err := c.GenerationPrompt("a cube", "1824x1024"); err == nil {
		t.Fatal("unsupported size accepted")
	}
}

func TestIsMidjourneyImageModel(t *testing.T) {
	for _, m := range []string{"midjourney-v8.2", "beeftv::midjourney-v8.2", "midjourney", "custom::Midjourney-V7"} {
		if !IsMidjourneyImageModel(m) {
			t.Fatalf("expected %q to match Midjourney", m)
		}
	}
	for _, m := range []string{"gpt-image-2.6", "beeftv::nano-banana-3", "dola-seedream-5-5-261028", ""} {
		if IsMidjourneyImageModel(m) {
			t.Fatalf("did not expect %q to match Midjourney", m)
		}
	}
}

func TestComposeMidjourneyPrompt(t *testing.T) {
	// Empty prompt stays empty.
	if got := ComposeMidjourneyPrompt("   ", MidjourneyPromptOptions{Raw: "true"}); got != "" {
		t.Fatalf("expected empty prompt, got %q", got)
	}
	// Defaults (--q 1, --s 100, --c 0) are omitted cleanly.
	if got := ComposeMidjourneyPrompt("a red cube", MidjourneyPromptOptions{Raw: "false", Quality: "1", Stylize: "100", Chaos: "0"}); got != "a red cube" {
		t.Fatalf("expected bare prompt for defaults, got %q", got)
	}
	// Full structured options with --no appended last.
	got := ComposeMidjourneyPrompt("a red cube", MidjourneyPromptOptions{
		Raw:       "true",
		Quality:   "2",
		Stylize:   "250",
		Chaos:     "30",
		StyleCode: "1234567890",
		No:        "--no text, watermark",
	})
	want := "a red cube --raw --q 2 --s 250 --c 30 --sref 1234567890 --no text, watermark"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	// Clamping matches web helper (stylize 0..1000, chaos 0..100).
	clamped := ComposeMidjourneyPrompt("scene", MidjourneyPromptOptions{Stylize: "2000", Chaos: "150"})
	if clamped != "scene --s 1000 --c 100" {
		t.Fatalf("clamped mismatch: %q", clamped)
	}
	// Bare personalization code m1234 -> --p m1234.
	if p := ComposeMidjourneyPrompt("scene", MidjourneyPromptOptions{StyleCode: "mAb12_3"}); p != "scene --p mAb12_3" {
		t.Fatalf("personalization code mismatch: %q", p)
	}
	// Unicode dash chunked styleCode dedupes against inline --sref while appending --p.
	mixed := ComposeMidjourneyPrompt("scene \u2014sref 111", MidjourneyPromptOptions{StyleCode: "\u2014sref 222 \u2013\u2013p m9999"})
	if mixed != "scene \u2014sref 111 --p m9999" {
		t.Fatalf("unicode dash chunk dedup failed: %q", mixed)
	}
	// Inline flags suppress duplicates (including --style raw, --quality, --stylize, --chaos, --no).
	dedup := ComposeMidjourneyPrompt("scene --style raw --quality 4 --stylize 300 --chaos 10 --sref 99 --p m1111 --no blur", MidjourneyPromptOptions{
		Raw:       "true",
		Quality:   "2",
		Stylize:   "500",
		Chaos:     "50",
		StyleCode: "888",
		No:        "text",
	})
	if dedup != "scene --style raw --quality 4 --stylize 300 --chaos 10 --sref 99 --p m1111 --no blur" {
		t.Fatalf("expected inline flags to win without duplicates, got %q", dedup)
	}
	// Dangling --q followed by --ar=16:9 must NOT swallow structured mjQuality.
	danglingQ := ComposeMidjourneyPrompt("scene --q --ar=16:9", MidjourneyPromptOptions{Quality: "2"})
	if danglingQ != "scene --q --ar=16:9 --q 2" {
		t.Fatalf("dangling --q before --ar=16:9 should keep structured --q 2, got %q", danglingQ)
	}
	// Full-width space around inline flags still suppresses duplicates.
	fullWidth := ComposeMidjourneyPrompt("scene\u3000--raw\u3000--s 300", MidjourneyPromptOptions{Raw: "true", Stylize: "500"})
	if fullWidth != "scene\u3000--raw\u3000--s 300" {
		t.Fatalf("full-width space around inline flags should suppress duplicates, got %q", fullWidth)
	}
}
