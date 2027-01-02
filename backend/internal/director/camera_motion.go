package director

import "math"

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
		// Fast rotational swish from -72 deg off-axis snapping cleanly onto target with subtle bank roll.
		var sweepT float64
		if tNorm <= 0.16 {
			sweepT = 0
		} else if tNorm >= 0.68 {
			sweepT = 1
		} else {
			u := (tNorm - 0.16) / 0.52
			u4 := u * u * u * u
			v := 1.0 - u
			v4 := v * v * v * v
			sweepT = u4 / (u4 + v4)
		}
		yawOff := (-72.0 * (1.0 - sweepT)) * math.Pi / 180.0
		cosY, sinY := math.Cos(yawOff), math.Sin(yawOff)
		lookX, lookZ := -dx, -dz
		target = Vec3{
			basePos[0] + lookX*cosY - lookZ*sinY,
			baseTarget[1],
			basePos[2] + lookX*sinY + lookZ*cosY,
		}
		if tNorm > 0.16 && tNorm < 0.68 {
			u := (tNorm - 0.16) / 0.52
			roll += 6.0 * math.Sin(u*math.Pi)
		}
	case "fpv_dive":
		// Sweeping crane-dive from elevated wide standoff down into a close dynamic angle with subtle bank roll.
		elevDrop := math.Pow(1.0-ease, 1.5)
		distScale := 1.75*(1.0-ease) + 0.58*ease
		latCurve := math.Sin(ease*math.Pi) * math.Max(0.7, dist*0.26)
		pos = Vec3{
			baseTarget[0] + dx*distScale + rx*latCurve,
			math.Max(0.4, basePos[1]+3.4*elevDrop-0.25*ease),
			baseTarget[2] + dz*distScale + rz*latCurve,
		}
		roll += -12.0*(1.0-ease) + 9.0*math.Sin(ease*math.Pi)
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
