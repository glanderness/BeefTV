package director

import (
	"fmt"
	"html"
	"math"
	"strings"
)

var svgColorHex = map[string]string{
	"red":     "#ef4444",
	"blue":    "#3b82f6",
	"amber":   "#f59e0b",
	"emerald": "#10b981",
	"violet":  "#8b5cf6",
	"slate":   "#64748b",
}

// RenderTopDownInspectSVG renders a deterministic top-down blocking diagram when no live frontend viewport is attached.
func RenderTopDownInspectSVG(compiled CompiledStage) string {
	const (
		width  = 640.0
		height = 640.0
		scale  = 42.0 // pixels per meter
		cx     = width * 0.5
		cy     = height * 0.52
	)
	toX := func(x float64) float64 { return cx + x*scale }
	toY := func(z float64) float64 { return cy + z*scale }

	var b strings.Builder
	b.WriteString(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640" viewBox="0 0 640 640">`)
	b.WriteString(`<rect width="640" height="640" fill="#0f172a"/>`)

	// Metric grid (1m spacing)
	for m := -7; m <= 7; m++ {
		gx := cx + float64(m)*scale
		gy := cy + float64(m)*scale
		stroke := "#1e293b"
		if m == 0 {
			stroke = "#334155"
		}
		b.WriteString(fmt.Sprintf(`<line x1="%.1f" y1="56" x2="%.1f" y2="620" stroke="%s" stroke-width="1"/>`, gx, gx, stroke))
		b.WriteString(fmt.Sprintf(`<line x1="20" y1="%.1f" x2="620" y2="%.1f" stroke="%s" stroke-width="1"/>`, gy, gy, stroke))
	}

	// Props footprint
	for _, prop := range compiled.Spec.Props {
		pw := math.Max(10, prop.Scale[0]*scale)
		pd := math.Max(10, prop.Scale[2]*scale)
		px := toX(prop.Position[0]) - pw*0.5
		py := toY(prop.Position[2]) - pd*0.5
		b.WriteString(fmt.Sprintf(`<rect x="%.1f" y="%.1f" width="%.1f" height="%.1f" rx="4" fill="#334155" fill-opacity="0.55" stroke="#64748b" stroke-width="1"/>`, px, py, pw, pd))
		b.WriteString(fmt.Sprintf(`<text x="%.1f" y="%.1f" fill="#94a3b8" font-size="10" text-anchor="middle">%s</text>`, toX(prop.Position[0]), toY(prop.Position[2])+3, html.EscapeString(prop.Name)))
	}

	// Camera frustum (start -> end)
	cam := compiled.ActiveShot.StartCam
	camEnd := compiled.ActiveShot.EndCam
	camX, camY := toX(cam.Position[0]), toY(cam.Position[2])
	tgtX, tgtY := toX(cam.Target[0]), toY(cam.Target[2])
	dx, dy := tgtX-camX, tgtY-camY
	dist := math.Hypot(dx, dy)
	if dist < 20 {
		dist = 40
	}
	ang := math.Atan2(dy, dx)
	halfFOV := (compiled.ActiveShot.FOVDeg * 0.5) * math.Pi / 180.0
	coneLen := math.Min(dist+60, 260)
	lx := camX + math.Cos(ang-halfFOV)*coneLen
	ly := camY + math.Sin(ang-halfFOV)*coneLen
	rx := camX + math.Cos(ang+halfFOV)*coneLen
	ry := camY + math.Sin(ang+halfFOV)*coneLen
	b.WriteString(fmt.Sprintf(`<polygon points="%.1f,%.1f %.1f,%.1f %.1f,%.1f" fill="#38bdf8" fill-opacity="0.14" stroke="#38bdf8" stroke-opacity="0.45" stroke-width="1"/>`, camX, camY, lx, ly, rx, ry))

	// Camera motion line
	endX, endY := toX(camEnd.Position[0]), toY(camEnd.Position[2])
	if math.Hypot(endX-camX, endY-camY) > 4 {
		b.WriteString(fmt.Sprintf(`<line x1="%.1f" y1="%.1f" x2="%.1f" y2="%.1f" stroke="#38bdf8" stroke-width="2" stroke-dasharray="5 4"/>`, camX, camY, endX, endY))
		b.WriteString(fmt.Sprintf(`<circle cx="%.1f" cy="%.1f" r="5" fill="none" stroke="#38bdf8" stroke-width="2"/>`, endX, endY))
	}
	b.WriteString(fmt.Sprintf(`<circle cx="%.1f" cy="%.1f" r="7" fill="#0ea5e9" stroke="#e0f2fe" stroke-width="2"/>`, camX, camY))
	b.WriteString(fmt.Sprintf(`<text x="%.1f" y="%.1f" fill="#e0f2fe" font-size="11" font-weight="600">机位</text>`, camX+10, camY+4))

	// Cast blocking + facing arrows + move trails
	for _, actor := range compiled.Cast {
		ax, ay := toX(actor.Position[0]), toY(actor.Position[2])
		hex := svgColorHex[actor.ColorTag]
		if hex == "" {
			hex = "#ef4444"
		}
		if actor.MoveTo != nil {
			mx, my := toX(actor.MoveTo.Position[0]), toY(actor.MoveTo.Position[2])
			b.WriteString(fmt.Sprintf(`<line x1="%.1f" y1="%.1f" x2="%.1f" y2="%.1f" stroke="%s" stroke-width="2" stroke-dasharray="4 4"/>`, ax, ay, mx, my, hex))
			b.WriteString(fmt.Sprintf(`<circle cx="%.1f" cy="%.1f" r="6" fill="none" stroke="%s" stroke-width="2"/>`, mx, my, hex))
		}
		yawRad := actor.YawDeg * math.Pi / 180.0
		fx := ax + math.Sin(yawRad)*22
		fy := ay + math.Cos(yawRad)*22
		b.WriteString(fmt.Sprintf(`<line x1="%.1f" y1="%.1f" x2="%.1f" y2="%.1f" stroke="%s" stroke-width="3" stroke-linecap="round"/>`, ax, ay, fx, fy, hex))
		b.WriteString(fmt.Sprintf(`<circle cx="%.1f" cy="%.1f" r="10" fill="%s" stroke="#f8fafc" stroke-width="2"/>`, ax, ay, hex))
		b.WriteString(fmt.Sprintf(`<text x="%.1f" y="%.1f" fill="#f8fafc" font-size="11" font-weight="600" text-anchor="middle">%s</text>`, ax, ay-15, html.EscapeString(actor.Name)))
	}

	// Header banner
	header := fmt.Sprintf("%s · %s (%.1fs · %.0fmm)", compiled.Spec.Title, compiled.ActiveShot.Name, compiled.ActiveShot.DurationSec, compiled.Spec.ActiveShot().FocalLengthMm)
	b.WriteString(`<rect x="0" y="0" width="640" height="44" fill="#020617" fill-opacity="0.88"/>`)
	b.WriteString(fmt.Sprintf(`<text x="16" y="27" fill="#f8fafc" font-size="14" font-weight="600">%s</text>`, html.EscapeString(header)))
	b.WriteString(`</svg>`)
	return b.String()
}
