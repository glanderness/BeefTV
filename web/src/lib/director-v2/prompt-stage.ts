import { normalizeDirectorStageSpec, templatePropsFor } from "./compiler";
import type { CastMember, DirectorShot, DirectorStageSpec, StageConfig } from "./types";

export type QuickPromptPreset = {
    id: string;
    label: string;
    prompt: string;
};

export const DIRECTOR_QUICK_PROMPTS: ReadonlyArray<QuickPromptPreset> = [
    {
        id: "alley-standoff",
        label: "雨夜巷口对峙",
        prompt: "雨夜巷口两人对峙，镜 1 全景推进、镜 2 环绕中景",
    },
    {
        id: "cafe-talk",
        label: "咖啡馆双人聊",
        prompt: "咖啡馆里两人坐着交谈喝咖啡，镜头缓缓推进到中近景",
    },
    {
        id: "rooftop-chase",
        label: "天台追逐跟拍",
        prompt: "天台广场两人奔跑追逐，镜 1 背后跟拍、镜 2 低角度仰拍",
    },
];

function pickTemplate(text: string): { templateId: string; label: string } {
    if (/(咖啡|cafe|餐厅|酒吧|吧台|茶馆)/i.test(text)) return { templateId: "cafe_interior", label: "咖啡馆室内" };
    if (/(客厅|室内|家里|房间|卧室|办公室|living)/i.test(text)) return { templateId: "living_room", label: "室内客厅" };
    if (/(走廊|楼道|通道|长廊|corridor)/i.test(text)) return { templateId: "corridor", label: "纵深走廊" };
    if (/(天台|屋顶|楼顶|广场|rooftop)/i.test(text)) return { templateId: "rooftop_plaza", label: "天台广场" };
    if (/(十字路口|马路|都市|大街|城市|crosswalk)/i.test(text)) return { templateId: "city_crosswalk", label: "都市十字路口" };
    if (/(巷|街|胡同|小巷|alley|street)/i.test(text)) return { templateId: "street_alley", label: "街头巷口" };
    return { templateId: "street_alley", label: "街头巷口" };
}

function pickLightingMood(text: string): string {
    if (/(雨夜|黑夜|夜晚|深夜|霓虹|夜色|night|neon)/i.test(text)) return "night";
    if (/(黄昏|日落|夕阳|傍晚|golden|sunset)/i.test(text)) return "golden_hour";
    if (/(阴天|雾|冷调|肃杀|悬疑)/i.test(text)) return "overcast";
    if (/(棚拍|产品|商品|白底|studio)/i.test(text)) return "studio";
    return "daylight";
}

function detectCast(text: string): { cast: CastMember[]; castLabel: string } {
    const isChase = /(追逐|追跑|奔跑|狂奔|逃跑|追杀|chase|run)/i.test(text);
    const isCafeOrSit = /(坐|咖啡|聊天|交谈|谈话|吃饭|对坐|sit|talk|cafe)/i.test(text);
    const isStandoff = /(对峙|争执|争吵|冲突|打斗|格斗|拔枪|决斗|standoff|fight|argue)/i.test(text);
    const isSolo = /(一人|单人|独自|主角独自|女生独自|男生独自|solo|alone)/i.test(text) && !/(两人|两个人|双人|对手|对面)/i.test(text);
    const isLookBack = /(回头|回眸|转身看)/i.test(text);
    const isWave = /(挥手|招手|打招呼|告别)/i.test(text);
    const isWalk = /(散步|行走|走过|漫步|walk)/i.test(text);

    if (isSolo) {
        const pose = isChase ? "run" : isLookBack ? "look_back" : isWave ? "wave" : isCafeOrSit ? "sit" : isWalk ? "walk" : "stand";
        const actor: CastMember = {
            id: "actor-1",
            name: "主角",
            colorTag: "blue",
            bodyPreset: /(女|少女|小姐|她)/i.test(text) ? "standard_female" : "standard_male",
            position: [0, 0, isChase || isWalk ? 1.8 : 0.4],
            facing: isLookBack ? "back" : "camera",
            pose,
            ...(isChase || isWalk
                ? {
                      moveTo: {
                          position: [0, 0, -1.6],
                          startSec: 0,
                          endSec: 4,
                          style: isChase ? "run" : "walk",
                      },
                  }
                : {}),
        };
        return { cast: [actor], castLabel: `1 位角色（${pose === "run" ? "奔跑" : pose === "look_back" ? "回头" : pose === "wave" ? "挥手" : pose === "sit" ? "坐姿" : pose === "walk" ? "行走" : "站立"}）` };
    }

    if (isChase) {
        return {
            cast: [
                {
                    id: "actor-1",
                    name: "逃跑者",
                    colorTag: "blue",
                    bodyPreset: "standard_male",
                    position: [-0.2, 0, 1.4],
                    facing: "back",
                    pose: "run",
                    moveTo: { position: [-0.1, 0, -2.4], startSec: 0, endSec: 4, style: "run" },
                },
                {
                    id: "actor-2",
                    name: "追击者",
                    colorTag: "red",
                    bodyPreset: "athletic",
                    position: [0.35, 0, 3.1],
                    facing: "actor:actor-1",
                    pose: "run",
                    moveTo: { position: [0.25, 0, -0.7], startSec: 0, endSec: 4, style: "run" },
                },
            ],
            castLabel: "2 位角色（奔跑追逐）",
        };
    }

    if (isCafeOrSit) {
        return {
            cast: [
                {
                    id: "actor-1",
                    name: "角色 A",
                    colorTag: "blue",
                    bodyPreset: "standard_female",
                    position: [-0.85, 0, 0.25],
                    facing: "actor:actor-2",
                    pose: /(咖啡|茶|喝)/i.test(text) ? "hold_cup" : "talk",
                },
                {
                    id: "actor-2",
                    name: "角色 B",
                    colorTag: "amber",
                    bodyPreset: "standard_male",
                    position: [0.85, 0, 0.25],
                    facing: "actor:actor-1",
                    pose: "sit",
                },
            ],
            castLabel: "2 位角色（对坐交谈）",
        };
    }

    const poseA = isStandoff ? "arms_crossed" : isWave ? "wave" : isLookBack ? "look_back" : "talk";
    const poseB = isStandoff ? "hands_hips" : isWave ? "stand" : "arms_crossed";
    return {
        cast: [
            {
                id: "actor-1",
                name: "主角 A",
                colorTag: "blue",
                bodyPreset: "standard_male",
                position: [-0.95, 0, -0.45],
                facing: "actor:actor-2",
                pose: poseA,
            },
            {
                id: "actor-2",
                name: "对手 B",
                colorTag: "red",
                bodyPreset: "athletic",
                position: [0.95, 0, -0.45],
                facing: "actor:actor-1",
                pose: poseB,
            },
        ],
        castLabel: isStandoff ? "2 位角色（对峙）" : "2 位角色（互动）",
    };
}

function twoShotMidpoint(cast: CastMember[]): [number, number] {
    if (cast.length < 2) {
        return [cast[0]?.position[0] ?? 0, cast[0]?.position[2] ?? 0];
    }
    return [
        (cast[0].position[0] + cast[1].position[0]) * 0.5,
        (cast[0].position[2] + cast[1].position[2]) * 0.5,
    ];
}

function detectShots(text: string, cast: CastMember[]): DirectorShot[] {
    const primary = cast[0]?.id;
    const secondary = cast[1]?.id;
    const hasTwo = cast.length >= 2;
    const wantsOts = /(过肩|正反打|对切|ots)/i.test(text);
    const wantsOrbit = /(环绕|绕背|180|360|旋转|orbit)/i.test(text);
    const wantsChase = /(追焦|跟拍|跟跑|背后|chase)/i.test(text);
    const wantsLow = /(仰拍|低角度|低机位|low)/i.test(text);
    const wantsCrane = /(俯拍|升起|俯视|拉高|航拍|crane)/i.test(text);
    const wantsPush = /(推近|推进|特写|近景|拉近|push|dolly)/i.test(text);
    const wantsMultiCut = /(镜\s*2|两镜|双镜|正反打|切到|再切|然后)/i.test(text);

    const shots: DirectorShot[] = [];

    if (wantsChase) {
        shots.push({
            id: "shot-1",
            name: "镜 1 · 背后追焦跟拍",
            durationSec: 4,
            fps: 24,
            shotSize: "full",
            angle: "rear_chase",
            subjectId: primary,
            focalLengthMm: 35,
            cameraMove: "rear_chase",
            followSubject: true,
        });
        if (wantsLow || wantsMultiCut) {
            shots.push({
                id: "shot-2",
                name: "镜 2 · 低角度仰拍",
                durationSec: 4,
                fps: 24,
                shotSize: "medium",
                angle: "low_angle",
                subjectId: secondary || primary,
                focalLengthMm: 28,
                cameraMove: "low_side_track",
                followSubject: true,
            });
        }
        return shots;
    }

    if (wantsOts && hasTwo) {
        shots.push({
            id: "shot-1",
            name: "镜 1 · 过肩建立镜头",
            durationSec: 4,
            fps: 24,
            shotSize: "full",
            angle: "over_shoulder",
            subjectId: secondary,
            overShoulderActorId: primary,
            focalLengthMm: 35,
            cameraMove: "dolly_in",
            followSubject: false,
        });
        shots.push({
            id: "shot-2",
            name: wantsOrbit ? "镜 2 · 环绕双人中景" : "镜 2 · 反打中近景",
            durationSec: 4,
            fps: 24,
            shotSize: "full",
            angle: wantsLow ? "low_angle" : "eye_level",
            focalLengthMm: 35,
            cameraMove: wantsOrbit ? "orbit_right" : "push_to_closeup",
            followSubject: false,
        });
        return shots;
    }

    // Default single or two-shot cinematic choreography (center two-shot on midpoint so both actors + alley walls frame cleanly)
    const [midX, midZ] = twoShotMidpoint(cast);
    const isTwoShotStandoff = hasTwo && wantsMultiCut && wantsOrbit;
    if (isTwoShotStandoff) {
        shots.push({
            id: "shot-1",
            name: "镜 1 · 双人全景推进",
            durationSec: 4,
            fps: 24,
            shotSize: "full",
            angle: wantsLow ? "low_angle" : "eye_level",
            focalLengthMm: 35,
            cameraMove: "dolly_in",
            followSubject: false,
            cameraOverride: {
                position: [midX, wantsLow ? 0.92 : 1.48, midZ + 4.3],
                target: [midX, 1.15, midZ],
                fovDeg: 46,
            },
        });
        shots.push({
            id: "shot-2",
            name: "镜 2 · 环绕中景对峙",
            durationSec: 4,
            fps: 24,
            shotSize: "full",
            angle: "eye_level",
            focalLengthMm: 35,
            cameraMove: "orbit_right",
            followSubject: false,
            cameraOverride: {
                position: [midX + 1.0, 1.44, midZ + 3.15],
                target: [midX, 1.18, midZ],
                fovDeg: 44,
            },
        });
        return shots;
    }

    shots.push({
        id: "shot-1",
        name: wantsOrbit ? "镜 1 · 环绕主镜" : wantsCrane ? "镜 1 · 升起俯览建立" : wantsPush ? "镜 1 · 缓缓推近" : "镜 1 · 主机位推镜",
        durationSec: 5,
        fps: 24,
        shotSize: hasTwo ? "full" : wantsPush ? "medium_close" : "medium",
        angle: wantsLow ? "low_angle" : wantsCrane ? "high_angle" : "eye_level",
        subjectId: hasTwo ? undefined : primary,
        focalLengthMm: wantsPush ? 50 : 35,
        cameraMove: wantsOrbit ? "orbit_right" : wantsCrane ? "crane_up" : wantsPush ? "push_to_closeup" : "dolly_in",
        followSubject: !hasTwo,
        ...(hasTwo
            ? {
                  cameraOverride: {
                      position: [midX + (wantsOrbit ? 0.9 : 0), wantsLow ? 0.95 : wantsCrane ? 2.4 : 1.38, midZ + (wantsPush ? 3.5 : 3.9)],
                      target: [midX, 1.08, midZ],
                      fovDeg: 44,
                  },
              }
            : {}),
    });

    if (wantsMultiCut && hasTwo) {
        shots.push({
            id: "shot-2",
            name: "镜 2 · 切中近景特写",
            durationSec: 4,
            fps: 24,
            shotSize: "medium",
            angle: "eye_level",
            subjectId: secondary,
            focalLengthMm: 50,
            cameraMove: "dolly_in",
            followSubject: true,
        });
    }

    return shots;
}

/**
 * Compiles a 1-sentence Chinese/English scene prompt into a ready-to-play 3D Director Stage
 * with articulated mannequins, poses, blocking, lighting mood, and multi-shot camera choreography.
 */
export function buildStageFromPrompt(
    rawPrompt: string,
    currentSpec?: DirectorStageSpec,
): { spec: DirectorStageSpec; summary: string } {
    const prompt = rawPrompt.trim();
    const { templateId, label: templateName } = pickTemplate(prompt);
    const lightingMood = pickLightingMood(prompt);
    const { cast, castLabel } = detectCast(prompt);
    const shots = detectShots(prompt, cast);

    // Keep user's reconstructed 3D scene if they already built one, otherwise switch to matched template.
    const preserveReconstructed =
        currentSpec?.stage.kind === "metric_3d" || currentSpec?.stage.kind === "depth_mesh";

    const nextStage: StageConfig = preserveReconstructed && currentSpec
        ? {
              ...currentSpec.stage,
              actorStyle: "mannequin",
              lightingMood,
          }
        : {
              kind: "template",
              templateId,
              reconstructionMode: currentSpec?.stage.reconstructionMode || "cloud",
              actorStyle: "mannequin",
              lightingMood,
              fovDeg: 45,
              stageScale: 1,
          };

    const matchedPreset = DIRECTOR_QUICK_PROMPTS.find((p) => p.prompt === prompt);
    const shortTitle =
        matchedPreset?.label ||
        (prompt.split(/[，,。.]/u)[0]?.trim().slice(0, 10) || currentSpec?.title || "3D 导演片场");
    const customGlbProps = (currentSpec?.props || []).filter((p) => Boolean(p.glbResourceId));
    const nextProps = preserveReconstructed
        ? currentSpec?.props || []
        : [...templatePropsFor(templateId), ...customGlbProps];

    const nextSpec = normalizeDirectorStageSpec(
        {
            version: 2,
            title: shortTitle || currentSpec?.title || "3D 导演片场",
            aspectRatio: currentSpec?.aspectRatio || "16:9",
            activeShotId: shots[0]?.id || "shot-1",
            stage: nextStage,
            cast,
            props: nextProps,
            shots,
        },
        shortTitle || "3D 导演片场",
    );

    const shotLabel = shots.length > 1 ? `${shots.length} 镜连贯` : shots[0]?.name || "1 镜";
    return {
        spec: nextSpec,
        summary: `已自动排好：${preserveReconstructed ? "当前实景空间" : templateName} · ${castLabel} · ${shotLabel}`,
    };
}
