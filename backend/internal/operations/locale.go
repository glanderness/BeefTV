package operations

import (
	"strings"

	"infinite-canvas/backend/internal/beeftv"
)

func isEnglishContext(ctx *Context) bool {
	if ctx == nil || ctx.Context == nil {
		return false
	}
	return beeftv.LocaleFromContext(ctx.Context) == "en"
}

func contextLocale(ctx *Context) string {
	if isEnglishContext(ctx) {
		return "en"
	}
	return ""
}

// localizePromptWarningEN provides English messages for prompt precheck warnings
// when the request locale is "en" while keeping Chinese defaults unchanged.
func localizePromptWarningEN(code, msg, hint string) (string, string) {
	switch code {
	case "video_duration_out_of_range":
		return "Requested duration is not supported by the selected video model.", "Choose one of the durations listed in model_catalog."
	case "video_duration_exceeded":
		return "Requested duration exceeds the video model's maximum duration.", "Shorten seconds or split into multiple shots."
	case "video_duration_below_min":
		return "Requested duration is below the video model's minimum duration.", "Increase seconds to meet the model minimum."
	case "video_ref_images_exceeded":
		return "Connected reference images exceed this video model's limit.", "Reduce connected reference images to fit the model limit."
	case "video_ref_videos_exceeded":
		return "Connected reference videos exceed this video model's limit.", "Reduce connected reference videos to fit the model limit."
	case "video_ref_audios_exceeded":
		return "Connected reference audios exceed this video model's limit.", "Reduce connected reference audios to fit the model limit."
	case "image_ref_limit_exceeded":
		return "Connected reference images exceed this image model's limit.", "Reduce connected reference images to fit the model limit."
	case "seedream50_transparent_requires_alpha":
		return "Seedream 5.0 preserves transparency only when given an alpha-channel source image.", "Use Seedream 5.5 for native transparent output, or attach an alpha source image."
	case "seed_audio_forbidden_voice_field":
		return "Seed Audio 1.5 does not accept audioVoice; voice identity comes from prompt and reference audio.", "Remove audioVoice and control voice with prompt + @audio refs."
	case "seed_audio_mixed_image_audio_refs":
		return "Seed Audio 1.5 does not support mixing image and audio references.", "Keep only one reference modality connected."
	case "prompt_unwired_node_mention":
		return "Prompt references a canvas node that is not connected.", "Connect the mentioned node with canvas.edges.create (or referenceNodeIds) before submitting."
	case "image_missing_reference_connection":
		return "Prompt asks to reference an existing image, but no reference image is connected (would fall back to text-to-image).", "Connect the source image node with canvas.edges.create (or referenceNodeIds) and mention @[node:<id>] as needed."
	case "seedance_decimal_timestamp":
		return "Seedance does not support decimal-second timestamps in prompts.", "Use integer-second ranges (Seedance 2.5) or shot numbers like Shot 1 / Shot 2 (Seedance 2.0)."
	case "seedance20_timestamp_unstable":
		return "Seedance 2.0 series is unstable with integer-second timestamps (cuts/props may drift).", "Describe cuts by Shot 1 / Shot 2, or switch to Seedance 2.5 for integer-second timing."
	case "wan3_invalid_time_range":
		return "Invalid Wan 3.0 shot time range (end must be greater than start).", "Ensure each shot's end second is strictly greater than its start second."
	case "wan3_non_contiguous_timeline":
		return "Wan 3.0 shot time ranges are not contiguous.", "Arrange integer-second ranges end-to-end (e.g. 0-3s, 3-6s)."
	case "wan3_missing_no_bgm":
		return "Wan 3.0 may add background music automatically unless explicitly constrained.", "If you want no music, state \"no background music (no BGM), ambient sound and foley only\"."
	case "video_dialogue_audio_disabled":
		return "Prompt contains spoken dialogue while native audio is disabled on this video node.", "Set generateAudio=\"true\" (if supported) or remove dialogue for post-dubbing."
	case "bible_video_model_drift":
		return "Video node model differs from the creative bible's locked primary video model.", "Keep one primary video model across main shots for consistency, or proceed if intentional."
	case "bible_chained_video_ref":
		return "Creative bible has firstHandAnchorsOnly enabled, but this image node references a video or extracted frame.", "Connect a first-hand anchor image node instead to prevent face drift."
	default:
		if strings.TrimSpace(msg) != "" {
			return msg, hint
		}
		return msg, hint
	}
}
