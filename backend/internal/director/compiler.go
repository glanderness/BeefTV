package director

import (
	"fmt"
	"math"
	"strconv"
	"strings"
)

type CompiledAdjustment struct {
	ActorID string `json:"actorId"`
	Reason  string `json:"reason"`
	From    Vec3   `json:"from"`
	To      Vec3   `json:"to"`
}

type CompiledWarning struct {
	Code     string `json:"code"`
	Severity string `json:"severity"`
	Message  string `json:"message"`
	ActorID  string `json:"actorId,omitempty"`
}

type CompiledCastMember struct {
	CastMember
	HeightM float64 `json:"heightM"`
	YawDeg  float64 `json:"yawDeg"`
}

type CameraSample struct {
	TimeSec  float64 `json:"timeSec"`
	Position Vec3    `json:"position"`
	Target   Vec3    `json:"target"`
	FOVDeg   float64 `json:"fovDeg"`
	RollDeg  float64 `json:"rollDeg"`
}

type CompiledShot struct {
	ShotID      string         `json:"shotId"`
	Name        string         `json:"name"`
	DurationSec float64        `json:"durationSec"`
	FPS         int            `json:"fps"`
	FOVDeg      float64        `json:"fovDeg"`
	StartCam    CameraSample   `json:"startCam"`
	MidCam      CameraSample   `json:"midCam"`
	EndCam      CameraSample   `json:"endCam"`
	Samples     []CameraSample `json:"samples"`
}

type CompiledSequenceSegment struct {
	ShotID   string       `json:"shotId"`
	Name     string       `json:"name"`
	StartSec float64      `json:"startSec"`
	EndSec   float64      `json:"endSec"`
	Compiled CompiledShot `json:"compiled"`
}

type CompiledStage struct {
	Spec             DirectorStageSpec         `json:"spec"`
	Cast             []CompiledCastMember      `json:"cast"`
	ActiveShot       CompiledShot              `json:"activeShot"`
	Sequence         []CompiledSequenceSegment `json:"sequence,omitempty"`
	TotalDurationSec float64                   `json:"totalDurationSec,omitempty"`
	Adjustments      []CompiledAdjustment      `json:"adjustments,omitempty"`
	Warnings         []CompiledWarning         `json:"warnings,omitempty"`
}

// ActorHeightForPreset returns metric height in meters aligned with DA3 metric depth scale.
func ActorHeightForPreset(preset string) float64 {
	switch preset {
	case "child":
		return 1.25
	case "teen":
		return 1.58
	case "standard_female", "slim":
		return 1.66
	case "broad", "athletic":
		return 1.80
	default:
		return DefaultActorHeight
	}
}

// ResolvePlacementSlot maps friendly relative director terms onto deterministic metric coordinates.
func ResolvePlacementSlot(slot string, cast []CastMember) (Vec3, bool) {
	s := strings.ToLower(strings.TrimSpace(slot))
	switch s {
	case "center":
		return Vec3{0, 0, 0}, true
	case "front_center", "foreground":
		return Vec3{0, 0, 1.1}, true
	case "front_left", "left_foreground":
		return Vec3{-0.95, 0, 0.9}, true
	case "front_right", "right_foreground":
		return Vec3{0.95, 0, 0.9}, true
	case "back_center", "background":
		return Vec3{0, 0, -1.5}, true
	case "back_left", "left_background":
		return Vec3{-1.2, 0, -1.4}, true
	case "back_right", "right_background":
		return Vec3{1.2, 0, -1.4}, true
	case "left":
		return Vec3{-1.0, 0, 0}, true
	case "right":
		return Vec3{1.0, 0, 0}, true
	case "over_shoulder_left":
		return Vec3{-0.75, 0, 1.15}, true
	case "over_shoulder_right":
		return Vec3{0.75, 0, 1.15}, true
	}
	if strings.HasPrefix(s, "left_of:") || strings.HasPrefix(s, "right_of:") ||
		strings.HasPrefix(s, "beside:") || strings.HasPrefix(s, "behind:") ||
		strings.HasPrefix(s, "in_front_of:") || strings.HasPrefix(s, "opposite:") {
		parts := strings.SplitN(s, ":", 2)
		ref := strings.TrimSpace(parts[1])
		for _, c := range cast {
			if strings.EqualFold(c.ID, ref) || strings.EqualFold(c.Name, ref) {
				switch parts[0] {
				case "left_of":
					return Vec3{c.Position[0] - 1.0, 0, c.Position[2]}, true
				case "right_of", "beside":
					return Vec3{c.Position[0] + 1.0, 0, c.Position[2]}, true
				case "behind":
					return Vec3{c.Position[0], 0, c.Position[2] - 1.4}, true
				case "in_front_of":
					return Vec3{c.Position[0], 0, c.Position[2] + 1.4}, true
				case "opposite":
					return Vec3{c.Position[0], 0, c.Position[2] - 1.5}, true
				}
			}
		}
	}
	return Vec3{}, false
}

func cloneSpecSlices(raw DirectorStageSpec) DirectorStageSpec {
	spec := raw
	if raw.Cast != nil {
		spec.Cast = make([]CastMember, len(raw.Cast))
		for i, c := range raw.Cast {
			if c.MoveTo != nil {
				mv := *c.MoveTo
				c.MoveTo = &mv
			}
			if len(c.Waypoints) > 0 {
				wps := make([]CastMove, len(c.Waypoints))
				copy(wps, c.Waypoints)
				c.Waypoints = wps
			}
			spec.Cast[i] = c
		}
	}
	if raw.Props != nil {
		spec.Props = make([]StageProp, len(raw.Props))
		copy(spec.Props, raw.Props)
	}
	if raw.Shots != nil {
		spec.Shots = make([]DirectorShot, len(raw.Shots))
		for i, sh := range raw.Shots {
			if sh.CameraOverride != nil {
				ov := *sh.CameraOverride
				sh.CameraOverride = &ov
			}
			if len(sh.CameraKeyframes) > 0 {
				kfs := make([]CameraKeyframe, len(sh.CameraKeyframes))
				copy(kfs, sh.CameraKeyframes)
				sh.CameraKeyframes = kfs
			}
			if sh.Exported != nil {
				ex := *sh.Exported
				sh.Exported = &ex
			}
			spec.Shots[i] = sh
		}
	}
	return spec
}

// Compile deterministically grounds cast, separates overlaps, resolves facings, and solves optical camera trajectories.
func Compile(raw DirectorStageSpec, shotID string) CompiledStage {
	spec := cloneSpecSlices(raw)
	spec.Normalize()
	if shotID != "" && spec.FindShot(shotID) != nil {
		spec.ActiveShotID = shotID
	}

	adjustments := separateOverlappingCast(spec.Cast)
	shot := spec.ActiveShot()
	if shot == nil {
		fallback := DefaultStageSpec(spec.Title).Shots[0]
		shot = &fallback
	}

	camSpec := solveShotCamera(spec, *shot, 0, nil)

	compiledCast := make([]CompiledCastMember, len(spec.Cast))
	for i, c := range spec.Cast {
		yaw := resolveActorYaw(c, spec.Cast, camSpec.StartCam.Position)
		compiledCast[i] = CompiledCastMember{
			CastMember: c,
			HeightM:    ActorHeightForPreset(c.BodyPreset),
			YawDeg:     yaw,
		}
	}

	warnings := inspectCompiledFraming(spec, *shot, compiledCast, camSpec)
	return CompiledStage{
		Spec:        spec,
		Cast:        compiledCast,
		ActiveShot:  camSpec,
		Adjustments: adjustments,
		Warnings:    warnings,
	}
}

// CompileSequence compiles all selected shots (or every shot in spec) onto a single continuous timeline.
func CompileSequence(raw DirectorStageSpec, shotIDs []string) CompiledStage {
	firstID := raw.ActiveShotID
	if len(shotIDs) > 0 {
		firstID = shotIDs[0]
	}
	base := Compile(raw, firstID)
	selected := base.Spec.Shots
	if len(shotIDs) > 0 {
		wanted := make(map[string]bool, len(shotIDs))
		for _, id := range shotIDs {
			wanted[strings.TrimSpace(id)] = true
		}
		var filtered []DirectorShot
		for _, sh := range base.Spec.Shots {
			if wanted[sh.ID] {
				filtered = append(filtered, sh)
			}
		}
		if len(filtered) > 0 {
			selected = filtered
		}
	}
	segments := make([]CompiledSequenceSegment, 0, len(selected))
	cursor := 0.0
	var prevCam *CameraSample
	for _, sh := range selected {
		cs := solveShotCamera(base.Spec, sh, cursor, prevCam)
		dur := cs.DurationSec
		if dur <= 0 {
			dur = DefaultDurationSec
		}
		segments = append(segments, CompiledSequenceSegment{
			ShotID:   sh.ID,
			Name:     sh.Name,
			StartSec: round3(cursor),
			EndSec:   round3(cursor + dur),
			Compiled: cs,
		})
		endCopy := cs.EndCam
		prevCam = &endCopy
		cursor += dur
	}
	if len(segments) > 0 {
		base.ActiveShot = segments[0].Compiled
	}
	base.Sequence = segments
	base.TotalDurationSec = round3(cursor)
	base.Warnings = append(base.Warnings, inspectSequenceContinuity(base.Spec, base.Cast, segments, base.Warnings)...)
	return base
}

func separateOverlappingCast(cast []CastMember) []CompiledAdjustment {
	var adjustments []CompiledAdjustment
	if len(cast) < 2 {
		return adjustments
	}
	for pass := 0; pass < 3; pass++ {
		moved := false
		for i := 0; i < len(cast); i++ {
			for j := i + 1; j < len(cast); j++ {
				if math.Abs(cast[j].Position[1]-cast[i].Position[1]) >= 1.2 {
					continue
				}
				dx := cast[j].Position[0] - cast[i].Position[0]
				dz := cast[j].Position[2] - cast[i].Position[2]
				dist := math.Hypot(dx, dz)
				if dist >= MinActorSeparation {
					continue
				}
				moved = true
				from := cast[j].Position
				nx, nz := 1.0, 0.0
				if dist > 1e-4 {
					nx, nz = dx/dist, dz/dist
				}
				half := ((MinActorSeparation - dist) + 0.04) / 2.0
				cast[i].Position[0] = round3(cast[i].Position[0] - nx*half)
				cast[i].Position[2] = round3(cast[i].Position[2] - nz*half)
				cast[j].Position[0] = round3(cast[j].Position[0] + nx*half)
				cast[j].Position[2] = round3(cast[j].Position[2] + nz*half)
				adjustments = append(adjustments, CompiledAdjustment{
					ActorID: cast[j].ID,
					Reason:  fmt.Sprintf("自动推开与 %s 重叠的站位（最小间距 %.2fm）", cast[i].Name, MinActorSeparation),
					From:    from,
					To:      cast[j].Position,
				})
			}
		}
		if !moved {
			break
		}
	}
	return adjustments
}

func resolveActorYaw(actor CastMember, cast []CastMember, camPos Vec3) float64 {
	facing := strings.TrimSpace(actor.Facing)
	lower := strings.ToLower(facing)
	if lower == "" || lower == "camera" {
		return yawTowards(actor.Position, camPos)
	}
	switch lower {
	case "left":
		return -90
	case "right":
		return 90
	case "back", "away":
		return 180
	}
	if deg, err := strconv.ParseFloat(facing, 64); err == nil && !math.IsNaN(deg) {
		return deg
	}
	targetRef := facing
	if strings.HasPrefix(lower, "actor:") {
		targetRef = strings.TrimSpace(facing[6:])
	}
	for _, other := range cast {
		if other.ID != actor.ID && (strings.EqualFold(other.ID, targetRef) || strings.EqualFold(other.Name, targetRef)) {
			return yawTowards(actor.Position, other.Position)
		}
	}
	return yawTowards(actor.Position, camPos)
}

func yawTowards(from, to Vec3) float64 {
	dx := to[0] - from[0]
	dz := to[2] - from[2]
	if math.Hypot(dx, dz) < 1e-5 {
		return 0
	}
	return round2(math.Atan2(dx, dz) * 180.0 / math.Pi)
}

func focalToFOVDeg(focalMM float64) float64 {
	if focalMM <= 0 {
		focalMM = DefaultFocalMM
	}
	// Full-frame 36x20.25mm (16:9) vertical FOV in degrees.
	fov := 2.0 * math.Atan(20.25/(2.0*focalMM)) * 180.0 / math.Pi
	if fov < 15 {
		return 15
	}
	if fov > 100 {
		return 100
	}
	return round2(fov)
}

func actorSegments(actor CastMember) []CastMove {
	if len(actor.Waypoints) > 0 {
		return actor.Waypoints
	}
	if actor.MoveTo != nil {
		return []CastMove{*actor.MoveTo}
	}
	return nil
}

func SampleActorAtTime(actor CastMember, timeSec float64) Vec3 {
	segments := actorSegments(actor)
	if len(segments) == 0 {
		return actor.Position
	}
	prevPos := actor.Position
	for _, seg := range segments {
		startSec := seg.StartSec
		endSec := seg.EndSec
		if endSec <= startSec {
			endSec = startSec + 3.0
		} else if endSec < startSec+0.2 {
			endSec = startSec + 0.2
		}
		targetPos := Vec3{seg.Position[0], clampFloat(seg.ElevationM, 0, 20), seg.Position[2]}
		if timeSec <= startSec {
			return prevPos
		}
		if timeSec < endSec {
			rawT := (timeSec - startSec) / (endSec - startSec)
			u := rawT * rawT * (3.0 - 2.0*rawT)
			if actor.Pose == "run" || strings.EqualFold(seg.Style, "linear") || seg.PeakHeightM > 0 {
				u = rawT
			}
			arcY := 4.0 * rawT * (1.0 - rawT) * clampFloat(seg.PeakHeightM, 0, 10)
			y := prevPos[1] + (targetPos[1]-prevPos[1])*u + arcY
			if y < 0 {
				y = 0
			}
			return Vec3{
				round3(prevPos[0] + (targetPos[0]-prevPos[0])*u),
				round3(y),
				round3(prevPos[2] + (targetPos[2]-prevPos[2])*u),
			}
		}
		prevPos = targetPos
	}
	return prevPos
}

func actorTravelDirXZ(actor CastMember, hasSubject bool) (float64, float64) {
	segments := actorSegments(actor)
	if !hasSubject || len(segments) == 0 {
		return 0, -1
	}
	dx := segments[0].Position[0] - actor.Position[0]
	dz := segments[0].Position[2] - actor.Position[2]
	if l := math.Hypot(dx, dz); l >= 0.05 {
		return dx / l, dz / l
	}
	return 0, -1
}

func solveShotCamera(spec DirectorStageSpec, shot DirectorShot, timeOffsetSec float64, prevCam *CameraSample) CompiledShot {
	fov := focalToFOVDeg(shot.FocalLengthMm)
	requestedID := strings.TrimSpace(shot.SubjectID)
	subject, hasExplicitActor := findCastMember(spec.Cast, requestedID)
	hasSubject := hasExplicitActor
	useGroupFraming := !hasExplicitActor &&
		len(spec.Cast) >= 2 &&
		shot.Angle != "over_shoulder" &&
		shot.Angle != "rear_chase" &&
		shot.Angle != "low_side_track" &&
		shot.Angle != "bird_eye" &&
		shot.CameraMove != "rear_chase" &&
		shot.CameraMove != "low_side_track"

	if !hasSubject && len(spec.Cast) > 0 {
		subject = spec.Cast[0]
		hasSubject = true
	}

	var baseTarget Vec3
	subjectHeight := DefaultActorHeight
	subjectYaw := 0.0
	subjStartPos := Vec3{0, 0, 0}
	distance := distanceForShotSize(shot.ShotSize, subjectHeight, fov)
	groupCenteredOnProp := false
	var groupStartCentroid Vec3

	if useGroupFraming {
		var sumX, sumY, sumZ, sumH float64
		minX, maxX := math.Inf(1), math.Inf(-1)
		minZ, maxZ := math.Inf(1), math.Inf(-1)
		for _, a := range spec.Cast {
			p := SampleActorAtTime(a, timeOffsetSec)
			sumX += p[0]
			sumY += p[1]
			sumZ += p[2]
			sumH += ActorHeightForPreset(a.BodyPreset)
			if p[0] < minX {
				minX = p[0]
			}
			if p[0] > maxX {
				maxX = p[0]
			}
			if p[2] < minZ {
				minZ = p[2]
			}
			if p[2] > maxZ {
				maxZ = p[2]
			}
		}
		cx, cy, cz := sumX/float64(len(spec.Cast)), sumY/float64(len(spec.Cast)), sumZ/float64(len(spec.Cast))
		groupStartCentroid = Vec3{round3(cx), round3(cy), round3(cz)}
		// If caller explicitly targeted a prop (e.g. center tea table), honor its XZ anchor.
		for _, prop := range spec.Props {
			if strings.EqualFold(prop.ID, requestedID) {
				cx, cy, cz = prop.Position[0], prop.Position[1], prop.Position[2]
				groupCenteredOnProp = true
				break
			}
		}
		subjStartPos = Vec3{round3(cx), round3(cy), round3(cz)}
		subjectHeight = sumH / float64(len(spec.Cast))
		baseTarget = targetForShotSize(subjStartPos, subjectHeight, shot.ShotSize)
		// Default group view faces from +Z toward the cast line so DA3 metric stages remain centered,
		// perpendicular to the primary two-actor axis when they stand side-by-side.
		p0 := SampleActorAtTime(spec.Cast[0], timeOffsetSec)
		p1 := SampleActorAtTime(spec.Cast[1], timeOffsetSec)
		ax, az := p1[0]-p0[0], p1[2]-p0[2]
		if math.Hypot(ax, az) > 0.25 {
			nx, nz := -az, ax
			if nz < 0 {
				nx, nz = -nx, -nz
			}
			subjectYaw = math.Atan2(nx, nz) * 180.0 / math.Pi
		} else {
			subjectYaw = 0
		}
		span := math.Hypot(maxX-minX, maxZ-minZ)
		tanHalfV := math.Tan((fov * math.Pi / 180.0) * 0.5)
		tanHalfH := math.Max(0.28, tanHalfV*(16.0/9.0))
		spanDist := ((span * 0.5) + 0.55) / (0.76 * tanHalfH)
		distance = math.Max(distanceForShotSize(shot.ShotSize, subjectHeight, fov), spanDist)
	} else if hasSubject {
		subjStartPos = SampleActorAtTime(subject, timeOffsetSec)
		subjectHeight = ActorHeightForPreset(subject.BodyPreset)
		baseTarget = targetForShotSize(subjStartPos, subjectHeight, shot.ShotSize)
		liveCast := make([]CastMember, len(spec.Cast))
		for i, a := range spec.Cast {
			a.Position = SampleActorAtTime(a, timeOffsetSec)
			liveCast[i] = a
		}
		subjLive := subject
		subjLive.Position = subjStartPos
		subjectYaw = resolveActorYaw(subjLive, liveCast, Vec3{subjStartPos[0], subjectHeight * 0.8, subjStartPos[2] + 3.0})
		// In multi-shot sequences with 2+ actors, enforce the 180-degree Line-of-Action half-plane
		// so cutting from a 2-shot to a single-subject shot never teleports across the axis.
		if prevCam != nil && hasExplicitActor && len(liveCast) >= 2 &&
			shot.CameraOverride == nil &&
			shot.Angle != "over_shoulder" && shot.Angle != "bird_eye" &&
			shot.Angle != "rear_chase" && shot.Angle != "low_side_track" &&
			shot.CameraMove != "rear_chase" && shot.CameraMove != "low_side_track" {
			var otherPos Vec3
			hasOther := false
			for _, a := range liveCast {
				if a.ID != subject.ID {
					otherPos = a.Position
					hasOther = true
					break
				}
			}
			if hasOther {
				subjectYaw = preserveAxisHalfPlaneYaw(subjStartPos, otherPos, subjectYaw, prevCam.Position)
			}
		}
		distance = distanceForShotSize(shot.ShotSize, subjectHeight, fov)
	} else {
		baseTarget = Vec3{0, 1.1, 0}
	}

	if hasSubject && shot.CameraOverride == nil && shot.Angle != "bird_eye" &&
		shot.ShotSize != "close_up" && shot.ShotSize != "extreme_close_up" {
		envTargetY, envDist := computeVerticalFramingEnvelope(
			spec.Cast, subject, useGroupFraming, timeOffsetSec, shot.DurationSec, baseTarget[1], distance, fov,
		)
		baseTarget[1] = envTargetY
		distance = envDist
	}

	subjForAngle := subject
	subjForAngle.Position = subjStartPos
	basePos, baseTarget, baseRoll := positionForAngle(shot, spec.Cast, subjForAngle, hasSubject, baseTarget, distance, subjectYaw, fov, timeOffsetSec)

	if shot.CameraOverride != nil {
		basePos = shot.CameraOverride.Position
		baseTarget = shot.CameraOverride.Target
		if shot.CameraOverride.FOVDeg > 0 {
			fov = shot.CameraOverride.FOVDeg
		}
	}

	follow := hasSubject && !groupCenteredOnProp && (shot.FollowSubject || shot.Angle == "rear_chase" || shot.Angle == "low_side_track" || shot.CameraMove == "rear_chase" || shot.CameraMove == "low_side_track")

	fps := shot.FPS
	if fps <= 0 {
		fps = DefaultFPS
	}
	frameCount := int(math.Max(2, math.Round(shot.DurationSec*float64(fps))))
	samples := make([]CameraSample, frameCount)
	if len(shot.CameraKeyframes) >= 2 {
		for i := 0; i < frameCount; i++ {
			tNorm := float64(i) / float64(frameCount-1)
			tSec := round3(tNorm * shot.DurationSec)
			s := sampleCameraKeyframes(shot.CameraKeyframes, tSec, fov)
			if follow {
				var dx, dy, dz float64
				if useGroupFraming {
					var sx, sy, sz float64
					for _, a := range spec.Cast {
						p := SampleActorAtTime(a, timeOffsetSec+tNorm*shot.DurationSec)
						sx += p[0]
						sy += p[1]
						sz += p[2]
					}
					n := float64(len(spec.Cast))
					dx = sx/n - groupStartCentroid[0]
					dy = sy/n - groupStartCentroid[1]
					dz = sz/n - groupStartCentroid[2]
				} else {
					cur := SampleActorAtTime(subject, timeOffsetSec+tNorm*shot.DurationSec)
					dx, dy, dz = cur[0]-subjStartPos[0], cur[1]-subjStartPos[1], cur[2]-subjStartPos[2]
				}
				s.Position = Vec3{round3(s.Position[0] + dx), round3(math.Max(0.15, s.Position[1]+dy)), round3(s.Position[2] + dz)}
				s.Target = Vec3{round3(s.Target[0] + dx), round3(s.Target[1] + dy), round3(s.Target[2] + dz)}
			}
			samples[i] = s
		}
		return CompiledShot{
			ShotID:      shot.ID,
			Name:        shot.Name,
			DurationSec: shot.DurationSec,
			FPS:         fps,
			FOVDeg:      samples[0].FOVDeg,
			StartCam:    samples[0],
			MidCam:      samples[len(samples)/2],
			EndCam:      samples[len(samples)-1],
			Samples:     samples,
		}
	}
	for i := 0; i < frameCount; i++ {
		tNorm := float64(i) / float64(frameCount-1)
		tSec := round3(tNorm * shot.DurationSec)
		pos := basePos
		tgt := baseTarget
		if follow {
			var dx, dy, dz float64
			if useGroupFraming {
				var sx, sy, sz float64
				for _, a := range spec.Cast {
					p := SampleActorAtTime(a, timeOffsetSec+tNorm*shot.DurationSec)
					sx += p[0]
					sy += p[1]
					sz += p[2]
				}
				n := float64(len(spec.Cast))
				dx = sx/n - groupStartCentroid[0]
				dy = sy/n - groupStartCentroid[1]
				dz = sz/n - groupStartCentroid[2]
			} else {
				cur := SampleActorAtTime(subject, timeOffsetSec+tNorm*shot.DurationSec)
				dx, dy, dz = cur[0]-subjStartPos[0], cur[1]-subjStartPos[1], cur[2]-subjStartPos[2]
			}
			pos = Vec3{basePos[0] + dx, math.Max(0.15, basePos[1]+dy), basePos[2] + dz}
			tgt = Vec3{baseTarget[0] + dx, baseTarget[1] + dy, baseTarget[2] + dz}
		}
		samples[i] = sampleMove(shot.CameraMove, pos, tgt, fov, baseRoll, tNorm, tSec)
	}

	return CompiledShot{
		ShotID:      shot.ID,
		Name:        shot.Name,
		DurationSec: shot.DurationSec,
		FPS:         fps,
		FOVDeg:      fov,
		StartCam:    samples[0],
		MidCam:      samples[len(samples)/2],
		EndCam:      samples[len(samples)-1],
		Samples:     samples,
	}
}

func findCastMember(cast []CastMember, id string) (CastMember, bool) {
	trimmed := strings.TrimSpace(id)
	if trimmed == "" {
		return CastMember{}, false
	}
	for _, c := range cast {
		if strings.EqualFold(c.ID, trimmed) || strings.EqualFold(c.Name, trimmed) {
			return c, true
		}
	}
	return CastMember{}, false
}

func targetForShotSize(pos Vec3, height float64, shotSize string) Vec3 {
	yFactor := 0.55
	switch shotSize {
	case "extreme_wide", "wide", "full":
		yFactor = 0.52
	case "medium":
		yFactor = 0.68
	case "medium_close":
		yFactor = 0.78
	case "close_up", "extreme_close_up":
		yFactor = 0.87
	}
	return Vec3{round3(pos[0]), round3(pos[1] + height*yFactor), round3(pos[2])}
}

func distanceForShotSize(shotSize string, height float64, fovDeg float64) float64 {
	frameHeightFactor := 1.4
	switch shotSize {
	case "extreme_wide":
		frameHeightFactor = 4.2
	case "wide":
		frameHeightFactor = 2.6
	case "full":
		frameHeightFactor = 1.35
	case "medium":
		frameHeightFactor = 0.82
	case "medium_close":
		frameHeightFactor = 0.56
	case "close_up":
		frameHeightFactor = 0.36
	case "extreme_close_up":
		frameHeightFactor = 0.22
	}
	visibleH := height * frameHeightFactor
	halfRad := (fovDeg * 0.5) * math.Pi / 180.0
	dist := visibleH / (2.0 * math.Tan(halfRad))
	if dist < 0.75 {
		dist = 0.75
	}
	if dist > 22.0 {
		dist = 22.0
	}
	return round3(dist)
}

func positionForAngle(
	shot DirectorShot,
	cast []CastMember,
	subject CastMember,
	hasSubject bool,
	target Vec3,
	distance float64,
	subjectYawDeg float64,
	fovDeg float64,
	timeOffsetSec float64,
) (Vec3, Vec3, float64) {
	roll := 0.0
	if shot.Angle == "over_shoulder" && hasSubject {
		if shoulderActor, ok := findCastMember(cast, shot.OverShoulderActorID); ok && shoulderActor.ID != subject.ID {
			dx := shoulderActor.Position[0] - subject.Position[0]
			dz := shoulderActor.Position[2] - subject.Position[2]
			lenXZ := math.Hypot(dx, dz)
			if lenXZ > 0.2 {
				ux, uz := dx/lenXZ, dz/lenXZ
				// Scale OTS standoff with focal length so foreground actor frames cleanly without blocking the hero.
				rightX, rightZ := -uz, ux
				focalMM := shot.FocalLengthMm
				if focalMM <= 0 {
					focalMM = DefaultFocalMM
				}
				focalFactor := math.Max(0.85, math.Min(2.2, focalMM/35.0))
				backOffset := 0.95 * focalFactor
				sideOffset := 0.52 + 0.16*(focalFactor-1.0)
				shHeight := ActorHeightForPreset(shoulderActor.BodyPreset)
				pos := Vec3{
					round3(shoulderActor.Position[0] + ux*backOffset + rightX*sideOffset),
					round3(shHeight * 0.90),
					round3(shoulderActor.Position[2] + uz*backOffset + rightZ*sideOffset),
				}
				return pos, target, 0
			}
		}
	}

	if shot.Angle == "bird_eye" {
		overheadY := math.Max(12.0, distance*2.2)
		tx, tz := target[0], target[2]
		if hasSubject {
			tx, tz = subject.Position[0], subject.Position[2]
		}
		return Vec3{round3(tx), round3(overheadY), round3(tz + 0.08)}, Vec3{round3(tx), 0, round3(tz)}, 0
	}
	packBounds := func(dirX, dirZ, rightX, rightZ float64) (float64, float64, float64) {
		if len(cast) == 0 {
			a0 := subject.Position[0]*dirX + subject.Position[2]*dirZ
			l0 := subject.Position[0]*rightX + subject.Position[2]*rightZ
			return a0, a0, l0
		}
		minAlong := math.Inf(1)
		maxAlong := math.Inf(-1)
		latSum := 0.0
		for _, a := range cast {
			p := SampleActorAtTime(a, timeOffsetSec)
			along := p[0]*dirX + p[2]*dirZ
			lat := p[0]*rightX + p[2]*rightZ
			if along < minAlong {
				minAlong = along
			}
			if along > maxAlong {
				maxAlong = along
			}
			latSum += lat
		}
		return minAlong, maxAlong, latSum / float64(len(cast))
	}
	tanHalfFOV := math.Tan((fovDeg * math.Pi / 180.0) * 0.5)
	if tanHalfFOV < 0.18 {
		tanHalfFOV = 0.18
	}

	if shot.Angle == "rear_chase" || (shot.Angle == "eye_level" && shot.CameraMove == "rear_chase") {
		dirX, dirZ := actorTravelDirXZ(subject, hasSubject)
		rightX, rightZ := -dirZ, dirX
		minAlong, maxAlong, avgLat := packBounds(dirX, dirZ, rightX, rightZ)
		subjH := DefaultActorHeight
		if hasSubject {
			subjH = ActorHeightForPreset(subject.BodyPreset)
		}
		behindDist := math.Min(6.4, math.Max(3.6, subjH/(0.46*2.0*tanHalfFOV)))
		camAlong := minAlong - behindDist
		lookAlong := (minAlong+maxAlong)*0.5 + 1.4
		pos := Vec3{round3(dirX*camAlong + rightX*avgLat), round3(math.Max(2.05, subjH*1.28)), round3(dirZ*camAlong + rightZ*avgLat)}
		tgt := Vec3{round3(dirX*lookAlong + rightX*avgLat), round3(subjH * 0.62), round3(dirZ*lookAlong + rightZ*avgLat)}
		return pos, tgt, 0
	}
	if shot.Angle == "low_side_track" || (shot.Angle == "eye_level" && shot.CameraMove == "low_side_track") {
		dirX, dirZ := actorTravelDirXZ(subject, hasSubject)
		rightX, rightZ := -dirZ, dirX
		minAlong, maxAlong, avgLat := packBounds(dirX, dirZ, rightX, rightZ)
		midAlong := (minAlong + maxAlong) * 0.5
		packSpan := math.Max(0, maxAlong-minAlong)
		subjH := DefaultActorHeight
		if hasSubject {
			subjH = ActorHeightForPreset(subject.BodyPreset)
		}
		heightDist := subjH / (0.38 * 2.0 * tanHalfFOV)
		spanDist := (packSpan * 0.62) / math.Max(0.32, tanHalfFOV*(16.0/9.0))
		sideDist := math.Min(7.8, math.Max(4.8, math.Max(heightDist, spanDist)))
		pos := Vec3{round3(dirX*midAlong + rightX*(avgLat+sideDist)), 0.78, round3(dirZ*midAlong + rightZ*(avgLat+sideDist))}
		tgt := Vec3{round3(dirX*midAlong + rightX*avgLat), round3(subjH * 0.58), round3(dirZ*midAlong + rightZ*avgLat)}
		return pos, tgt, 0
	}

	// Place camera in front of the subject's facing direction by default.
	azRad := subjectYawDeg * math.Pi / 180.0
	dirX := math.Sin(azRad)
	dirZ := math.Cos(azRad)
	elevDeg := 2.0
	switch shot.Angle {
	case "low_angle":
		elevDeg = -14.0
	case "high_angle":
		elevDeg = 24.0
	case "bird_eye":
		elevDeg = 68.0
	case "dutch":
		roll = 12.0
	}
	elevRad := elevDeg * math.Pi / 180.0
	horiz := distance * math.Cos(elevRad)
	vert := distance * math.Sin(elevRad)
	posY := target[1] + vert
	if posY < 0.35 {
		posY = 0.35
	}
	pos := Vec3{
		round3(target[0] + dirX*horiz),
		round3(posY),
		round3(target[2] + dirZ*horiz),
	}
	return pos, target, roll
}

func inspectCompiledFraming(spec DirectorStageSpec, activeShot DirectorShot, cast []CompiledCastMember, shot CompiledShot) []CompiledWarning {
	var warnings []CompiledWarning
	if len(cast) == 0 {
		warnings = append(warnings, CompiledWarning{
			Code:     "empty_cast",
			Severity: "info",
			Message:  "当前片场还没有演员站位，可用 director.cast.block 添加角色。",
		})
		return warnings
	}
	cam := shot.StartCam
	for _, actor := range cast {
		d := math.Sqrt(
			math.Pow(actor.Position[0]-cam.Position[0], 2) +
				math.Pow(actor.Position[1]+actor.HeightM*0.6-cam.Position[1], 2) +
				math.Pow(actor.Position[2]-cam.Position[2], 2),
		)
		if d < 0.55 {
			warnings = append(warnings, CompiledWarning{
				Code:     "camera_too_close",
				Severity: "warning",
				ActorID:  actor.ID,
				Message:  fmt.Sprintf("机位距离 %s 过近（%.2fm），可能发生镜头穿模或裁切。", actor.Name, d),
			})
		}
	}

	subject, hasSubject := findCastMember(spec.Cast, activeShot.SubjectID)
	if !hasSubject && len(spec.Cast) > 0 {
		subject = spec.Cast[0]
		hasSubject = true
	}
	if hasSubject {
		rx := subject.Position[0] - cam.Position[0]
		rz := subject.Position[2] - cam.Position[2]
		rayLen := math.Hypot(rx, rz)
		if rayLen > 0.3 {
			ux, uz := rx/rayLen, rz/rayLen
			minPerp := 0.42
			minAng := 7.5
			if activeShot.Angle == "over_shoulder" {
				minPerp = 0.24
				minAng = 4.5
			}
			for _, actor := range cast {
				if actor.ID == subject.ID {
					continue
				}
				ax := actor.Position[0] - cam.Position[0]
				az := actor.Position[2] - cam.Position[2]
				proj := ax*ux + az*uz
				if proj <= 0.25 || proj >= rayLen-0.35 {
					continue
				}
				perpDist := math.Abs(ax*uz - az*ux)
				angDeg := math.Atan2(perpDist, proj) * 180.0 / math.Pi
				if perpDist < minPerp || angDeg < minAng {
					warnings = append(warnings, CompiledWarning{
						Code:     "foreground_occlusion",
						Severity: "warning",
						ActorID:  actor.ID,
						Message:  fmt.Sprintf("前景角色 %s 可能遮挡主体 %s，建议微调站位或换用更广焦段", actor.Name, subject.Name),
					})
				}
			}
		}
	}

	if activeShot.Angle == "over_shoulder" && strings.TrimSpace(activeShot.OverShoulderActorID) == "" && len(cast) >= 2 {
		warnings = append(warnings, CompiledWarning{
			Code:     "missing_over_shoulder_actor",
			Severity: "info",
			Message:  "过肩镜头未指定前景遮挡角色 overShoulderActorId，已按默认正面构图解算。",
		})
	}
	warnings = append(warnings, inspectShotHeadCropWarnings(activeShot, shot, cast, 0)...)
	return warnings
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }
func round3(v float64) float64 { return math.Round(v*1000) / 1000 }
