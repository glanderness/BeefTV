import { expect, test } from "bun:test";

import { supportedVideoEditOperations, videoEditModeHelpText } from "@/lib/video-edit-operations";

test("video edit help text uses actual mode names and only mentions supported operations", () => {
    const all = ["text_to_video", "image_to_video", "reference_to_video", "extend", "inpaint", "replace_element", "style_transfer"];
    expect(supportedVideoEditOperations(all).map((item) => item.label)).toEqual(["视频续写", "视频局部修改", "元素替换", "风格迁移"]);
    expect(videoEditModeHelpText({ operations: all, frameRatioAdaptive: true, taskTypeConstraints: true })).toBe(
        "「参考生成」指定首尾帧时比例跟随素材；「视频续写」比例跟随素材；「视频局部修改」「元素替换」「风格迁移」还会跟随原视频时长。需要自由设置比例或时长时，请用「参考生成」。",
    );
    expect(videoEditModeHelpText({ operations: ["text_to_video", "image_to_video", "extend"], frameRatioAdaptive: false, taskTypeConstraints: true })).toBe(
        "「视频续写」比例跟随素材。",
    );
    expect(videoEditModeHelpText({ operations: ["text_to_video", "image_to_video", "reference_to_video", "extend"], frameRatioAdaptive: false, taskTypeConstraints: true })).toBe(
        "「视频续写」比例跟随素材。需要自由设置比例或时长时，请用「参考生成」。",
    );
    expect(videoEditModeHelpText({ operations: ["text_to_video"], frameRatioAdaptive: false, taskTypeConstraints: true })).toBe("");
    expect(videoEditModeHelpText(undefined)).toBe("");
});
