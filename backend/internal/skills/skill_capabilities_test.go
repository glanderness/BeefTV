package skills

import (
	"slices"
	"strings"
	"testing"
)

func TestParseAndUpsertSkillFrontmatterCapabilities(t *testing.T) {
	md := "---\nname: demo\ndescription: demo desc\nmetadata:\n  author: beeftv\n  requirements: [desktop.byok, desktop.mcp]\n  locales: [zh-CN]\n---\n\n# Body\nKeep this."
	reqs, locales := ParseSkillFrontmatterCapabilities(md)
	if !slices.Equal(reqs, []string{"desktop.byok", "desktop.mcp"}) {
		t.Fatalf("reqs = %v", reqs)
	}
	if !slices.Equal(locales, []string{"zh-CN"}) {
		t.Fatalf("locales = %v", locales)
	}

	topLevel := "---\nname: top\nrequirements: [desktop.local_control]\nlocales: [en, zh-CN]\n---\nBody"
	reqs, locales = ParseSkillFrontmatterCapabilities(topLevel)
	if !slices.Equal(reqs, []string{"desktop.local_control"}) || !slices.Equal(locales, []string{"en", "zh-CN"}) {
		t.Fatalf("topLevel parse got reqs=%v locales=%v", reqs, locales)
	}

	// Update existing metadata.requirements while preserving author, locales, and body
	updated := UpsertSkillFrontmatterRequirements(md, []string{"beeftv.canvas", "desktop.byok"})
	if !strings.Contains(updated, "author: beeftv") || !strings.Contains(updated, "locales: [zh-CN]") || !strings.Contains(updated, "# Body\nKeep this.") {
		t.Fatalf("upsert lost sibling fields/body:\n%s", updated)
	}
	gotReqs, gotLocales := ParseSkillFrontmatterCapabilities(updated)
	if !slices.Equal(gotReqs, []string{"beeftv.canvas", "desktop.byok"}) || !slices.Equal(gotLocales, []string{"zh-CN"}) {
		t.Fatalf("after upsert reqs=%v locales=%v", gotReqs, gotLocales)
	}

	// Clear requirements removes requirements line while keeping other metadata
	cleared := UpsertSkillFrontmatterRequirements(updated, nil)
	gotReqs, gotLocales = ParseSkillFrontmatterCapabilities(cleared)
	if len(gotReqs) != 0 || !slices.Equal(gotLocales, []string{"zh-CN"}) {
		t.Fatalf("after clear reqs=%v locales=%v", gotReqs, gotLocales)
	}

	// No existing frontmatter: adding requirements creates one; clearing is a no-op
	plain := "# Plain skill\nInstructions"
	if UpsertSkillFrontmatterRequirements(plain, nil) != plain {
		t.Fatal("clearing frontmatterless skill should be a no-op")
	}
	added := UpsertSkillFrontmatterRequirements(plain, []string{"desktop.mcp"})
	gotReqs, _ = ParseSkillFrontmatterCapabilities(added)
	if !slices.Equal(gotReqs, []string{"desktop.mcp"}) || !strings.Contains(added, "# Plain skill") {
		t.Fatalf("add frontmatter failed:\n%s", added)
	}

	// Block-sequence YAML list: parse, replace, and clear without leaving orphaned items
	block := "---\nname: blk\nmetadata:\n  author: beeftv\n  requirements:\n    - desktop.byok\n    - desktop.mcp\n  locales:\n    - zh-CN\n---\n\nBody text\n---\nMore text"
	bReqs, bLocales := ParseSkillFrontmatterCapabilities(block)
	if !slices.Equal(bReqs, []string{"desktop.byok", "desktop.mcp"}) || !slices.Equal(bLocales, []string{"zh-CN"}) {
		t.Fatalf("block parse failed: reqs=%v locales=%v", bReqs, bLocales)
	}
	bUpdated := UpsertSkillFrontmatterRequirements(block, []string{"beeftv.canvas"})
	if strings.Contains(bUpdated, "- desktop.byok") || strings.Contains(bUpdated, "- desktop.mcp") || !strings.Contains(bUpdated, "author: beeftv") || !strings.Contains(bUpdated, "More text") {
		t.Fatalf("block upsert corrupted frontmatter:\n%s", bUpdated)
	}
	bGotReqs, bGotLocales := ParseSkillFrontmatterCapabilities(bUpdated)
	if !slices.Equal(bGotReqs, []string{"beeftv.canvas"}) || !slices.Equal(bGotLocales, []string{"zh-CN"}) {
		t.Fatalf("block after upsert got reqs=%v locales=%v", bGotReqs, bGotLocales)
	}
}

func TestSkillRequiresDesktopAndMatchesLocale(t *testing.T) {
	if SkillRequiresDesktop(nil) || SkillRequiresDesktop([]string{"beeftv.canvas", "model.video"}) {
		t.Fatal("unexpected desktop requirement")
	}
	if !SkillRequiresDesktop([]string{"beeftv.canvas", "Desktop.BYOK"}) {
		t.Fatal("expected desktop requirement match")
	}
	if !SkillMatchesLocale(nil, "en") || !SkillMatchesLocale([]string{"zh-CN"}, "") {
		t.Fatal("empty locales/locale should match")
	}
	if !SkillMatchesLocale([]string{"zh-CN"}, "zh") || !SkillMatchesLocale([]string{"zh-CN"}, "zh-Hans") {
		t.Fatal("expected zh language match")
	}
	if SkillMatchesLocale([]string{"zh-CN"}, "en") {
		t.Fatal("expected en not to match zh-CN")
	}
}

func TestBuiltinSkillCapabilitiesFilteringAndPagination(t *testing.T) {
	s, _ := agentSkillFixture(t)
	if err := s.EnsureBuiltinSkills(); err != nil {
		t.Fatalf("EnsureBuiltinSkills: %v", err)
	}

	hiddenInWebEN := map[string]bool{
		"beeftv-ecosystem":     true,
		"beeftv-kling3-prompt": true,
		"beeftv-feishu-review": true,
		"beeftv-dcc-handoff":   true,
		"beeftv-computer-use":  true,
		"beeftv-drama-precheck": true,
	}

	desktopAll, err := s.Skills("u1", SkillListRequest{Scope: "public", Page: 1, PageSize: 100, WebMode: false, Locale: "zh-CN"})
	if err != nil {
		t.Fatalf("desktop list: %v", err)
	}
	for id := range hiddenInWebEN {
		found := false
		for _, item := range desktopAll.Skills {
			if item.SkillID == id {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("expected %s visible on desktop zh-CN", id)
		}
	}

	webEN, err := s.Skills("u1", SkillListRequest{Scope: "public", Page: 1, PageSize: 100, WebMode: true, Locale: "en"})
	if err != nil {
		t.Fatalf("web en list: %v", err)
	}
	for _, item := range webEN.Skills {
		if hiddenInWebEN[item.SkillID] {
			t.Fatalf("skill %s should be hidden on Web EN (reqs=%v locales=%v)", item.SkillID, item.Requirements, item.Locales)
		}
	}
	if webEN.TotalCount != int64(len(webEN.Skills)) {
		t.Fatalf("expected filtered total=%d, got %d", len(webEN.Skills), webEN.TotalCount)
	}

	// zh-CN Web mode should keep beeftv-drama-precheck while still hiding desktop.* skills
	webZH, err := s.Skills("u1", SkillListRequest{Scope: "public", Page: 1, PageSize: 100, WebMode: true, Locale: "zh-CN"})
	if err != nil {
		t.Fatalf("web zh list: %v", err)
	}
	foundPrecheck := false
	for _, item := range webZH.Skills {
		if item.SkillID == "beeftv-drama-precheck" {
			foundPrecheck = true
		}
		if SkillRequiresDesktop(item.Requirements) {
			t.Fatalf("desktop-only skill %s leaked in web zh-CN", item.SkillID)
		}
	}
	if !foundPrecheck {
		t.Fatal("expected beeftv-drama-precheck visible in web zh-CN")
	}

	// Pagination accuracy on filtered Web EN list
	page1, err := s.Skills("u1", SkillListRequest{Scope: "public", Page: 1, PageSize: 5, WebMode: true, Locale: "en"})
	if err != nil || len(page1.Skills) != 5 || page1.TotalCount != webEN.TotalCount || page1.NextOffset != 5 {
		t.Fatalf("page1 mismatch: len=%d total=%d next=%d err=%v", len(page1.Skills), page1.TotalCount, page1.NextOffset, err)
	}
	page2, err := s.Skills("u1", SkillListRequest{Scope: "public", Page: 2, PageSize: 5, WebMode: true, Locale: "en"})
	if err != nil || len(page2.Skills) != 5 || page2.Skills[0].SkillID == page1.Skills[0].SkillID {
		t.Fatalf("page2 mismatch: len=%d err=%v", len(page2.Skills), err)
	}

	// AddedSkillsForEnv filters desktop/locale-restricted added skills on Web
	for _, id := range []string{"beeftv-ecosystem", "beeftv-drama-precheck", "beeftv-h3-prompt"} {
		if _, err := s.SetSkillAdded("u1", id, true); err != nil {
			t.Fatalf("SetSkillAdded(%s): %v", id, err)
		}
	}
	addedDesktop, err := s.AddedSkillsForEnv("u1", false, "zh-CN")
	if err != nil {
		t.Fatalf("addedDesktop: %v", err)
	}
	if len(addedDesktop) < 3 {
		t.Fatalf("expected all 3 added builtin skills on desktop, got %d", len(addedDesktop))
	}
	addedWebEN, err := s.AddedSkillsForEnv("u1", true, "en")
	if err != nil {
		t.Fatalf("addedWebEN: %v", err)
	}
	foundH3 := false
	for _, item := range addedWebEN {
		if item.SkillID == "beeftv-h3-prompt" {
			foundH3 = true
		}
		if hiddenInWebEN[item.SkillID] {
			t.Fatalf("added skill %s leaked on Web EN", item.SkillID)
		}
	}
	if !foundH3 {
		t.Fatal("expected beeftv-h3-prompt in added skills on Web EN")
	}
	addedWebZH, err := s.AddedSkillsForEnv("u1", true, "zh-CN")
	if err != nil {
		t.Fatalf("addedWebZH: %v", err)
	}
	foundPrecheckAdded := false
	for _, item := range addedWebZH {
		if item.SkillID == "beeftv-drama-precheck" {
			foundPrecheckAdded = true
		}
		if SkillRequiresDesktop(item.Requirements) {
			t.Fatalf("desktop-only added skill %s leaked on Web ZH", item.SkillID)
		}
	}
	if !foundPrecheckAdded {
		t.Fatal("expected beeftv-drama-precheck in added skills on Web ZH")
	}

	// Empty instruction with requirements must be rejected (no frontmatter injection bypass)
	reqs := []string{"desktop.byok"}
	if _, err := s.CreateSkill("u1", SkillMutationRequest{
		SkillName:    "EmptyBody",
		Description:  "Should fail",
		Instruction:  "   ",
		Tag:          "tools",
		Requirements: &reqs,
	}); err == nil {
		t.Fatal("expected CreateSkill with empty instruction and non-empty requirements to fail")
	}
}

func TestDesktopCapabilitiesAcceptedInCatalog(t *testing.T) {
	for _, capName := range []string{"beeftv.canvas", "model.image", "model.video", "model.audio", "desktop.byok", "desktop.mcp", "desktop.local_control"} {
		if err := checkMarketRequirements([]string{capName}); err != nil {
			t.Fatalf("expected capability %s to pass checkMarketRequirements: %v", capName, err)
		}
	}
	if err := checkMarketRequirements([]string{"unknown.cap"}); err == nil {
		t.Fatal("expected unknown.cap to be rejected")
	}
	if msg := UnsupportedCapabilityMessage("desktop.byok", false); msg != "" {
		t.Fatalf("expected desktop.byok allowed on Desktop, got %q", msg)
	}
	if msg := UnsupportedCapabilityMessage("desktop.byok", true); msg == "" {
		t.Fatal("expected desktop.byok rejected on Web")
	}
	if msg := UnsupportedCapabilityMessage("unknown.cap", false); msg == "" {
		t.Fatal("expected unknown.cap rejected on Desktop")
	}
}
