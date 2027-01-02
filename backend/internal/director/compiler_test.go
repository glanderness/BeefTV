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

func TestAdvancedCameraMovesKeyframesAndActorArcs(t *testing.T) {
	spec := DefaultStageSpec("高阶运镜与腾空路径测试")
	spec.Cast = []CastMember{
		{
			ID: "a1", Name: "主角", ColorTag: "blue", Position: Vec3{-2, 0, 0}, ElevationM: 0, Pose: "run",
			Waypoints: []CastMove{
				{Position: Vec3{0, 0, 0}, StartSec: 0, EndSec: 2, Style: "linear"},
				{Position: Vec3{2, 0, 0}, StartSec: 2, EndSec: 4, PeakHeightM: 1.5, ElevationM: 0.8},
			},
		},
		{
			ID: "a2", Name: "楼上观察者", ColorTag: "red", Position: Vec3{-2, 0, 0}, ElevationM: 2.5, Pose: "stand",
		},
	}
	spec.Shots = []DirectorShot{
		{ID: "dz", Name: "希区柯克变焦", DurationSec: 4, ShotSize: "medium", Angle: "eye_level", SubjectID: "a1", FocalLengthMm: 35, CameraMove: "dolly_zoom"},
		{ID: "wp", Name: "甩镜", DurationSec: 3, ShotSize: "medium", Angle: "eye_level", SubjectID: "a1", FocalLengthMm: 35, CameraMove: "whip_pan"},
		{ID: "fpv", Name: "俯冲", DurationSec: 4, ShotSize: "medium", Angle: "eye_level", SubjectID: "a1", FocalLengthMm: 24, CameraMove: "fpv_dive"},
		{ID: "o360", Name: "360环绕", DurationSec: 4, ShotSize: "full", Angle: "eye_level", SubjectID: "a1", FocalLengthMm: 35, CameraMove: "orbit_360"},
		{
			ID: "kf", Name: "多段关键帧", DurationSec: 4, ShotSize: "medium", Angle: "eye_level", SubjectID: "a1", FocalLengthMm: 35, CameraMove: "static",
			CameraKeyframes: []CameraKeyframe{
				{TimeSec: 0, Position: Vec3{0, 4, 6}, Target: Vec3{0, 1, 0}, FOVDeg: 60, RollDeg: -10, Easing: "linear"},
				{TimeSec: 2, Position: Vec3{3, 2, 3}, Target: Vec3{0, 1.2, 0}, FOVDeg: 45, RollDeg: 8, Easing: "snap"},
				{TimeSec: 4, Position: Vec3{0, 1.3, 1.5}, Target: Vec3{0, 1.4, 0}, FOVDeg: 32, RollDeg: 0, Easing: "ease_out"},
			},
		},
	}

	compiled := Compile(spec, "dz")
	// Vertically separated actors (y=0 vs y=2.5) must NOT be horizontally pushed apart.
	if math.Abs(compiled.Cast[0].Position[0]-compiled.Cast[1].Position[0]) > 1e-4 {
		t.Fatalf("expected vertically separated actors to skip horizontal separation, got %v vs %v", compiled.Cast[0].Position, compiled.Cast[1].Position)
	}
	if compiled.Cast[1].Position[1] != 2.5 {
		t.Fatalf("expected explicit elevationM=2.5 preserved, got %v", compiled.Cast[1].Position[1])
	}

	// Waypoints + parabolic jump arc peak at t=3s: base Y=0.4 + 4*0.5*0.5*1.5 = 1.9m
	pMid := SampleActorAtTime(compiled.Spec.Cast[0], 3.0)
	if math.Abs(pMid[1]-1.9) > 0.05 {
		t.Fatalf("expected parabolic jump arc y≈1.9 at t=3s, got %v", pMid)
	}
	pEnd := SampleActorAtTime(compiled.Spec.Cast[0], 4.5)
	if math.Abs(pEnd[0]-2.0) > 0.01 || math.Abs(pEnd[1]-0.8) > 0.01 {
		t.Fatalf("expected landing elevation 0.8 at x=2, got %v", pEnd)
	}

	// Dolly Zoom optical invariant: dist * tan(fov/2) constant between start and end while FOV narrows.
	dzStart, dzEnd := compiled.ActiveShot.StartCam, compiled.ActiveShot.EndCam
	if dzEnd.FOVDeg >= dzStart.FOVDeg {
		t.Fatalf("expected dolly_zoom to narrow FOV, start=%v end=%v", dzStart.FOVDeg, dzEnd.FOVDeg)
	}
	d0 := math.Sqrt(math.Pow(dzStart.Position[0]-dzStart.Target[0], 2) + math.Pow(dzStart.Position[1]-dzStart.Target[1], 2) + math.Pow(dzStart.Position[2]-dzStart.Target[2], 2))
	d1 := math.Sqrt(math.Pow(dzEnd.Position[0]-dzEnd.Target[0], 2) + math.Pow(dzEnd.Position[1]-dzEnd.Target[1], 2) + math.Pow(dzEnd.Position[2]-dzEnd.Target[2], 2))
	h0 := d0 * math.Tan(dzStart.FOVDeg*math.Pi/360.0)
	h1 := d1 * math.Tan(dzEnd.FOVDeg*math.Pi/360.0)
	if math.Abs(h0-h1)/h0 > 0.03 {
		t.Fatalf("expected dolly_zoom invariant dist*tan(fov/2) to hold, h0=%.3f h1=%.3f", h0, h1)
	}

	// Whip pan starts off-axis and snaps to target by end.
	wp := Compile(spec, "wp").ActiveShot
	if math.Abs(wp.StartCam.Target[0]-wp.EndCam.Target[0]) < 1.0 {
		t.Fatalf("expected whip_pan start target significantly offset from end target, start=%v end=%v", wp.StartCam.Target, wp.EndCam.Target)
	}

	// FPV dive starts higher and farther than it ends.
	fpv := Compile(spec, "fpv").ActiveShot
	if fpv.StartCam.Position[1] <= fpv.EndCam.Position[1]+2.0 {
		t.Fatalf("expected fpv_dive to drop elevation significantly, startY=%v endY=%v", fpv.StartCam.Position[1], fpv.EndCam.Position[1])
	}

	// Orbit 360 returns to start position after full rotation, passing opposite side at midpoint.
	o360 := Compile(spec, "o360").ActiveShot
	if math.Hypot(o360.EndCam.Position[0]-o360.StartCam.Position[0], o360.EndCam.Position[2]-o360.StartCam.Position[2]) > 0.05 {
		t.Fatalf("expected orbit_360 to return to start XZ, start=%v end=%v", o360.StartCam.Position, o360.EndCam.Position)
	}
	if o360.MidCam.Position[2] >= o360.StartCam.Target[2] {
		t.Fatalf("expected orbit_360 midpoint on opposite Z side, mid=%v target=%v", o360.MidCam.Position, o360.StartCam.Target)
	}

	// Multi-keyframe custom camera path honors keyframe endpoints, FOV, and roll.
	kf := Compile(spec, "kf").ActiveShot
	if kf.StartCam.FOVDeg != 60 || kf.EndCam.FOVDeg != 32 || kf.StartCam.RollDeg != -10 {
		t.Fatalf("unexpected keyframe endpoints: start=%+v end=%+v", kf.StartCam, kf.EndCam)
	}
	kfPrompts := BuildShotPrompts(spec, "kf")
	if !strings.Contains(kfPrompts.VideoMotionPrompt, "自定义多段关键帧复合运镜") {
		t.Fatalf("expected keyframe move description in prompt: %s", kfPrompts.VideoMotionPrompt)
	}

	// Regression: BuildShotPrompts must not mutate caller's unsorted keyframes/waypoints slices, and NaN/Inf must sanitize cleanly.
	unsorted := DefaultStageSpec("不变量与NaN防护")
	unsorted.Shots[0].CameraKeyframes = []CameraKeyframe{
		{TimeSec: 3, Position: Vec3{math.NaN(), math.Inf(1), 2}, Target: Vec3{0, 0, 0}, FOVDeg: math.NaN()},
		{TimeSec: 0, Position: Vec3{0, 0, 3}, Target: Vec3{0, 0, 0}, FOVDeg: 50},
	}
	_ = BuildShotPrompts(unsorted, "shot-1")
	if unsorted.Shots[0].CameraKeyframes[0].TimeSec != 3 {
		t.Fatalf("BuildShotPrompts mutated caller CameraKeyframes order in place")
	}
	sanitized := Compile(unsorted, "shot-1")
	if math.IsNaN(sanitized.ActiveShot.EndCam.Position[0]) || math.IsInf(sanitized.ActiveShot.EndCam.Position[1], 0) || sanitized.ActiveShot.EndCam.FOVDeg < 15 {
		t.Fatalf("NaN/Inf leaked past normalization: %+v", sanitized.ActiveShot.EndCam)
	}
}

func TestContinuityAxisFramingAndDiffusionSafeMoves(t *testing.T) {
	spec := DefaultStageSpec("连贯轴线与防切头回归")
	spec.Cast = []CastMember{
		{
			ID: "hero", Name: "主角", ColorTag: "blue", BodyPreset: "standard_male",
			Position: Vec3{-1.8, 0, 0}, Facing: "actor:rival", Pose: "fight_guard",
			Waypoints: []CastMove{
				{Position: Vec3{-0.7, 0, 0}, StartSec: 0, EndSec: 4},
				{Position: Vec3{0.4, 0, 0}, StartSec: 4, EndSec: 7.5, PeakHeightM: 1.45},
				{Position: Vec3{-0.6, 0, 0}, StartSec: 8, EndSec: 11},
			},
		},
		{
			ID: "rival", Name: "对手", ColorTag: "red", BodyPreset: "broad",
			Position: Vec3{1.8, 0, 0}, Facing: "actor:hero", Pose: "fight_guard",
			Waypoints: []CastMove{
				{Position: Vec3{0.8, 0, 0}, StartSec: 0, EndSec: 4},
				{Position: Vec3{1.0, 0, 0}, StartSec: 4, EndSec: 7.5},
			},
		},
	}
	spec.Shots = []DirectorShot{
		{ID: "s1", Name: "俯冲建立", DurationSec: 4, ShotSize: "wide", Angle: "eye_level", CameraMove: "fpv_dive", FocalLengthMm: 28},
		{ID: "s2", Name: "环绕腾空", DurationSec: 4, ShotSize: "full", Angle: "eye_level", CameraMove: "orbit_360", FocalLengthMm: 35},
		{ID: "s3", Name: "甩镜近战", DurationSec: 3, ShotSize: "medium", Angle: "eye_level", CameraMove: "whip_pan", FocalLengthMm: 45},
		{ID: "s4", Name: "主角变焦", DurationSec: 4, ShotSize: "medium_close", Angle: "eye_level", SubjectID: "hero", CameraMove: "dolly_zoom", FocalLengthMm: 50},
	}

	seq := CompileSequence(spec, nil)
	if len(seq.Sequence) != 4 {
		t.Fatalf("expected 4 sequence segments, got %d", len(seq.Sequence))
	}

	// 1. fpv_dive starts and ends strictly upright (roll == 0) with gentle <= 4 deg mid-arc bank.
	s1 := seq.Sequence[0].Compiled
	if s1.StartCam.RollDeg != 0 || s1.EndCam.RollDeg != 0 {
		t.Fatalf("expected fpv_dive start/end roll == 0 for upright hero frame, got start=%v end=%v", s1.StartCam.RollDeg, s1.EndCam.RollDeg)
	}
	if math.Abs(s1.MidCam.RollDeg) > 4.0 {
		t.Fatalf("expected fpv_dive mid-arc roll <= 4 deg, got %v", s1.MidCam.RollDeg)
	}

	// 2. Cinemachine vertical framing keeps jumping hero's head strictly inside frustum at jump peak.
	s2 := seq.Sequence[1].Compiled
	jumpPos := SampleActorAtTime(seq.Spec.Cast[0], 5.75)
	headTop := Vec3{jumpPos[0], jumpPos[1] + ActorHeightForPreset("standard_male"), jumpPos[2]}
	if ndcY := headTopNdcY(s2.MidCam, headTop); ndcY > 0.95 {
		t.Fatalf("expected jumping actor head strictly inside top frame (ndcY <= 0.95), got %.3f", ndcY)
	}

	// 3. whip_pan begins sweeping immediately (no empty static dead-hold at t=0.1) and settles by mid-shot.
	s3 := seq.Sequence[2].Compiled
	if len(s3.Samples) > 4 && s3.Samples[0].Target == s3.Samples[3].Target {
		t.Fatalf("expected whip_pan to move immediately without static empty-wall dead hold")
	}
	if math.Abs(s3.MidCam.Target[0]-s3.EndCam.Target[0]) > 0.05 {
		t.Fatalf("expected whip_pan settled on target by midpoint, mid=%v end=%v", s3.MidCam.Target, s3.EndCam.Target)
	}

	// 4. 180-degree Line-of-Action half-plane continuity: s4 (explicit single subject) stays on +Z side like s3.
	s4 := seq.Sequence[3].Compiled
	if s4.StartCam.Position[2] <= 0.4 {
		t.Fatalf("expected s4 single-subject cut to preserve +Z 180-degree half-plane, got camPos=%v", s4.StartCam.Position)
	}
	for _, w := range seq.Warnings {
		if w.Code == "axis_180_crossed" {
			t.Fatalf("unexpected axis_180_crossed warning on properly preserved sequence: %+v", w)
		}
	}

	// 5. Explicit opposite-side override triggers deterministic axis_180_crossed warning.
	crossedSpec := cloneSpecSlices(spec)
	crossedSpec.Shots[3].CameraOverride = &CameraOverride{Position: Vec3{-0.6, 1.4, -3.5}, Target: Vec3{-0.6, 1.3, 0}, FOVDeg: 40}
	crossedSeq := CompileSequence(crossedSpec, nil)
	foundAxisWarn := false
	for _, w := range crossedSeq.Warnings {
		if w.Code == "axis_180_crossed" {
			foundAxisWarn = true
			break
		}
	}
	if !foundAxisWarn {
		t.Fatalf("expected axis_180_crossed warning for explicit opposite-side override, got %+v", crossedSeq.Warnings)
	}
}

func TestHeadCropScopingAndSequenceSegments(t *testing.T) {
	// 1. Over-the-shoulder foreground actor must NOT trigger false-positive subject_head_cropped.
	otsSpec := DefaultStageSpec("过肩不误报")
	otsSpec.Cast = []CastMember{
		{ID: "a1", Name: "主讲", ColorTag: "blue", BodyPreset: "standard_male", Position: Vec3{0, 0, -2}, Facing: "actor:a2"},
		{ID: "a2", Name: "前景肩", ColorTag: "red", BodyPreset: "standard_male", Position: Vec3{0, 0, 0}, Facing: "actor:a1"},
	}
	otsSpec.Shots = []DirectorShot{
		{ID: "s1", Name: "过肩", DurationSec: 4, ShotSize: "medium", Angle: "over_shoulder", SubjectID: "a1", OverShoulderActorID: "a2", FocalLengthMm: 50},
	}
	otsCompiled := Compile(otsSpec, "s1")
	for _, w := range otsCompiled.Warnings {
		if w.Code == "subject_head_cropped" {
			t.Fatalf("unexpected subject_head_cropped on OTS foreground actor: %+v", w)
		}
	}

	// 2. Off-screen bystander outside horizontal frustum must NOT trigger subject_head_cropped.
	offSpec := DefaultStageSpec("画外路人不误报")
	offSpec.Cast = []CastMember{
		{ID: "hero", Name: "主角", ColorTag: "blue", BodyPreset: "standard_male", Position: Vec3{-1.5, 0, 0}, Facing: "camera"},
		{ID: "bystander", Name: "画外路人", ColorTag: "slate", BodyPreset: "standard_male", Position: Vec3{1.5, 0, 1.5}, Facing: "camera"},
	}
	offSpec.Shots = []DirectorShot{
		{ID: "s1", Name: "单人中近", DurationSec: 4, ShotSize: "medium_close", Angle: "eye_level", SubjectID: "hero", FocalLengthMm: 50},
	}
	offCompiled := Compile(offSpec, "s1")
	for _, w := range offCompiled.Warnings {
		if w.Code == "subject_head_cropped" {
			t.Fatalf("unexpected subject_head_cropped for off-screen bystander: %+v", w)
		}
	}

	// 3. Segment 2 explicit tight override cropping a jumping actor MUST emit subject_head_cropped in CompileSequence.
	seqSpec := DefaultStageSpec("二镜切头检出")
	seqSpec.Cast = []CastMember{
		{
			ID: "hero", Name: "武者", ColorTag: "blue", BodyPreset: "standard_male", Position: Vec3{0, 0, 0}, Facing: "camera",
			Waypoints: []CastMove{
				{Position: Vec3{0, 0, 0}, StartSec: 3.0, EndSec: 5.0, PeakHeightM: 2.0},
			},
		},
	}
	seqSpec.Shots = []DirectorShot{
		{ID: "s1", Name: "起势", DurationSec: 3, ShotSize: "wide", Angle: "eye_level", SubjectID: "hero", FocalLengthMm: 35},
		{ID: "s2", Name: "紧框跳跃", DurationSec: 3, ShotSize: "medium", Angle: "eye_level", SubjectID: "hero", CameraOverride: &CameraOverride{Position: Vec3{0, 1.2, 2.2}, Target: Vec3{0, 1.1, 0}, FOVDeg: 35}},
	}
	seqOut := CompileSequence(seqSpec, nil)
	foundCrop := false
	for _, w := range seqOut.Warnings {
		if w.Code == "subject_head_cropped" && w.ActorID == "hero" {
			foundCrop = true
			break
		}
	}
	if !foundCrop {
		t.Fatalf("expected subject_head_cropped on segment 2 jump, got %+v", seqOut.Warnings)
	}
}
