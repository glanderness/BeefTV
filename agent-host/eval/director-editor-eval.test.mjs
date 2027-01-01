import { describe, expect, test } from 'bun:test';
import {
  DIRECTOR_EDITOR_RUBRIC,
  scoreDirectorStoryboard,
  scoreEditorialTimeline,
} from './director-editor-eval.mjs';

describe('director-editor eval rubric & deterministic gates', () => {
  test('rubric covers all 5 decomposed filmmaking/editing axes summing to 1.0 weight', () => {
    expect(DIRECTOR_EDITOR_RUBRIC.axes.length).toBe(5);
    const weightSum = DIRECTOR_EDITOR_RUBRIC.axes.reduce((sum, a) => sum + a.weight, 0);
    expect(Math.abs(weightSum - 1.0)).toBeLessThan(1e-6);
  });

  test('flags monotonous 6s*5 uniform storyboard and xianxia AI-slop cliches', () => {
    const sloppy = scoreDirectorStoryboard({
      shots: [
        { durationSec: 6, angle: 'eye_level' },
        { durationSec: 6, angle: 'eye_level' },
        { durationSec: 6, angle: 'eye_level' },
        { durationSec: 6, angle: 'eye_level' },
        { durationSec: 6, angle: 'eye_level' },
      ],
      promptText: '古寺樱花飘落配红灯笼，两位剑客悬空对掌打出仙侠光波',
    });
    expect(sloppy.passed).toBe(false);
    expect(sloppy.issues).toContain('monotonous_uniform_shot_lengths');
    expect(sloppy.issues).toContain('ai_slop_cliches_detected');
    expect(sloppy.issues).toContain('missing_physical_sound_design');
    expect(sloppy.issues).toContain('flat_camera_angle_variety');
  });

  test('passes varied-cadence cinema storyboard with physical sound cues', () => {
    const cinematic = scoreDirectorStoryboard({
      shots: [
        { durationSec: 5.5, angle: 'eye_level' },
        { durationSec: 3.1, angle: 'over_shoulder' },
        { durationSec: 3.0, angle: 'low_angle' },
        { durationSec: 5.8, angle: 'low_side_track' },
        { durationSec: 4.0, angle: 'over_shoulder' },
      ],
      promptText: '1936 佛山深夜暴雨青砖骑楼，冷蓝雨丝配暖琥珀壁灯，密集雨声、靴底水花与骨肉碰撞拟音，尾声低沉大提琴。',
    });
    expect(cinematic.passed).toBe(true);
    expect(cinematic.shotLengthStdDevSec).toBeGreaterThan(0.8);
  });

  test('rejects blind 30s+30s raw concat without trimming or audio seam welding, passes pro recut', () => {
    const rawConcat = scoreEditorialTimeline({
      timeline: {
        version: 2,
        durationMs: 60000,
        output: { normalizeLoudness: true },
        tracks: [{ id: 'v1', kind: 'video' }],
        clips: [
          { id: 'a1', kind: 'video', trackId: 'v1', nodeId: 'act1', startMs: 0, durationMs: 30000, sourceStartMs: 0 },
          { id: 'a2', kind: 'video', trackId: 'v1', nodeId: 'act2', startMs: 30000, durationMs: 30000, sourceStartMs: 0 },
        ],
      },
      rawSourceDurationsMs: { act1: 30040, act2: 30040 },
    });
    expect(rawConcat.passed).toBe(false);
    expect(rawConcat.issues).toContain('unwelded_audio_seams');
    expect(rawConcat.issues).toContain('blind_raw_concat_without_trimming');

    const proRecut = scoreEditorialTimeline({
      timeline: {
        version: 2,
        durationMs: 41650,
        output: { normalizeLoudness: true },
        tracks: [{ id: 'v1', kind: 'video' }, { id: 'a1', kind: 'audio' }],
        clips: [
          { id: 'c1', kind: 'video', trackId: 'v1', nodeId: 'act1', startMs: 0, durationMs: 5600, sourceStartMs: 0 },
          { id: 'c2', kind: 'video', trackId: 'v1', nodeId: 'act1', startMs: 5600, durationMs: 3150, sourceStartMs: 6000, audioCrossfadeMs: 120 },
          { id: 'c3', kind: 'video', trackId: 'v1', nodeId: 'act1', startMs: 8750, durationMs: 3100, sourceStartMs: 12000, audioCrossfadeMs: 120 },
          { id: 'c4', kind: 'video', trackId: 'v1', nodeId: 'act1', startMs: 11850, durationMs: 9600, sourceStartMs: 18000, audioCrossfadeMs: 120 },
          { id: 'c5', kind: 'video', trackId: 'v1', nodeId: 'act2', startMs: 21450, durationMs: 20200, sourceStartMs: 9800, audioCrossfadeMs: 150 },
          { id: 'rain', kind: 'audio', trackId: 'a1', nodeId: 'act1-audio', startMs: 0, durationMs: 41650, sourceStartMs: 500, loop: true, loopDurationMs: 4000, volume: 0.35 },
        ],
      },
      rawSourceDurationsMs: { act1: 30040, act2: 30040 },
    });
    expect(proRecut.passed).toBe(true);
    expect(proRecut.hasLoopedAmbientBed).toBe(true);
    expect(proRecut.weldedCuts).toBe(4);
    expect(proRecut.trimmedRatio).toBeGreaterThan(0.25);
  });
});
