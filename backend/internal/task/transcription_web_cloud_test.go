package task

import "testing"

func TestClassifyLocalTaskFailureTranscriptionCodes(t *testing.T) {
	cases := []struct {
		msg       string
		wantStage string
		wantCode  string
	}{
		{"音频预处理依赖未安装（需要 ffmpeg）", "prepare", "ffmpeg_unavailable"},
		{"云端转写额度不足（HTTP 402）: insufficient funds", "transcribe", "transcription_quota"},
		{"该视频不含音轨，无法识别语音字幕", "prepare", "no_audio_stream"},
		{"云端转写失败（HTTP 502）: upstream timeout", "transcribe", "transcription_failed"},
	}
	for _, tc := range cases {
		stage, code := classifyLocalTaskFailure("timeline_transcription", "转写失败", tc.msg)
		if stage != tc.wantStage || code != tc.wantCode {
			t.Fatalf("classifyLocalTaskFailure(%q) = (%q, %q), want (%q, %q)", tc.msg, stage, code, tc.wantStage, tc.wantCode)
		}
	}
}
