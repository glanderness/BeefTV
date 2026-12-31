package pricing

import (
	"testing"
)

func TestQuoteSimpleSupportsOnlyFlatBYOKRates(t *testing.T) {
	if got := QuoteSimple(nil, Target{Kind: "video"}); got.Amount != nil || got.Label != "" || got.Basis != "自带 Key 的渠道暂无价格，按该渠道实际计费" {
		t.Fatalf("nil table = %+v", got)
	}
	perReq := 0.25
	img := QuoteSimple(&Table{Mode: "per_request", PerRequest: &perReq}, Target{Kind: "image", Count: 3})
	if img.Amount == nil || *img.Amount != 0.75 || img.Label != "预计 ¥0.75" || img.Basis != "¥0.25/张 × 3 张" {
		t.Fatalf("flat image = %+v", img)
	}
	vid := QuoteSimple(&Table{Mode: "per_request", PerSecond: map[string]float64{"720p": 0.5}}, Target{Kind: "video", Resolution: "720", Seconds: 4, Count: 2})
	if vid.Amount == nil || *vid.Amount != 4 || vid.Label != "预计 ¥4" || vid.Basis != "每个 720p ¥0.5/秒 × 4 秒，共 2 个" {
		t.Fatalf("flat video = %+v", vid)
	}
	missingSec := QuoteSimple(&Table{Mode: "per_request", PerSecond: map[string]float64{"720p": 0.5}}, Target{Kind: "video", Resolution: "720p"})
	if missingSec.Amount != nil || missingSec.Label != "" {
		t.Fatalf("video without seconds = %+v", missingSec)
	}
	minuteRate := 1.0
	audio := QuoteSimple(&Table{Mode: "per_request", Unit: "minute", PerRequest: &minuteRate}, Target{Kind: "audio", Seconds: 30})
	if audio.Amount != nil || audio.Label != "" {
		t.Fatalf("complex minute pricing must stay server-only: %+v", audio)
	}
	refPrice := 0.5
	paidRef := QuoteSimple(&Table{Mode: "per_request", PerRequest: &perReq, ReferenceImage: &refPrice, FreeReferenceImages: 1}, Target{Kind: "image", ReferenceImages: 2})
	if paidRef.Amount != nil || paidRef.Label != "" {
		t.Fatalf("table with paid reference images above free allowance must stay unquoted: %+v", paidRef)
	}
	freeRef := QuoteSimple(&Table{Mode: "per_request", PerRequest: &perReq, ReferenceImage: &refPrice, FreeReferenceImages: 2}, Target{Kind: "image", ReferenceImages: 1})
	if freeRef.Amount == nil || *freeRef.Amount != 0.25 {
		t.Fatalf("reference images within free allowance should stay priced: %+v", freeRef)
	}
	missingRes := QuoteSimple(&Table{Mode: "per_request", PerRequest: &perReq, PerSecond: map[string]float64{"720p": 0.5}}, Target{Kind: "video", Resolution: "1080p", Seconds: 4})
	if missingRes.Amount != nil || missingRes.Label != "" {
		t.Fatalf("missing per-second resolution must not fall back to PerRequest: %+v", missingRes)
	}
}

func TestSummarizeCoversAllFourStates(t *testing.T) {
	exactAmt := 0.35
	approxAmt := 4.968
	exact := Estimate{Amount: &exactAmt, Label: "预计 ¥0.35"}
	approx := Estimate{Amount: &approxAmt, Approx: true, Label: "约 ¥4.97"}
	missing := Unknown("暂无价格")
	variable := Estimate{Variable: true, Label: "¥20/百万 Token", Basis: "按实际音频 Token 结算", Text: "按实际音频 Token 结算"}
	offline := Unavailable("暂未显示报价", "暂时没拉到价格，仍可直接提交（按官方当前价格扣费）；想先确认价格可稍后再试")

	cases := []struct {
		name  string
		items []Estimate
		want  string
	}{
		{"exact", []Estimate{exact}, "预计费用：¥0.35"},
		{"approx+exact", []Estimate{approx, exact}, "预计费用：约 ¥5.32"},
		{"only unknown", []Estimate{missing}, "预计费用：暂无价格，按所选渠道实际计费"},
		{"only variable", []Estimate{variable}, "预计费用：按实际用量结算（详见各项单价说明）"},
		{"only unavailable", []Estimate{offline}, "预计费用：暂时没拉到价格，仍可直接提交（按官方当前价格扣费）"},
		{"variable+unavailable", []Estimate{variable, offline}, "预计费用：1 项按实际用量结算、1 项暂未显示报价"},
		{"priced+unavailable", []Estimate{exact, offline}, "预计费用：已知部分¥0.35，另有 1 项暂未显示报价"},
		{"priced+variable+unavailable+unknown", []Estimate{exact, variable, offline, missing}, "预计费用：已知部分¥0.35，另有 1 项按实际用量结算、1 项暂未显示报价、1 项暂无价格"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := Summarize(tc.items); got.Text != tc.want {
				t.Fatalf("got %q, want %q", got.Text, tc.want)
			}
		})
	}
}
