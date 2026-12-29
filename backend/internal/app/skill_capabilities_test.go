package app

import (
	"encoding/json"
	"errors"
	"testing"

	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/skillhub"
	"infinite-canvas/backend/internal/skills"
)

func TestSkillRequirementsRejectUnconfiguredMediaBeforeExecution(t *testing.T) {
	s, _, _ := newAssistantTurnService(t)
	item, err := s.SkillsDomain().CreateSkill("local", SkillMutationRequest{SkillName: "文字技能", Description: "按输入组织结果", Instruction: "列出三点。", Tag: "others", IsPrivate: true})
	if err != nil {
		t.Fatal(err)
	}
	pin := skills.Pin{SkillID: item.SkillID, VersionID: item.VersionID, ContentHash: item.ContentHash}
	if _, err := s.ValidateAgentSkills("local", []skills.Pin{pin}); err != nil {
		t.Fatal("text skill required media configuration", err)
	}
	for _, requirement := range []string{"model.video", "model.audio", "model.image", "unknown.capability"} {
		raw, _ := json.Marshal(skillhub.Release{Metadata: skillhub.Metadata{SkillID: "reviewed", Requirements: []string{requirement}}, ReleaseID: "r_1"})
		if err := s.Database().Model(&model.SkillVersion{}).Where("id = ?", pin.VersionID).Update("market_release_json", string(raw)).Error; err != nil {
			t.Fatal(err)
		}
		_, err := s.ValidateAgentSkills("local", []skills.Pin{pin})
		var unavailable *kernel.AppError
		if !errors.As(err, &unavailable) || unavailable.Reason != "skill_capability_unavailable" {
			t.Fatalf("%s executed without known capability: %v", requirement, err)
		}
	}
}

func TestSkillRequirementsGuardReadAndFileEntrypoints(t *testing.T) {
	s, _, _ := newAssistantTurnService(t)
	if err := database.ConfigurePool(s.Database()); err != nil {
		t.Fatal(err)
	}
	item, err := s.SkillsDomain().CreateSkill("local", SkillMutationRequest{SkillName: "条件技能", Description: "保留输入", Instruction: "列出三点。", Tag: "others", IsPrivate: true})
	if err != nil {
		t.Fatal(err)
	}
	pin := skills.Pin{SkillID: item.SkillID, VersionID: item.VersionID, ContentHash: item.ContentHash}
	session := s.BindDomain(nil).(*operationSession)
	if _, err := session.AgentSkillFile("local", pin, "SKILL.md"); err != nil {
		t.Fatal("text file required media configuration", err)
	}
	for _, requirement := range []string{"model.video", "model.audio", "model.image", "unknown.capability"} {
		raw, _ := json.Marshal(skillhub.Release{Metadata: skillhub.Metadata{SkillID: "reviewed", Requirements: []string{requirement}}, ReleaseID: "r_1"})
		if err := s.Database().Model(&model.SkillVersion{}).Where("id = ?", pin.VersionID).Update("market_release_json", string(raw)).Error; err != nil {
			t.Fatal(err)
		}
		checks := map[string]func() error{
			"validate":    func() error { _, e := s.ValidateAgentSkills("local", []skills.Pin{pin}); return e },
			"instruction": func() error { _, e := session.AgentSkillVersion("local", pin); return e },
			"file":        func() error { _, e := session.AgentSkillFile("local", pin, "SKILL.md"); return e },
		}
		for name, check := range checks {
			e := check()
			var unavailable *kernel.AppError
			if !errors.As(e, &unavailable) || unavailable.Reason != "skill_capability_unavailable" {
				t.Fatalf("%s bypassed %s: %v", name, requirement, e)
			}
		}
	}
	if err := s.Database().Model(&model.SkillVersion{}).Where("id = ?", pin.VersionID).Update("market_release_json", "").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.ValidateAgentSkills("local", []skills.Pin{pin}); err != nil {
		t.Fatalf("validation could not resume after recovery: %v", err)
	}
}
