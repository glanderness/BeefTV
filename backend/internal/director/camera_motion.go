package director

import (
	"math"
	"strings"
)

func sampleMove(move string, basePos, baseTarget Vec3, baseFOV, roll, tNorm, tSec float64) CameraSample {
	ease := tNorm * tNorm * (3.0 - 2.0*tNorm)
	dx := basePos[0] - baseTarget[0]
	dy := basePos[1] - baseTarget[1]
	dz := basePos[2] - baseTarget[2]
	dist := math.Sqrt(dx*dx + dy*dy + dz*dz)
	if dist < 0.2 {
		dist = 0.2
	}
	ux, uy, uz := dx/dist, dy/dist, dz/dist
	// Camera right vector on XZ plane.
	rx, rz := uz, -ux
	rLen := math.Hypot(rx, rz)
	if rLen > 1e-4 {
		rx /= rLen
		rz /= rLen
	} else {
		rx, rz = 1, 0
	}

	pos := basePos
	target := baseTarget
	fov := baseFOV

	switch move {
	case "dolly_in":
		shift := dist * 0.36 * ease
		pos = Vec3{basePos[0] - ux*shift, math.Max(0.35, basePos[1]-uy*shift), basePos[2] - uz*shift}
	case "dolly_out":
		shift := dist * 0.42 * ease
		pos = Vec3{basePos[0] + ux*shift, basePos[1] + uy*shift, basePos[2] + uz*shift}
	case "push_to_closeup":
		shift := dist * 0.55 * ease
		pos = Vec3{basePos[0] - ux*shift, math.Max(0.4, basePos[1]-uy*shift+0.12*ease), basePos[2] - uz*shift}
	case "truck_left":
		lat := math.Max(1.0, dist*0.45) * (ease - 0.5)
		pos = Vec3{basePos[0] - rx*lat, basePos[1], basePos[2] - rz*lat}
		target = Vec3{baseTarget[0] - rx*lat*0.35, baseTarget[1], baseTarget[2] - rz*lat*0.35}
	case "truck_right":
		lat := math.Max(1.0, dist*0.45) * (ease - 0.5)
		pos = Vec3{basePos[0] + rx*lat, basePos[1], basePos[2] + rz*lat}
		target = Vec3{baseTarget[0] + rx*lat*0.35, baseTarget[1], baseTarget[2] + rz*lat*0.35}
	case "orbit_left", "orbit_right", "orbit_180", "orbit_360":
		sweepDeg := 45.0
		if move == "orbit_left" {
			sweepDeg = -45.0
		} else if move == "orbit_180" {
			sweepDeg = 180.0
		} else if move == "orbit_360" {
			sweepDeg = 360.0
		}
		theta := (sweepDeg * ease) * math.Pi / 180.0
		cosT, sinT := math.Cos(theta), math.Sin(theta)
		pos = Vec3{
			baseTarget[0] + dx*cosT - dz*sinT,
			basePos[1],
			baseTarget[2] + dx*sinT + dz*cosT,
		}
	case "dolly_zoom":
		// Optical Hitchcock Vertigo: dolly back 1.0x -> 1.9x while narrowing FOV so dist * tan(fov/2) stays invariant.
		scale := 1.0 + 0.9*ease
		pos = Vec3{
			baseTarget[0] + dx*scale,
			math.Max(0.35, baseTarget[1]+dy*scale),
			baseTarget[2] + dz*scale,
		}
		tanHalf := math.Tan((baseFOV * math.Pi / 180.0) * 0.5)
		fov = clampFloat(2.0*math.Atan(tanHalf/scale)*180.0/math.Pi, 15.0, 100.0)
	case "whip_pan":
		// Immediate fast swish from -28 deg off-axis settling cleanly onto target by t=0.34
		// with zero dead empty-void hold and zero roll wobble (video-diffusion safe).
		var sweepT float64
		if tNorm >= 0.34 {
			sweepT = 1
		} else {
			u := tNorm / 0.34
			inv := 1.0 - u
			sweepT = 1.0 - inv*inv*inv
		}
		yawOff := (-28.0 * (1.0 - sweepT)) * math.Pi / 180.0
		cosY, sinY := math.Cos(yawOff), math.Sin(yawOff)
		lookX, lookZ := -dx, -dz
		target = Vec3{
			basePos[0] + lookX*cosY - lookZ*sinY,
			baseTarget[1],
			basePos[2] + lookX*sinY + lookZ*cosY,
		}
	case "fpv_dive":
		// Sweeping elevated swoop down into a close dynamic angle.
		// Strictly upright (roll=0) at start and end so video-diffusion hero frames never capsize;
		// subtle <=3.5 deg mid-arc bank only.
		elevDrop := math.Pow(1.0-ease, 1.5)
		distScale := 1.75*(1.0-ease) + 0.58*ease
		latCurve := math.Sin(ease*math.Pi) * math.Max(0.7, dist*0.26)
		pos = Vec3{
			baseTarget[0] + dx*distScale + rx*latCurve,
			math.Max(0.4, basePos[1]+3.4*elevDrop-0.25*ease),
			baseTarget[2] + dz*distScale + rz*latCurve,
		}
		roll += 3.5 * math.Sin(ease*math.Pi)
	case "crane_up":
		pos = Vec3{basePos[0] + ux*0.35*ease, basePos[1] + 1.35*ease, basePos[2] + uz*0.35*ease}
	case "crane_down":
		pos = Vec3{basePos[0] - ux*0.25*ease, math.Max(0.45, basePos[1]+0.9*(1.0-ease)-0.3*ease), basePos[2] - uz*0.25*ease}
	case "handheld":
		wobbleX := math.Sin(tSec*3.1) * 0.04
		wobbleY := math.Cos(tSec*4.3) * 0.03
		pos = Vec3{basePos[0] + wobbleX, math.Max(0.35, basePos[1]+wobbleY), basePos[2]}
		target = Vec3{baseTarget[0] + wobbleX*0.3, baseTarget[1] + wobbleY*0.3, baseTarget[2]}
	}

	pos = Vec3{round3(pos[0]), round3(pos[1]), round3(pos[2])}
	target = Vec3{round3(target[0]), round3(target[1]), round3(target[2])}
	return CameraSample{
		TimeSec:  tSec,
		Position: pos,
		Target:   target,
		FOVDeg:   round2(fov),
		RollDeg:  round2(roll),
	}
}

func applyKeyframeEasing(easing string, t float64) float64 {
	t = clampFloat(t, 0, 1)
	switch easing {
	case "linear":
		return t
	case "ease_in":
		return t * t
	case "ease_out":
		return 1.0 - (1.0-t)*(1.0-t)
	case "snap":
		t4 := t * t * t * t
		v := 1.0 - t
		v4 := v * v * v * v
		if t4+v4 == 0 {
			return t
		}
		return t4 / (t4 + v4)
	default:
		return t * t * (3.0 - 2.0*t)
	}
}

func sampleCameraKeyframes(kfs []CameraKeyframe, tSec, fallbackFOV float64) CameraSample {
	if len(kfs) == 0 {
		return CameraSample{TimeSec: tSec, FOVDeg: fallbackFOV}
	}
	if tSec <= kfs[0].TimeSec {
		fov := kfs[0].FOVDeg
		if fov <= 0 {
			fov = fallbackFOV
		}
		return CameraSample{
			TimeSec:  tSec,
			Position: Vec3{round3(kfs[0].Position[0]), round3(kfs[0].Position[1]), round3(kfs[0].Position[2])},
			Target:   Vec3{round3(kfs[0].Target[0]), round3(kfs[0].Target[1]), round3(kfs[0].Target[2])},
			FOVDeg:   round2(fov),
			RollDeg:  round2(kfs[0].RollDeg),
		}
	}
	last := kfs[len(kfs)-1]
	if tSec >= last.TimeSec {
		fov := last.FOVDeg
		if fov <= 0 {
			fov = fallbackFOV
		}
		return CameraSample{
			TimeSec:  tSec,
			Position: Vec3{round3(last.Position[0]), round3(last.Position[1]), round3(last.Position[2])},
			Target:   Vec3{round3(last.Target[0]), round3(last.Target[1]), round3(last.Target[2])},
			FOVDeg:   round2(fov),
			RollDeg:  round2(last.RollDeg),
		}
	}
	for i := 0; i < len(kfs)-1; i++ {
		a, b := kfs[i], kfs[i+1]
		if tSec <= b.TimeSec {
			span := b.TimeSec - a.TimeSec
			u := 0.0
			if span > 1e-6 {
				u = applyKeyframeEasing(b.Easing, (tSec-a.TimeSec)/span)
			}
			aFOV, bFOV := a.FOVDeg, b.FOVDeg
			if aFOV <= 0 {
				aFOV = fallbackFOV
			}
			if bFOV <= 0 {
				bFOV = fallbackFOV
			}
			return CameraSample{
				TimeSec: tSec,
				Position: Vec3{
					round3(a.Position[0] + (b.Position[0]-a.Position[0])*u),
					round3(math.Max(0.15, a.Position[1]+(b.Position[1]-a.Position[1])*u)),
					round3(a.Position[2] + (b.Position[2]-a.Position[2])*u),
				},
				Target: Vec3{
					round3(a.Target[0] + (b.Target[0]-a.Target[0])*u),
					round3(a.Target[1] + (b.Target[1]-a.Target[1])*u),
					round3(a.Target[2] + (b.Target[2]-a.Target[2])*u),
				},
				FOVDeg:  round2(aFOV + (bFOV-aFOV)*u),
				RollDeg: round2(a.RollDeg + (b.RollDeg-a.RollDeg)*u),
			}
		}
	}
	return CameraSample{TimeSec: tSec, Position: last.Position, Target: last.Target, FOVDeg: round2(fallbackFOV), RollDeg: round2(last.RollDeg)}
}

// computeVerticalFramingEnvelope applies Unity Cinemachine GroupComposer HorizontalAndVertical
// framing math across a shot's motion window so jumping/elevated actors are never head-cropped.
func computeVerticalFramingEnvelope(
	cast []CastMember,
	subject CastMember,
	useGroup bool,
	timeOffsetSec, durationSec, baseTargetY, baseDist, fovDeg float64,
) (float64, float64) {
	actors := cast
	if !useGroup {
		actors = []CastMember{subject}
	}
	if len(actors) == 0 {
		return baseTargetY, baseDist
	}
	startMaxTop := math.Inf(-1)
	minY, maxTop := math.Inf(1), math.Inf(-1)
	samplePt := func(a CastMember, h, t float64) {
		pt := SampleActorAtTime(a, t)
		if pt[1] < minY {
			minY = pt[1]
		}
		if pt[1]+h > maxTop {
			maxTop = pt[1] + h
		}
	}
	endSec := timeOffsetSec + durationSec
	for _, a := range actors {
		h := ActorHeightForPreset(a.BodyPreset)
		p0 := SampleActorAtTime(a, timeOffsetSec)
		if p0[1]+h > startMaxTop {
			startMaxTop = p0[1] + h
		}
		for s := 0; s <= 4; s++ {
			samplePt(a, h, timeOffsetSec+(float64(s)/4.0)*durationSec)
		}
		for _, seg := range actorSegments(a) {
			midT := (seg.StartSec + seg.EndSec) * 0.5
			if midT >= timeOffsetSec && midT <= endSec {
				samplePt(a, h, midT)
			}
		}
	}
	// Only expand framing when actors actually elevate/jump during the shot.
	if maxTop <= startMaxTop+0.15 {
		return baseTargetY, baseDist
	}
	hBox := maxTop - minY
	tanHalfV := math.Tan((fovDeg * math.Pi / 180.0) * 0.5)
	if tanHalfV < 0.12 {
		tanHalfV = 0.12
	}
	// Cinemachine GroupComposer: D = (hBox / S) / (2 * tan(fovV/2)), S = 0.78 (22% headroom margin).
	distV := (hBox / 0.78) / (2.0 * tanHalfV)
	outDist := math.Max(baseDist, round3(distV))
	outTargetY := math.Max(baseTargetY, round3(minY+hBox*0.54))
	return outTargetY, outDist
}

// preserveAxisHalfPlaneYaw applies the classical 180-degree Line-of-Action half-plane constraint
// (He-Cohen-Salesin SIGGRAPH 1996 / Lino & Christie SIGGRAPH 2015) so single-subject cuts stay on
// the same camera side as the preceding shot (3/4 front angle on the preserved half-plane).
func preserveAxisHalfPlaneYaw(subjPos, otherPos Vec3, faceYawDeg float64, prevCamPos Vec3) float64 {
	ax := otherPos[0] - subjPos[0]
	az := otherPos[2] - subjPos[2]
	aLen := math.Hypot(ax, az)
	if aLen < 0.2 {
		return faceYawDeg
	}
	ax /= aLen
	az /= aLen
	// Perpendicular normal to the 2-actor line of action on XZ.
	nx, nz := -az, ax
	midX := (subjPos[0] + otherPos[0]) * 0.5
	midZ := (subjPos[2] + otherPos[2]) * 0.5
	if (prevCamPos[0]-midX)*nx+(prevCamPos[2]-midZ)*nz < 0 {
		nx, nz = -nx, -nz
	}
	faceRad := faceYawDeg * math.Pi / 180.0
	fx, fz := math.Sin(faceRad), math.Cos(faceRad)
	// Classic 3/4 front angle (~38 deg off facing toward the preserved 180-degree half-plane).
	cx := 0.78*fx + 0.62*nx
	cz := 0.78*fz + 0.62*nz
	if cx*nx+cz*nz < 0.25 {
		cx = nx
		cz = nz
	}
	if math.Hypot(cx, cz) < 1e-4 {
		return faceYawDeg
	}
	return round2(math.Atan2(cx, cz) * 180.0 / math.Pi)
}

// headTopNdcY projects an actor's head top into camera normalized vertical screen coordinates.
// Values > 1.0 indicate the actor's head is clipped above the top edge of the frame.
func headTopNdcY(cam CameraSample, headPos Vec3) float64 {
	fx := cam.Target[0] - cam.Position[0]
	fy := cam.Target[1] - cam.Position[1]
	fz := cam.Target[2] - cam.Position[2]
	fLen := math.Sqrt(fx*fx + fy*fy + fz*fz)
	if fLen < 1e-4 {
		return 0
	}
	fx, fy, fz = fx/fLen, fy/fLen, fz/fLen
	// World up (0,1,0) -> camera right = normalize(forward x up), camUp = right x forward.
	rx, rz := -fz, fx
	rLen := math.Hypot(rx, rz)
	if rLen < 1e-4 {
		return 0
	}
	rx, rz = rx/rLen, rz/rLen
	// up = right x forward = (ry*fz - rz*fy, rz*fx - rx*fz, rx*fy - ry*fx) with ry=0.
	ux := -rz * fy
	uy := rz*fx - rx*fz
	uz := rx * fy
	dx := headPos[0] - cam.Position[0]
	dy := headPos[1] - cam.Position[1]
	dz := headPos[2] - cam.Position[2]
	depth := dx*fx + dy*fy + dz*fz
	if depth <= 0.1 {
		return 0
	}
	projX := dx*rx + dz*rz
	projY := dx*ux + dy*uy + dz*uz
	tanHalfV := math.Tan((cam.FOVDeg * math.Pi / 180.0) * 0.5)
	if tanHalfV < 0.05 {
		return 0
	}
	// Ignore off-screen actors outside the 16:9 horizontal frustum.
	if math.Abs(projX/(depth*tanHalfV*(16.0/9.0))) > 1.05 {
		return 0
	}
	return projY / (depth * tanHalfV)
}

func sampleCompiledCamAtTime(shot CompiledShot, localSec float64) CameraSample {
	if len(shot.Samples) == 0 {
		return shot.StartCam
	}
	dur := shot.DurationSec
	if dur <= 0.001 {
		return shot.StartCam
	}
	clamped := clampFloat(localSec, 0, dur)
	idxF := (clamped / dur) * float64(len(shot.Samples)-1)
	lo := int(math.Floor(idxF))
	hi := lo + 1
	if hi >= len(shot.Samples) {
		hi = len(shot.Samples) - 1
	}
	t := idxF - float64(lo)
	a, b := shot.Samples[lo], shot.Samples[hi]
	lerp := func(u, v float64) float64 { return u + (v-u)*t }
	return CameraSample{
		TimeSec:  clamped,
		Position: Vec3{lerp(a.Position[0], b.Position[0]), lerp(a.Position[1], b.Position[1]), lerp(a.Position[2], b.Position[2])},
		Target:   Vec3{lerp(a.Target[0], b.Target[0]), lerp(a.Target[1], b.Target[1]), lerp(a.Target[2], b.Target[2])},
		FOVDeg:   lerp(a.FOVDeg, b.FOVDeg),
		RollDeg:  lerp(a.RollDeg, b.RollDeg),
	}
}

func inspectShotHeadCropWarnings(
	shotSpec DirectorShot,
	compiledShot CompiledShot,
	cast []CompiledCastMember,
	timeOffsetSec float64,
) []CompiledWarning {
	var warnings []CompiledWarning
	if shotSpec.Angle == "bird_eye" || shotSpec.ShotSize == "close_up" || shotSpec.ShotSize == "extreme_close_up" || len(compiledShot.Samples) == 0 {
		return warnings
	}
	targets := cast
	if subjID := strings.TrimSpace(shotSpec.SubjectID); subjID != "" {
		for _, a := range cast {
			if a.ID == subjID {
				targets = []CompiledCastMember{a}
				break
			}
		}
	}
	otsID := strings.TrimSpace(shotSpec.OverShoulderActorID)
	endSec := timeOffsetSec + compiledShot.DurationSec
	for _, actor := range targets {
		if shotSpec.Angle == "over_shoulder" && otsID != "" && actor.ID == otsID {
			continue
		}
		checkTimes := []float64{timeOffsetSec, timeOffsetSec + compiledShot.DurationSec*0.5, endSec}
		for _, seg := range actorSegments(actor.CastMember) {
			midT := (seg.StartSec + seg.EndSec) * 0.5
			if midT > timeOffsetSec && midT < endSec {
				checkTimes = append(checkTimes, midT)
			}
		}
		cropped := false
		for _, absT := range checkTimes {
			p := SampleActorAtTime(actor.CastMember, absT)
			headTop := Vec3{p[0], p[1] + actor.HeightM, p[2]}
			cam := sampleCompiledCamAtTime(compiledShot, absT-timeOffsetSec)
			if headTopNdcY(cam, headTop) > 0.98 {
				cropped = true
				break
			}
		}
		if cropped {
			warnings = append(warnings, CompiledWarning{
				Code:     "subject_head_cropped",
				Severity: "warning",
				ActorID:  actor.ID,
				Message:  "角色「" + actor.Name + "」在动作或起跳时头顶可能超出画面顶部（被切头），建议把镜头拉远一点（调大景别），或把瞄准点（黄色准星）往上抬高一点。",
			})
		}
	}
	return warnings
}

func inspectSequenceContinuity(spec DirectorStageSpec, cast []CompiledCastMember, segments []CompiledSequenceSegment, existing []CompiledWarning) []CompiledWarning {
	var warnings []CompiledWarning
	seenCropped := make(map[string]bool)
	for _, w := range existing {
		if w.Code == "subject_head_cropped" {
			seenCropped[w.ActorID] = true
		}
	}
	for i := 1; i < len(segments); i++ {
		seg := segments[i]
		if sh := spec.FindShot(seg.ShotID); sh != nil {
			for _, w := range inspectShotHeadCropWarnings(*sh, seg.Compiled, cast, seg.StartSec) {
				if !seenCropped[w.ActorID] {
					seenCropped[w.ActorID] = true
					warnings = append(warnings, w)
				}
			}
		}
	}
	if len(spec.Cast) < 2 || len(segments) < 2 {
		return warnings
	}
	for i := 1; i < len(segments); i++ {
		prevSeg := segments[i-1]
		currSeg := segments[i]
		prevShot := spec.FindShot(prevSeg.ShotID)
		currShot := spec.FindShot(currSeg.ShotID)
		if prevShot == nil || currShot == nil {
			continue
		}
		if currShot.CameraMove == "orbit_180" || currShot.CameraMove == "orbit_360" ||
			prevShot.CameraMove == "orbit_180" || prevShot.CameraMove == "orbit_360" ||
			currShot.Angle == "bird_eye" || prevShot.Angle == "bird_eye" {
			continue
		}
		p0 := SampleActorAtTime(spec.Cast[0], currSeg.StartSec)
		p1 := SampleActorAtTime(spec.Cast[1], currSeg.StartSec)
		ax, az := p1[0]-p0[0], p1[2]-p0[2]
		aLen := math.Hypot(ax, az)
		if aLen < 0.25 {
			continue
		}
		nx, nz := -az/aLen, ax/aLen
		midX, midZ := (p0[0]+p1[0])*0.5, (p0[2]+p1[2])*0.5
		prevSide := (prevSeg.Compiled.EndCam.Position[0]-midX)*nx + (prevSeg.Compiled.EndCam.Position[2]-midZ)*nz
		currSide := (currSeg.Compiled.StartCam.Position[0]-midX)*nx + (currSeg.Compiled.StartCam.Position[2]-midZ)*nz
		if prevSide*currSide < -0.25 {
			warnings = append(warnings, CompiledWarning{
				Code:     "axis_180_crossed",
				Severity: "warning",
				Message:  "从「" + prevSeg.Name + "」切到「" + currSeg.Name + "」时相机跨到了两位角色的另一侧（越轴），切镜后画面里人物的左右位置和朝向可能突然反过来，建议把「" + currSeg.Name + "」的相机挪回与「" + prevSeg.Name + "」同一侧（或让助手调整机位）。",
			})
		}
	}
	return warnings
}
