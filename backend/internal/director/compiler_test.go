package director

import (
	"math"
	"strings"
	"testing"
)

func TestCompileGroundsAndSeparatesOverlappingCast(t *testing.T) {
	spec := DefaultStageSpec("巷口对峙")
	spec.Cast = []CastMember{
		{ID: "a1", Name: "林默", Position: Vec3{0, 1.5, 0}, Facing: "a2", Pose: "fight_guard"},
		{ID: "a2", Name: "陈影", Position: Vec3{0.1, -0.4, 0.1}, Facing: "a1", Pose: "argue"},
	}

	compiled := Compile(spec, "shot-1")
	if len(compiled.Cast) != 2 {
		t.Fatalf("cast len = %d", len(compiled.Cast))
	}
	for _, actor := range compiled.Cast {
		if actor.Position[1] != 0 {
			t.Fatalf("actor %s not grounded: y=%v", actor.ID, actor.Position[1])
		}
	}
	dist := math.Hypot(
		compiled.Cast[1].Position[0]-compiled.Cast[0].Position[0],
		compiled.Cast[1].Position[2]-compiled.Cast[0].Position[2],
	)
	if dist < MinActorSeparation {
		t.Fatalf("cast still overlapping: dist=%.3f < %.3f", dist, MinActorSeparation)
	}
	if len(compiled.Adjustments) == 0 {
		t.Fatalf("expected overlap adjustment record")
	}
}

func TestCompileOverShoulderAndOrbit180(t *testing.T) {
	spec := DefaultStageSpec("咖啡馆对话")
	spec.Cast = []CastMember{
		{ID: "a1", Name: "女主", ColorTag: "red", BodyPreset: "standard_female", Position: Vec3{0, 0, -0.8}, Facing: "a2", Pose: "talk"},
		{ID: "a2", Name: "男主", ColorTag: "blue", BodyPreset: "standard_male", Position: Vec3{0, 0, 0.8}, Facing: "a1", Pose: "talk"},
	}
	spec.Shots[0].ShotSize = "medium_close"
	spec.Shots[0].Angle = "over_shoulder"
	spec.Shots[0].SubjectID = "a1"
	spec.Shots[0].OverShoulderActorID = "a2"
	spec.Shots[0].CameraMove = "orbit_180"
	spec.Shots[0].DurationSec = 4.0
	spec.Shots[0].FPS = 24

	compiled := Compile(spec, "shot-1")
	if len(compiled.ActiveShot.Samples) != 96 {
		t.Fatalf("samples = %d, want 96", len(compiled.ActiveShot.Samples))
	}
	// Camera starts near shoulder actor (z > 0.8) looking towards subject (z = -0.8)
	if compiled.ActiveShot.StartCam.Position[2] <= 0.8 {
		t.Fatalf("expected OTS start camera behind shoulder actor, got z=%v", compiled.ActiveShot.StartCam.Position[2])
	}
	// After 180 deg orbit around target, camera ends on opposite Z side
	if compiled.ActiveShot.EndCam.Position[2] >= compiled.ActiveShot.StartCam.Target[2] {
		t.Fatalf("expected orbit_180 to swing to opposite side, endZ=%v targetZ=%v", compiled.ActiveShot.EndCam.Position[2], compiled.ActiveShot.StartCam.Target[2])
	}

	// Focal-adaptive OTS scales distance/lateral offset so hero is not blocked at 50mm/85mm
	spec85 := spec
	spec85.Shots = append([]DirectorShot{}, spec.Shots...)
	spec85.Shots[0].FocalLengthMm = 85
	compiled85 := Compile(spec85, "shot-1")
	if compiled85.ActiveShot.StartCam.Position[2] <= compiled.ActiveShot.StartCam.Position[2] {
		t.Fatalf("expected 85mm OTS standoff further behind shoulder than 50mm")
	}
	for _, w := range compiled.Warnings {
		if w.Code == "foreground_occlusion" {
			t.Fatalf("did not expect well-offset OTS actor to trigger occlusion warning: %+v", w)
		}
	}
}

func TestCompileDetectsForegroundOcclusion(t *testing.T) {
	spec := DefaultStageSpec("遮挡检测")
	spec.Cast = []CastMember{
		{ID: "hero", Name: "主角", Position: Vec3{0, 0, 0}, Facing: "camera", Pose: "stand"},
		{ID: "blocker", Name: "路人", Position: Vec3{0.05, 0, 1.4}, Facing: "camera", Pose: "stand"},
	}
	spec.Shots[0].SubjectID = "hero"
	spec.Shots[0].Angle = "eye_level"
	spec.Shots[0].ShotSize = "medium"

	compiled := Compile(spec, "shot-1")
	found := false
	for _, w := range compiled.Warnings {
		if w.Code == "foreground_occlusion" && w.ActorID == "blocker" {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected foreground_occlusion warning for inline blocker, got %+v", compiled.Warnings)
	}
}

func TestBuildShotPromptsAndInspectSVG(t *testing.T) {
	spec := DefaultStageSpec("天台夜戏")
	spec.Stage.TemplateID = "rooftop_plaza"
	spec.ApplyTemplateProps("rooftop_plaza")
	spec.Cast = []CastMember{
		{ID: "hero", Name: "阿哲", ColorTag: "red", Position: Vec3{-0.5, 0, 0}, Pose: "look_back"},
	}
	spec.Shots[0].ShotSize = "wide"
	spec.Shots[0].CameraMove = "dolly_in"

	prompts := BuildShotPrompts(spec, "shot-1")
	if !strings.Contains(prompts.HeroFramePrompt, "阿哲") || !strings.Contains(prompts.VideoMotionPrompt, "镜头缓缓推近") {
		t.Fatalf("unexpected compiled prompts: %+v", prompts)
	}

	compiled := Compile(spec, "shot-1")
	svg := RenderTopDownInspectSVG(compiled)
	if !strings.HasPrefix(svg, "<svg") || !strings.Contains(svg, "阿哲") || !strings.Contains(svg, "机位") {
		t.Fatalf("invalid inspect svg output")
	}
}

func TestCompileSequenceAndCityCrosswalk(t *testing.T) {
	spec := DefaultStageSpec("都市十字路口追逐")
	spec.ApplyTemplateProps("city_crosswalk")
	if len(spec.Props) < 20 {
		t.Fatalf("expected city_crosswalk template props, got %d", len(spec.Props))
	}
	spec.Cast = []CastMember{
		{
			ID: "suspect", Name: "嫌疑人", ColorTag: "slate", BodyPreset: "slim",
			Position: Vec3{0, 0, 8}, Facing: "away", Pose: "run",
			MoveTo: &CastMove{Position: Vec3{0, 0, -10}, StartSec: 0, EndSec: 8},
		},
	}
	spec.Shots = []DirectorShot{
		{ID: "s1", Name: "背后追", DurationSec: 3, ShotSize: "wide", Angle: "rear_chase", SubjectID: "suspect", CameraMove: "rear_chase", FollowSubject: true},
		{ID: "s2", Name: "顶视俯拍", DurationSec: 2, ShotSize: "wide", Angle: "bird_eye", SubjectID: "suspect", CameraMove: "static"},
		{ID: "s3", Name: "侧面侧跟", DurationSec: 3, ShotSize: "full", Angle: "low_side_track", SubjectID: "suspect", CameraMove: "low_side_track", FollowSubject: true, CameraOverride: &CameraOverride{Position: Vec3{6.5, 0.8, 0}, Target: Vec3{0, 1.0, 0}, FOVDeg: 45}},
	}
	seq := CompileSequence(spec, nil)
	if len(seq.Sequence) != 3 || math.Abs(seq.TotalDurationSec-8.0) > 1e-6 {
		t.Fatalf("unexpected sequence: len=%d dur=%v", len(seq.Sequence), seq.TotalDurationSec)
	}
	if seq.Sequence[1].Compiled.StartCam.Position[1] < 12.0 {
		t.Fatalf("expected bird_eye height >= 12m, got %v", seq.Sequence[1].Compiled.StartCam.Position[1])
	}
	if seq.Sequence[2].Compiled.StartCam.FOVDeg != 45.0 {
		t.Fatalf("expected CameraOverride FOVDeg=45, got %v", seq.Sequence[2].Compiled.StartCam.FOVDeg)
	}

	// Verify default capsule actorStyle & explicit mannequin override preservation
	if spec.Stage.ActorStyle != ActorStyleCapsule {
		t.Fatalf("expected default capsule actorStyle, got %q", spec.Stage.ActorStyle)
	}
	spec.Normalize()
	if spec.Stage.ActorStyle != ActorStyleCapsule {
		t.Fatalf("expected capsule actorStyle preserved, got %q", spec.Stage.ActorStyle)
	}
	mannequinSpec := spec
	mannequinSpec.Stage.ActorStyle = ActorStyleMannequin
	mannequinSpec.Normalize()
	if mannequinSpec.Stage.ActorStyle != ActorStyleMannequin {
		t.Fatalf("expected explicit mannequin actorStyle preserved, got %q", mannequinSpec.Stage.ActorStyle)
	}
	singlePrompt := BuildShotPrompts(spec, "s1")
	if !strings.Contains(singlePrompt.HeroFramePrompt, "灰白色色块胶囊替换为「嫌疑人」") {
		t.Fatalf("expected color-mapped capsule substitution in hero prompt: %s", singlePrompt.HeroFramePrompt)
	}
	if strings.Contains(singlePrompt.VideoMotionPrompt, "顶视俯拍") {
		t.Fatalf("single-shot prompt must not include other shots: %s", singlePrompt.VideoMotionPrompt)
	}
	seqPrompts := BuildSequencePrompts(spec, "s1")
	if !strings.Contains(seqPrompts.VideoMotionPrompt, "0.0s-3.0s 背后追") || !strings.Contains(seqPrompts.VideoMotionPrompt, "3.0s-5.0s 顶视俯拍") {
		t.Fatalf("expected multi-shot beat timestamps in sequence prompt: %s", seqPrompts.VideoMotionPrompt)
	}
}

func TestResolvePlacementSlotsFacingAndImmutability(t *testing.T) {
	cast := []CastMember{{ID: "a1", Name: "主角", Position: Vec3{1, 0, 2}}}
	for _, slot := range []string{"center", "foreground", "left_foreground", "right_background", "background", "over_shoulder_left", "over_shoulder_right", "beside:a1", "behind:a1", "opposite:a1"} {
		if _, ok := ResolvePlacementSlot(slot, cast); !ok {
			t.Fatalf("expected slot %q to resolve", slot)
		}
	}
	if _, ok := ResolvePlacementSlot("nonexistent_slot", cast); ok {
		t.Fatalf("expected unknown slot to return ok=false")
	}

	orig := DefaultStageSpec("不变量测试")
	orig.Cast = []CastMember{
		{ID: "a1", Name: "甲", Position: Vec3{0, 0, 0}, Facing: "left"},
		{ID: "a2", Name: "乙", Position: Vec3{0.05, 0, 0}, Facing: "actor:a1"},
	}
	compiled := Compile(orig, "shot-1")
	if orig.Cast[0].Position[0] != 0 || orig.Cast[1].Position[0] != 0.05 {
		t.Fatalf("Compile mutated caller spec slices: %+v", orig.Cast)
	}
	if compiled.Cast[0].YawDeg != -90 {
		t.Fatalf("expected facing left -> -90, got %v", compiled.Cast[0].YawDeg)
	}
	if compiled.Cast[1].YawDeg != -90 {
		t.Fatalf("expected facing actor:a1 -> -90, got %v", compiled.Cast[1].YawDeg)
	}
}

func TestMultiActorGroupAutoCentering(t *testing.T) {
	spec := DefaultStageSpec("双人对峙居中测试")
	spec.Cast = []CastMember{
		{ID: "ye", Name: "叶听雨", ColorTag: "blue", BodyPreset: "slim", Position: Vec3{-1.4, 0, -1.6}, Facing: "actor:tie", Pose: "fight_guard"},
		{ID: "tie", Name: "铁三", ColorTag: "red", BodyPreset: "broad", Position: Vec3{1.4, 0, -1.6}, Facing: "actor:ye", Pose: "fight_guard"},
	}
	spec.Props = []StageProp{
		{ID: "table_1", Name: "红木方桌", Shape: "box", Position: Vec3{0.2, 0, -1.6}, Scale: Vec3{1.1, 0.8, 1.1}},
	}
	spec.Shots = []DirectorShot{
		{ID: "s-group", Name: "双人对称", DurationSec: 4, ShotSize: "full", Angle: "eye_level", CameraMove: "dolly_in", FocalLengthMm: 35},
		{ID: "s-prop", Name: "以桌为中心", DurationSec: 4, ShotSize: "medium", Angle: "eye_level", SubjectID: "table_1", CameraMove: "static", FocalLengthMm: 35},
		{ID: "s-solo", Name: "单人特写", DurationSec: 4, ShotSize: "close_up", Angle: "eye_level", SubjectID: "ye", CameraMove: "static", FocalLengthMm: 50},
	}

	group := Compile(spec, "s-group")
	if math.Abs(group.ActiveShot.StartCam.Target[0]) > 0.05 {
		t.Fatalf("expected empty subjectId with 2 actors to center target X near 0, got %v", group.ActiveShot.StartCam.Target)
	}
	if group.ActiveShot.StartCam.Position[2] <= -1.6 {
		t.Fatalf("expected group camera placed on +Z front side, got %v", group.ActiveShot.StartCam.Position)
	}

	prop := Compile(spec, "s-prop")
	if math.Abs(prop.ActiveShot.StartCam.Target[0]-0.2) > 0.05 {
		t.Fatalf("expected prop subjectId to center target X near 0.2, got %v", prop.ActiveShot.StartCam.Target)
	}

	solo := Compile(spec, "s-solo")
	if math.Abs(solo.ActiveShot.StartCam.Target[0]-(-1.4)) > 0.05 {
		t.Fatalf("expected explicit actor subjectId to remain centered on actor (-1.4), got %v", solo.ActiveShot.StartCam.Target)
	}

	// Regression: group framing + FollowSubject tracks centroid delta (no teleport by cast[0] initial offset)
	followSpec := spec
	followSpec.Cast = []CastMember{
		{ID: "ye", Name: "叶听雨", Position: Vec3{-2.0, 0, -2.0}, Facing: "actor:tie", MoveTo: &CastMove{Position: Vec3{-1.0, 0, -2.0}, StartSec: 0, EndSec: 4}},
		{ID: "tie", Name: "铁三", Position: Vec3{2.0, 0, -2.0}, Facing: "actor:ye", MoveTo: &CastMove{Position: Vec3{3.0, 0, -2.0}, StartSec: 0, EndSec: 4}},
	}
	followSpec.Shots = []DirectorShot{
		{
			ID:            "s-group-follow",
			Name:          "双人横移跟拍",
			DurationSec:   4,
			ShotSize:      "full",
			Angle:         "eye_level",
			CameraMove:    "static",
			FollowSubject: true,
			FocalLengthMm: 35,
		},
		{
			ID:            "s-chase-empty-subject",
			Name:          "缺省主体追拍不走群组居中",
			DurationSec:   4,
			ShotSize:      "medium",
			Angle:         "eye_level",
			CameraMove:    "rear_chase",
			FocalLengthMm: 35,
		},
		{
			ID:            "s-prop-case-follow",
			Name:          "大小写道具居中且不跟跑",
			DurationSec:   4,
			ShotSize:      "medium",
			Angle:         "eye_level",
			SubjectID:     "TABLE_1",
			CameraMove:    "static",
			FollowSubject: true,
			FocalLengthMm: 35,
		},
	}
	groupFollow := Compile(followSpec, "s-group-follow")
	dx := groupFollow.ActiveShot.EndCam.Target[0] - groupFollow.ActiveShot.StartCam.Target[0]
	if math.Abs(dx-1.0) > 0.05 {
		t.Fatalf("expected group FollowSubject target to shift by centroid delta (+1.0), got dx=%v (start=%v end=%v)", dx, groupFollow.ActiveShot.StartCam.Target, groupFollow.ActiveShot.EndCam.Target)
	}
	chase := Compile(followSpec, "s-chase-empty-subject")
	if chase.ActiveShot.StartCam.Position[0] >= -2.0 {
		t.Fatalf("expected rear_chase with empty subjectId to place camera behind lead actor (-2.0), got pos=%v target=%v", chase.ActiveShot.StartCam.Position, chase.ActiveShot.StartCam.Target)
	}
	propCase := Compile(followSpec, "s-prop-case-follow")
	if math.Abs(propCase.ActiveShot.StartCam.Target[0]-0.2) > 0.05 || math.Abs(propCase.ActiveShot.EndCam.Target[0]-0.2) > 0.05 {
		t.Fatalf("expected case-insensitive prop target to stay locked at 0.2, got start=%v end=%v", propCase.ActiveShot.StartCam.Target, propCase.ActiveShot.EndCam.Target)
	}
}
