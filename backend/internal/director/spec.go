package director

import (
	"fmt"
	"math"
	"strings"
)

const (
	SpecVersion = 2

	StageKindTemplate  = "template"
	StageKindMetric3D  = "metric_3d"
	StageKindDepthMesh = "depth_mesh"

	ReconstructCloud = "cloud"
	ReconstructLocal = "local"

	ActorStyleMannequin = "mannequin"
	ActorStyleCapsule   = "capsule"

	DepthEncodingDA3Metric16 = "da3_metric_rgba16_v1"
	DepthEncodingGray8       = "relative_gray8_v1"

	DefaultFPS         = 24
	DefaultDurationSec = 5.0
	MaxShotDurationSec = 45.0
	DefaultFocalMM     = 35.0
	DefaultFOVDeg      = 55.0
	DefaultMinDepthM   = 0.2
	DefaultMaxDepthM   = 80.0
	DefaultActorHeight = 1.72
	MinActorSeparation = 0.65
)

var ValidTemplateIDs = []string{
	"empty_studio",
	"living_room",
	"street_alley",
	"city_crosswalk",
	"cafe_interior",
	"corridor",
	"rooftop_plaza",
}

var ValidActorStyles = []string{ActorStyleMannequin, ActorStyleCapsule}

var ValidColorTags = []string{"red", "blue", "amber", "emerald", "violet", "slate"}

var ValidBodyPresets = []string{"standard_male", "standard_female", "athletic", "slim", "teen", "child", "broad"}

var ValidPoses = []string{
	"stand", "walk", "run", "sit", "squat", "kneel", "lean", "look_back",
	"talk", "argue", "reach", "hold_cup", "phone", "arms_crossed", "hands_hips",
	"bow", "wave", "fight_guard", "punch", "kick", "push", "collapse",
}

var ValidShotSizes = []string{
	"extreme_wide", "wide", "full", "medium", "medium_close", "close_up", "extreme_close_up",
}

var ValidCameraAngles = []string{
	"eye_level", "low_angle", "high_angle", "over_shoulder", "dutch", "bird_eye", "rear_chase", "low_side_track",
}

var ValidCameraMoves = []string{
	"static", "dolly_in", "dolly_out", "truck_left", "truck_right",
	"orbit_left", "orbit_right", "orbit_180", "orbit_360",
	"crane_up", "crane_down", "handheld", "push_to_closeup",
	"rear_chase", "low_side_track",
	"dolly_zoom", "whip_pan", "fpv_dive",
}

var ValidKeyframeEasings = []string{"linear", "ease_in_out", "ease_in", "ease_out", "snap"}

var ValidPropPresets = []string{
	"table", "chair", "sofa", "doorframe", "pillar", "car", "crate", "counter", "bed", "wall",
	"road", "crosswalk", "building", "tree", "streetlight", "custom_glb",
}

var ValidPropShapes = []string{"box", "cylinder", "sphere", "cone", "plane"}

type Vec3 [3]float64

type DirectorStageSpec struct {
	Version      int            `json:"version"`
	Title        string         `json:"title"`
	AspectRatio  string         `json:"aspectRatio,omitempty"`
	ActiveShotID string         `json:"activeShotId,omitempty"`
	Stage        StageConfig    `json:"stage"`
	Cast         []CastMember   `json:"cast"`
	Props        []StageProp    `json:"props"`
	Shots        []DirectorShot `json:"shots"`
}

type StageConfig struct {
	Kind               string  `json:"kind"`
	TemplateID         string  `json:"templateId,omitempty"`
	ReconstructionMode string  `json:"reconstructionMode,omitempty"`
	ActorStyle         string  `json:"actorStyle,omitempty"`
	SourceImageNodeID  string  `json:"sourceImageNodeId,omitempty"`
	SourceImageTitle   string  `json:"sourceImageTitle,omitempty"`
	DepthMapResourceID string  `json:"depthMapResourceId,omitempty"`
	DepthMapStorageKey string  `json:"depthMapStorageKey,omitempty"`
	DepthEncoding      string  `json:"depthEncoding,omitempty"`
	MinDepthM          float64 `json:"minDepthM,omitempty"`
	MaxDepthM          float64 `json:"maxDepthM,omitempty"`
	FOVDeg             float64 `json:"fovDeg,omitempty"`
	LightingMood       string  `json:"lightingMood,omitempty"`
	StageScale         float64 `json:"stageScale,omitempty"`
}

type CastMove struct {
	Position    Vec3    `json:"position"`
	StartSec    float64 `json:"startSec"`
	EndSec      float64 `json:"endSec"`
	Style       string  `json:"style,omitempty"`
	PeakHeightM float64 `json:"peakHeightM,omitempty"`
	ElevationM  float64 `json:"elevationM,omitempty"`
}

type CastMember struct {
	ID              string     `json:"id"`
	Name            string     `json:"name"`
	CharacterNodeID string     `json:"characterNodeId,omitempty"`
	ColorTag        string     `json:"colorTag"`
	BodyPreset      string     `json:"bodyPreset,omitempty"`
	Position        Vec3       `json:"position"`
	ElevationM      float64    `json:"elevationM,omitempty"`
	Facing          string     `json:"facing,omitempty"`
	Pose            string     `json:"pose,omitempty"`
	MoveTo          *CastMove  `json:"moveTo,omitempty"`
	Waypoints       []CastMove `json:"waypoints,omitempty"`
}

type StageProp struct {
	ID            string  `json:"id"`
	Name          string  `json:"name"`
	Preset        string  `json:"preset"`
	Shape         string  `json:"shape,omitempty"`
	Color         string  `json:"color,omitempty"`
	Opacity       float64 `json:"opacity,omitempty"`
	Position      Vec3    `json:"position"`
	RotationY     float64 `json:"rotationY,omitempty"`
	Scale         Vec3    `json:"scale,omitempty"`
	GLBResourceID string  `json:"glbResourceId,omitempty"`
}

type CameraOverride struct {
	Position Vec3    `json:"position"`
	Target   Vec3    `json:"target"`
	FOVDeg   float64 `json:"fovDeg,omitempty"`
}

type CameraKeyframe struct {
	TimeSec  float64 `json:"timeSec"`
	Position Vec3    `json:"position"`
	Target   Vec3    `json:"target"`
	FOVDeg   float64 `json:"fovDeg,omitempty"`
	RollDeg  float64 `json:"rollDeg,omitempty"`
	Easing   string  `json:"easing,omitempty"`
}

type ShotExportRefs struct {
	FirstFrameNodeID string `json:"firstFrameNodeId,omitempty"`
	EndFrameNodeID   string `json:"endFrameNodeId,omitempty"`
	ClayVideoNodeID  string `json:"clayVideoNodeId,omitempty"`
	HeroFrameNodeID  string `json:"heroFrameNodeId,omitempty"`
	FinalVideoNodeID string `json:"finalVideoNodeId,omitempty"`
	UpdatedAt        string `json:"updatedAt,omitempty"`
}

type DirectorShot struct {
	ID                  string          `json:"id"`
	Name                string          `json:"name"`
	DurationSec         float64         `json:"durationSec"`
	FPS                 int             `json:"fps,omitempty"`
	ShotSize            string          `json:"shotSize"`
	Angle               string          `json:"angle"`
	SubjectID           string          `json:"subjectId,omitempty"`
	OverShoulderActorID string          `json:"overShoulderActorId,omitempty"`
	FocalLengthMm       float64         `json:"focalLengthMm,omitempty"`
	CameraMove          string           `json:"cameraMove"`
	FollowSubject       bool             `json:"followSubject,omitempty"`
	CameraOverride      *CameraOverride  `json:"cameraOverride,omitempty"`
	CameraKeyframes     []CameraKeyframe `json:"cameraKeyframes,omitempty"`
	Notes               string           `json:"notes,omitempty"`
	Exported            *ShotExportRefs `json:"exported,omitempty"`
}

func DefaultStageSpec(title string) DirectorStageSpec {
	t := strings.TrimSpace(title)
	if t == "" {
		t = "3D 导演片场"
	}
	spec := DirectorStageSpec{
		Version:      SpecVersion,
		Title:        t,
		AspectRatio:  "16:9",
		ActiveShotID: "shot-1",
		Stage: StageConfig{
			Kind:               StageKindTemplate,
			TemplateID:         "empty_studio",
			ReconstructionMode: ReconstructCloud,
			ActorStyle:         ActorStyleCapsule,
			LightingMood:       "cinematic_neutral",
			StageScale:         1.0,
		},
		Cast:  []CastMember{},
		Props: []StageProp{},
		Shots: []DirectorShot{{
			ID:            "shot-1",
			Name:          "镜 1",
			DurationSec:   DefaultDurationSec,
			FPS:           DefaultFPS,
			ShotSize:      "medium",
			Angle:         "eye_level",
			FocalLengthMm: DefaultFocalMM,
			CameraMove:    "static",
		}},
	}
	spec.ApplyTemplateProps("empty_studio")
	return spec
}

// ApplyTemplateProps seeds lightweight geometric blocking props for a template when props are empty.
func (s *DirectorStageSpec) ApplyTemplateProps(templateID string) {
	if s == nil {
		return
	}
	id := normalizeEnum(templateID, ValidTemplateIDs, "empty_studio")
	s.Stage.TemplateID = id
	if len(s.Props) > 0 {
		return
	}
	switch id {
	case "living_room":
		s.Props = []StageProp{
			{ID: "prop-sofa", Name: "主沙发", Preset: "sofa", Position: Vec3{0, 0, -1.6}, Scale: Vec3{2.2, 0.85, 0.9}},
			{ID: "prop-table", Name: "茶几", Preset: "table", Position: Vec3{0, 0, -0.35}, Scale: Vec3{1.2, 0.45, 0.65}},
			{ID: "prop-wall", Name: "后墙", Preset: "wall", Position: Vec3{0, 0, -3.2}, Scale: Vec3{7.0, 3.0, 0.2}},
		}
	case "street_alley":
		s.Props = []StageProp{
			{ID: "prop-wall-l", Name: "左侧街墙", Preset: "wall", Position: Vec3{-2.8, 0, 0}, RotationY: 90, Scale: Vec3{10, 4.2, 0.4}},
			{ID: "prop-wall-r", Name: "右侧街墙", Preset: "wall", Position: Vec3{2.8, 0, 0}, RotationY: 90, Scale: Vec3{10, 4.2, 0.4}},
			{ID: "prop-crate", Name: "街角箱体", Preset: "crate", Position: Vec3{-1.9, 0, -1.5}, Scale: Vec3{0.9, 0.9, 0.9}},
		}
	case "cafe_interior":
		s.Props = []StageProp{
			{ID: "prop-table", Name: "靠窗圆桌", Preset: "table", Position: Vec3{0, 0, 0}, Scale: Vec3{0.9, 0.72, 0.9}},
			{ID: "prop-chair-l", Name: "左椅", Preset: "chair", Position: Vec3{-0.95, 0, 0}, RotationY: 90, Scale: Vec3{0.52, 0.45, 0.52}},
			{ID: "prop-chair-r", Name: "右椅", Preset: "chair", Position: Vec3{0.95, 0, 0}, RotationY: -90, Scale: Vec3{0.52, 0.45, 0.52}},
			{ID: "prop-counter", Name: "吧台", Preset: "counter", Position: Vec3{0, 0, -2.8}, Scale: Vec3{3.6, 1.05, 0.8}},
		}
	case "corridor":
		s.Props = []StageProp{
			{ID: "prop-wall-l", Name: "左墙", Preset: "wall", Position: Vec3{-1.5, 0, 0}, RotationY: 90, Scale: Vec3{12, 3.2, 0.25}},
			{ID: "prop-wall-r", Name: "右墙", Preset: "wall", Position: Vec3{1.5, 0, 0}, RotationY: 90, Scale: Vec3{12, 3.2, 0.25}},
			{ID: "prop-door", Name: "尽头门框", Preset: "doorframe", Position: Vec3{0, 0, -5.0}, Scale: Vec3{1.2, 2.3, 0.2}},
		}
	case "rooftop_plaza":
		s.Props = []StageProp{
			{ID: "prop-parapet", Name: "天台女儿墙", Preset: "wall", Position: Vec3{0, 0, -4.0}, Scale: Vec3{9.0, 1.1, 0.3}},
			{ID: "prop-pillar", Name: "天台设施箱", Preset: "crate", Position: Vec3{-2.6, 0, -2.2}, Scale: Vec3{1.4, 1.6, 1.2}},
		}
	case "city_crosswalk":
		s.Props = []StageProp{
			{ID: "road-ns", Name: "南北主路", Preset: "road", Shape: "box", Color: "#4b5563", Position: Vec3{0, 0, 0}, Scale: Vec3{12, 0.04, 84}},
			{ID: "road-ew", Name: "东西横街", Preset: "road", Shape: "box", Color: "#4b5563", Position: Vec3{0, 0, 0}, Scale: Vec3{84, 0.035, 12}},
			{ID: "bldg-1", Name: "街区建筑 1", Preset: "building", Shape: "box", Color: "#b8c2ce", Position: Vec3{-14.5, 0, -14.5}, Scale: Vec3{12, 24, 12}},
			{ID: "bldg-2", Name: "街区建筑 2", Preset: "building", Shape: "box", Color: "#b8c2ce", Position: Vec3{14.5, 0, -14.5}, Scale: Vec3{12, 28, 12}},
			{ID: "bldg-3", Name: "街区建筑 3", Preset: "building", Shape: "box", Color: "#b8c2ce", Position: Vec3{-14.5, 0, 14.5}, Scale: Vec3{12, 20, 12}},
			{ID: "bldg-4", Name: "街区建筑 4", Preset: "building", Shape: "box", Color: "#b8c2ce", Position: Vec3{14.5, 0, 14.5}, Scale: Vec3{12, 25, 12}},
			{ID: "bldg-5", Name: "远景建筑 5", Preset: "building", Shape: "box", Color: "#c4cdd8", Position: Vec3{-14.5, 0, -32.0}, Scale: Vec3{12, 32, 16}},
			{ID: "bldg-6", Name: "远景建筑 6", Preset: "building", Shape: "box", Color: "#c4cdd8", Position: Vec3{14.5, 0, -32.0}, Scale: Vec3{12, 34, 16}},
		}
		for _, zc := range []float64{-7.2, 7.2} {
			tag := "n"
			if zc > 0 {
				tag = "s"
			}
			for i := -4; i <= 4; i++ {
				s.Props = append(s.Props, StageProp{
					ID: fmt.Sprintf("cw-ns-%s-%d", tag, i+4), Name: "斑马线", Preset: "crosswalk", Shape: "box", Color: "#f1f5f9",
					Position: Vec3{float64(i) * 1.1, 0, zc}, Scale: Vec3{0.46, 0.05, 2.6},
				})
			}
		}
		for _, xc := range []float64{-7.2, 7.2} {
			tag := "w"
			if xc > 0 {
				tag = "e"
			}
			for i := -4; i <= 4; i++ {
				s.Props = append(s.Props, StageProp{
					ID: fmt.Sprintf("cw-ew-%s-%d", tag, i+4), Name: "斑马线", Preset: "crosswalk", Shape: "box", Color: "#f1f5f9",
					Position: Vec3{xc, 0, float64(i) * 1.1}, Scale: Vec3{2.6, 0.05, 0.46},
				})
			}
		}
		for _, sign := range []float64{-1, 1} {
			for i := 0; i < 6; i++ {
				d := sign * (12.0 + float64(i)*4.6)
				s.Props = append(s.Props,
					StageProp{ID: fmt.Sprintf("dash-ns-%v-%d", sign > 0, i), Name: "道路虚线", Preset: "crosswalk", Shape: "box", Color: "#e2e8f0", Position: Vec3{0, 0, d}, Scale: Vec3{0.16, 0.05, 2.2}},
					StageProp{ID: fmt.Sprintf("dash-ew-%v-%d", sign > 0, i), Name: "道路虚线", Preset: "crosswalk", Shape: "box", Color: "#e2e8f0", Position: Vec3{d, 0, 0}, Scale: Vec3{2.2, 0.05, 0.16}},
				)
			}
		}
	}
}

func (s *DirectorStageSpec) Normalize() {
	if s == nil {
		return
	}
	s.Version = SpecVersion
	if strings.TrimSpace(s.Title) == "" {
		s.Title = "3D 导演片场"
	}
	if strings.TrimSpace(s.AspectRatio) == "" {
		s.AspectRatio = "16:9"
	}
	switch s.Stage.Kind {
	case StageKindMetric3D, StageKindDepthMesh, StageKindTemplate:
	default:
		s.Stage.Kind = StageKindTemplate
	}
	if s.Stage.TemplateID == "" {
		s.Stage.TemplateID = "empty_studio"
	} else {
		s.Stage.TemplateID = normalizeEnum(s.Stage.TemplateID, ValidTemplateIDs, "empty_studio")
	}
	if s.Stage.ReconstructionMode != ReconstructLocal {
		s.Stage.ReconstructionMode = ReconstructCloud
	}
	s.Stage.ActorStyle = normalizeEnum(s.Stage.ActorStyle, ValidActorStyles, ActorStyleCapsule)
	if s.Stage.StageScale <= 0 || math.IsNaN(s.Stage.StageScale) {
		s.Stage.StageScale = 1.0
	}
	if s.Stage.FOVDeg <= 0 || s.Stage.FOVDeg > 120 {
		s.Stage.FOVDeg = DefaultFOVDeg
	}
	if s.Stage.MinDepthM <= 0 {
		s.Stage.MinDepthM = DefaultMinDepthM
	}
	if s.Stage.MaxDepthM <= s.Stage.MinDepthM {
		s.Stage.MaxDepthM = DefaultMaxDepthM
	}

	seenCast := map[string]bool{}
	for i := range s.Cast {
		m := &s.Cast[i]
		if strings.TrimSpace(m.ID) == "" {
			m.ID = fmt.Sprintf("actor-%d", i+1)
		}
		for seenCast[m.ID] {
			m.ID += "-dup"
		}
		seenCast[m.ID] = true
		if strings.TrimSpace(m.Name) == "" {
			m.Name = fmt.Sprintf("角色 %d", i+1)
		}
		m.ColorTag = normalizeEnum(m.ColorTag, ValidColorTags, ValidColorTags[i%len(ValidColorTags)])
		m.BodyPreset = normalizeEnum(m.BodyPreset, ValidBodyPresets, "standard_male")
		m.Pose = normalizeEnum(m.Pose, ValidPoses, "stand")
		if strings.TrimSpace(m.Facing) == "" {
			m.Facing = "camera"
		}
		m.ElevationM = clampFloat(m.ElevationM, 0, 20)
		m.Position[1] = m.ElevationM
		if m.MoveTo != nil {
			normalizeCastMove(m.MoveTo)
		}
		if len(m.Waypoints) > 0 {
			for j := range m.Waypoints {
				normalizeCastMove(&m.Waypoints[j])
			}
			// Keep waypoints ordered chronologically.
			for j := 1; j < len(m.Waypoints); j++ {
				for k := j; k > 0 && m.Waypoints[k].StartSec < m.Waypoints[k-1].StartSec; k-- {
					m.Waypoints[k], m.Waypoints[k-1] = m.Waypoints[k-1], m.Waypoints[k]
				}
			}
		}
	}

	for i := range s.Props {
		p := &s.Props[i]
		if strings.TrimSpace(p.ID) == "" {
			p.ID = fmt.Sprintf("prop-%d", i+1)
		}
		p.Preset = normalizeEnum(p.Preset, ValidPropPresets, "crate")
		if strings.TrimSpace(p.Name) == "" {
			p.Name = p.Preset
		}
		if strings.TrimSpace(p.Shape) != "" {
			p.Shape = normalizeEnum(p.Shape, ValidPropShapes, "box")
		}
		if p.Position[1] < 0 {
			p.Position[1] = 0
		}
		if p.Scale == (Vec3{}) {
			p.Scale = Vec3{1, 1, 1}
		}
	}

	if len(s.Shots) == 0 {
		s.Shots = []DirectorShot{{
			ID:            "shot-1",
			Name:          "镜 1",
			DurationSec:   DefaultDurationSec,
			FPS:           DefaultFPS,
			ShotSize:      "medium",
			Angle:         "eye_level",
			FocalLengthMm: DefaultFocalMM,
			CameraMove:    "static",
		}}
	}
	for i := range s.Shots {
		sh := &s.Shots[i]
		if strings.TrimSpace(sh.ID) == "" {
			sh.ID = fmt.Sprintf("shot-%d", i+1)
		}
		if strings.TrimSpace(sh.Name) == "" {
			sh.Name = fmt.Sprintf("镜 %d", i+1)
		}
		if math.IsNaN(sh.DurationSec) || math.IsInf(sh.DurationSec, 0) || sh.DurationSec <= 0 || sh.DurationSec > MaxShotDurationSec {
			sh.DurationSec = DefaultDurationSec
		}
		if sh.FPS <= 0 {
			sh.FPS = DefaultFPS
		}
		sh.ShotSize = normalizeEnum(sh.ShotSize, ValidShotSizes, "medium")
		sh.Angle = normalizeEnum(sh.Angle, ValidCameraAngles, "eye_level")
		sh.CameraMove = normalizeEnum(sh.CameraMove, ValidCameraMoves, "static")
		if math.IsNaN(sh.FocalLengthMm) || math.IsInf(sh.FocalLengthMm, 0) || sh.FocalLengthMm < 14 || sh.FocalLengthMm > 200 {
			sh.FocalLengthMm = DefaultFocalMM
		}
		if len(sh.CameraKeyframes) > 0 {
			defaultFOV := focalToFOVDeg(sh.FocalLengthMm)
			for j := range sh.CameraKeyframes {
				kf := &sh.CameraKeyframes[j]
				kf.TimeSec = clampFloat(kf.TimeSec, 0, sh.DurationSec)
				kf.Position = Vec3{
					finiteOr(kf.Position[0], 0),
					math.Max(0.15, finiteOr(kf.Position[1], 1.5)),
					finiteOr(kf.Position[2], 0),
				}
				kf.Target = Vec3{
					finiteOr(kf.Target[0], 0),
					finiteOr(kf.Target[1], 1.0),
					finiteOr(kf.Target[2], 0),
				}
				if math.IsNaN(kf.FOVDeg) || math.IsInf(kf.FOVDeg, 0) || kf.FOVDeg <= 0 {
					kf.FOVDeg = defaultFOV
				} else {
					kf.FOVDeg = clampFloat(kf.FOVDeg, 15, 100)
				}
				kf.RollDeg = clampFloat(kf.RollDeg, -45, 45)
				kf.Easing = normalizeEnum(kf.Easing, ValidKeyframeEasings, "ease_in_out")
			}
			for j := 1; j < len(sh.CameraKeyframes); j++ {
				for k := j; k > 0 && sh.CameraKeyframes[k].TimeSec < sh.CameraKeyframes[k-1].TimeSec; k-- {
					sh.CameraKeyframes[k], sh.CameraKeyframes[k-1] = sh.CameraKeyframes[k-1], sh.CameraKeyframes[k]
				}
			}
		}
	}
	activeFound := false
	for _, sh := range s.Shots {
		if sh.ID == s.ActiveShotID {
			activeFound = true
			break
		}
	}
	if !activeFound {
		s.ActiveShotID = s.Shots[0].ID
	}
}

func (s *DirectorStageSpec) ActiveShot() *DirectorShot {
	if s == nil || len(s.Shots) == 0 {
		return nil
	}
	for i := range s.Shots {
		if s.Shots[i].ID == s.ActiveShotID {
			return &s.Shots[i]
		}
	}
	return &s.Shots[0]
}

func (s *DirectorStageSpec) FindShot(shotID string) *DirectorShot {
	if s == nil || len(s.Shots) == 0 {
		return nil
	}
	trimmed := strings.TrimSpace(shotID)
	if trimmed == "" {
		return s.ActiveShot()
	}
	for i := range s.Shots {
		if s.Shots[i].ID == trimmed {
			return &s.Shots[i]
		}
	}
	return nil
}

func finiteOr(v, fallback float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return fallback
	}
	return v
}

func normalizeCastMove(mv *CastMove) {
	if mv == nil {
		return
	}
	mv.ElevationM = clampFloat(mv.ElevationM, 0, 20)
	mv.Position = Vec3{finiteOr(mv.Position[0], 0), mv.ElevationM, finiteOr(mv.Position[2], 0)}
	mv.PeakHeightM = clampFloat(mv.PeakHeightM, 0, 10)
	if math.IsNaN(mv.StartSec) || math.IsInf(mv.StartSec, 0) || mv.StartSec < 0 {
		mv.StartSec = 0
	}
	if math.IsNaN(mv.EndSec) || math.IsInf(mv.EndSec, 0) || mv.EndSec <= mv.StartSec {
		mv.EndSec = mv.StartSec + 3.0
	} else if mv.EndSec < mv.StartSec+0.2 {
		mv.EndSec = mv.StartSec + 0.2
	}
}

func clampFloat(v, minV, maxV float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return minV
	}
	if v < minV {
		return minV
	}
	if v > maxV {
		return maxV
	}
	return v
}

func normalizeEnum(raw string, allowed []string, fallback string) string {
	val := strings.ToLower(strings.TrimSpace(raw))
	for _, candidate := range allowed {
		if val == candidate {
			return candidate
		}
	}
	return fallback
}
