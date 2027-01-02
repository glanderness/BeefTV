import type { SampledActorPose } from "./compiler";
import { COLOR_TAG_HEX } from "./presets";
import type { ActorStyle, CompiledCastMember } from "./types";

type ThreeModule = typeof import("three");

export type MannequinBuildOptions = {
    characterImageUrl?: string;
    hideBadges?: boolean;
    hideFloorCue?: boolean;
    actorStyle?: ActorStyle;
};

const ACTOR_CLAY_HEX: Record<string, string> = {
    red: "#dc2626",
    blue: "#1d4ed8",
    amber: "#d97706",
    emerald: "#059669",
    violet: "#7c3aed",
    slate: "#f1f5f9",
};

const QUATERNIUS_URLS = {
    male: "/canvas/models/quaternius-standard-male.glb",
    female: "/canvas/models/quaternius-standard-female.glb",
} as const;

type GlbGender = keyof typeof QUATERNIUS_URLS;

const GLB_BONE_NAMES = [
    "pelvis",
    "spine_01",
    "spine_02",
    "neck_01",
    "Head",
    "upperarm_l",
    "lowerarm_l",
    "hand_l",
    "upperarm_r",
    "lowerarm_r",
    "hand_r",
    "thigh_l",
    "calf_l",
    "foot_l",
    "thigh_r",
    "calf_r",
    "foot_r",
] as const;

type GlbBoneName = (typeof GLB_BONE_NAMES)[number];

type GlbRigState = {
    THREE: ThreeModule;
    model: import("three").Object3D;
    bones: Partial<Record<GlbBoneName, import("three").Object3D>>;
    restQuats: Partial<Record<GlbBoneName, import("three").Quaternion>>;
    restPositions: Partial<Record<GlbBoneName, import("three").Vector3>>;
    baseModelY: number;
    scale: number;
    pose?: string;
    badgeMesh?: import("three").Mesh;
};

type CapsuleRigState = {
    body: import("three").Group;
    baseY: number;
    scale: number;
    pose?: string;
    badgeMesh?: import("three").Mesh;
};

const glbTemplateCache = new Map<GlbGender, Promise<import("three").Object3D | null>>();

// Use neutral non-anatomical sculpted base mesh (the female Superhero GLB has
// pronounced bare bust contours that trigger upstream image/video safety filters).
function isFemaleOrSlimActor(actor: CompiledCastMember): boolean {
    const cue = `${actor.name || ""} ${actor.id || ""}`;
    return (
        /(女|female|woman|girl|lady|heroine|she)/i.test(cue) ||
        actor.colorTag === "rose" ||
        actor.colorTag === "purple" ||
        (actor.heightM >= 1.55 && actor.heightM <= 1.67)
    );
}

async function loadQuaterniusTemplate(gender: GlbGender): Promise<import("three").Object3D | null> {
    if (typeof window === "undefined" || typeof fetch !== "function") return null;
    const cached = glbTemplateCache.get(gender);
    if (cached) return cached;
    const promise = (async () => {
        try {
            const { GLTFLoader } = await import("three-stdlib");
            const loader = new GLTFLoader();
            const url = QUATERNIUS_URLS[gender];
            const gltf = await loader.loadAsync(url);
            return gltf.scene;
        } catch {
            glbTemplateCache.delete(gender);
            return null;
        }
    })();
    glbTemplateCache.set(gender, promise);
    return promise;
}

function attachFloorCueAndBadge(
    THREE: ThreeModule,
    root: import("three").Group,
    actor: CompiledCastMember,
    selected: boolean,
    scale: number,
    options?: MannequinBuildOptions,
): { accent: import("three").Color; accentMat: import("three").MeshStandardMaterial; badgeMesh?: import("three").Mesh } {
    const accent = new THREE.Color(COLOR_TAG_HEX[actor.colorTag] || "#3b82f6");
    const accentMat = new THREE.MeshStandardMaterial({
        color: accent,
        roughness: 0.38,
        metalness: 0.08,
        emissive: selected ? accent.clone().multiplyScalar(0.28) : new THREE.Color(0x000000),
    });
    if (!options?.hideFloorCue) {
        const ringMat = new THREE.MeshBasicMaterial({
            color: accent,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: selected ? 0.95 : 0.42,
        });
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.24 * scale, 0.285 * scale, 36), ringMat);
        ring.name = "actor_floor_ring";
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.012;
        root.add(ring);

        const haloMat = new THREE.MeshBasicMaterial({
            color: accent,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: selected ? 0.24 : 0.0,
        });
        const halo = new THREE.Mesh(new THREE.RingGeometry(0.305 * scale, 0.37 * scale, 36), haloMat);
        halo.name = "actor_floor_halo";
        halo.rotation.x = -Math.PI / 2;
        halo.position.y = 0.009;
        root.add(halo);

        const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.058 * scale, 0.13 * scale, 12), accentMat);
        arrow.rotation.x = Math.PI / 2;
        arrow.position.set(0, 0.024, 0.36 * scale);
        root.add(arrow);
    }

    let badgeMesh: import("three").Mesh | undefined;
    if (options?.characterImageUrl && !options.hideBadges) {
        const loader = new THREE.TextureLoader();
        loader.setCrossOrigin("anonymous");
        const tex = loader.load(options.characterImageUrl);
        tex.colorSpace = THREE.SRGBColorSpace;
        const badgeGeo = new THREE.PlaneGeometry(0.36 * scale, 0.36 * scale);
        const badgeMat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, transparent: true });
        badgeMesh = new THREE.Mesh(badgeGeo, badgeMat);
        badgeMesh.position.set(0, actor.heightM + 0.28 * scale, 0);
        const frame = new THREE.Mesh(
            new THREE.PlaneGeometry(0.4 * scale, 0.4 * scale),
            new THREE.MeshBasicMaterial({ color: accent, side: THREE.DoubleSide }),
        );
        frame.position.z = -0.005;
        badgeMesh.add(frame);
        root.add(badgeMesh);
    }

    return { accent, accentMat, badgeMesh };
}

/** Aim bone -> childBone along a desired direction in model space (+Y up, +Z forward, +X character side). */
function aimGlbBone(
    THREE: ThreeModule,
    model: import("three").Object3D,
    bone: import("three").Object3D | undefined,
    child: import("three").Object3D | undefined,
    targetDirModel: [number, number, number],
) {
    if (!bone || !child || !bone.parent) return;
    model.updateWorldMatrix(true, true);
    const parentInvWorld = new THREE.Matrix4().copy(bone.parent.matrixWorld).invert();
    const boneWorld = bone.getWorldPosition(new THREE.Vector3());
    const childWorld = child.getWorldPosition(new THREE.Vector3());
    const boneParentSpace = boneWorld.clone().applyMatrix4(parentInvWorld);
    const childParentSpace = childWorld.clone().applyMatrix4(parentInvWorld);
    const from = childParentSpace.sub(boneParentSpace);

    const modelRot = new THREE.Quaternion();
    model.getWorldQuaternion(modelRot);
    const targetWorld = new THREE.Vector3(...targetDirModel).normalize().applyQuaternion(modelRot);
    const parentWorldRot = new THREE.Quaternion();
    bone.parent.getWorldQuaternion(parentWorldRot);
    const to = targetWorld.applyQuaternion(parentWorldRot.invert());

    if (from.lengthSq() < 1e-8 || to.lengthSq() < 1e-8) return;
    const delta = new THREE.Quaternion().setFromUnitVectors(from.normalize(), to.normalize());
    bone.quaternion.premultiply(delta);
    bone.updateMatrixWorld(true);
}

function rotateGlbBoneModelAxis(
    THREE: ThreeModule,
    model: import("three").Object3D,
    bone: import("three").Object3D | undefined,
    eulerModel: [number, number, number],
) {
    if (!bone || !bone.parent) return;
    model.updateWorldMatrix(true, true);
    const modelWorldRot = new THREE.Quaternion();
    model.getWorldQuaternion(modelWorldRot);
    const boneWorldRot = new THREE.Quaternion();
    bone.getWorldQuaternion(boneWorldRot);
    const parentWorldRot = new THREE.Quaternion();
    bone.parent.getWorldQuaternion(parentWorldRot);

    const deltaModel = new THREE.Quaternion().setFromEuler(new THREE.Euler(...eulerModel));
    const deltaWorld = modelWorldRot.clone().multiply(deltaModel).multiply(modelWorldRot.clone().invert());
    const nextWorld = deltaWorld.multiply(boneWorldRot);
    bone.quaternion.copy(parentWorldRot.invert().multiply(nextWorld));
    bone.updateMatrixWorld(true);
}

function applyGlbRigPose(state: GlbRigState, sample: SampledActorPose) {
    const { THREE, model, bones, restQuats, restPositions, baseModelY, scale } = state;
    for (const name of GLB_BONE_NAMES) {
        const bone = bones[name];
        const rq = restQuats[name];
        const rp = restPositions[name];
        if (bone && rq) bone.quaternion.copy(rq);
        if (bone && rp) bone.position.copy(rp);
    }
    model.position.y = baseModelY;
    model.updateMatrixWorld(true);

    const pose = state.pose || "stand";
    const angles = poseAnglesFor(pose);
    let dropY = (angles.pelvisDrop || 0) * scale;
    let torsoPitch = angles.torsoPitch || 0;
    // In Quaternius model space (+Y up, +Z forward), left limbs live at +X and right limbs at -X.
    let lArmDir: [number, number, number] = [0.22, -0.96, 0.08];
    let lForeDir: [number, number, number] = [0.14, -0.94, 0.3];
    let rArmDir: [number, number, number] = [-0.22, -0.96, 0.08];
    let rForeDir: [number, number, number] = [-0.14, -0.94, 0.3];
    let lThighDir: [number, number, number] = [0.05, -0.99, 0.02];
    let lCalfDir: [number, number, number] = [0.04, -0.99, -0.04];
    let rThighDir: [number, number, number] = [-0.05, -0.99, 0.02];
    let rCalfDir: [number, number, number] = [-0.04, -0.99, -0.04];
    let torsoYaw = 0;

    if (sample.isMoving || pose === "walk" || pose === "run") {
        const isSprint = pose === "run";
        const phase = sample.isMoving ? sample.walkPhase : isSprint ? 1.05 : 0.7;
        const amp = isSprint ? 0.92 : 0.48;
        const s = Math.sin(phase);
        const c = Math.cos(phase);
        if (sample.isMoving) {
            dropY -= Math.abs(s) * (isSprint ? 0.075 : 0.028) * scale;
            torsoPitch += isSprint ? 0.24 : 0.07;
            torsoYaw = -s * (isSprint ? 0.16 : 0.06);
        }
        const lZ = s * amp;
        const rZ = -s * amp;
        lThighDir = [0.05, -Math.sqrt(Math.max(0.2, 1 - lZ * lZ)), lZ];
        rThighDir = [-0.05, -Math.sqrt(Math.max(0.2, 1 - rZ * rZ)), rZ];
        const lKnee = isSprint ? (s < 0 ? 0.96 : 0.36 + Math.max(0, -c) * 0.52) : Math.max(0.1, 0.3 - s * 0.28);
        const rKnee = isSprint ? (s > 0 ? 0.96 : 0.36 + Math.max(0, c) * 0.52) : Math.max(0.1, 0.3 + s * 0.28);
        const lShinAngle = Math.asin(lZ) - lKnee;
        const rShinAngle = Math.asin(rZ) - rKnee;
        lCalfDir = [0.04, -Math.cos(lShinAngle), Math.sin(lShinAngle)];
        rCalfDir = [-0.04, -Math.cos(rShinAngle), Math.sin(rShinAngle)];

        const armAmp = isSprint ? 0.92 : 0.46;
        const lArmZ = -s * armAmp;
        const rArmZ = s * armAmp;
        const armY = isSprint ? -0.62 : -0.88;
        lArmDir = [0.18, armY, lArmZ];
        rArmDir = [-0.18, armY, rArmZ];
        if (isSprint) {
            // Keep ~90deg sprint elbow pump: forearm rotates +90deg toward +Z/+Y relative to upper arm.
            lForeDir = [-0.08 * Math.max(0, -s), lArmZ + 0.14, -armY];
            rForeDir = [0.08 * Math.max(0, s), rArmZ + 0.14, -armY];
        } else {
            lForeDir = [0.10, -0.68, Math.max(0.24, 0.48 - s * 0.38)];
            rForeDir = [-0.10, -0.68, Math.max(0.24, 0.48 + s * 0.38)];
        }
    } else if (pose === "sit") {
        lThighDir = [0.06, -0.1, 0.98];
        rThighDir = [-0.06, -0.1, 0.98];
        lCalfDir = [0.04, -0.98, 0.12];
        rCalfDir = [-0.04, -0.98, 0.12];
        lForeDir = [0.12, -0.5, 0.86];
        rForeDir = [-0.12, -0.5, 0.86];
    } else if (pose === "squat" || pose === "kneel") {
        lThighDir = [0.1, 0.1, 0.96];
        rThighDir = [-0.1, 0.1, 0.96];
        lCalfDir = [0.05, -0.82, -0.56];
        rCalfDir = [-0.05, -0.82, -0.56];
    } else if (pose === "wave") {
        rArmDir = [-0.42, 0.84, 0.2];
        rForeDir = [-0.18, 0.96, 0.22];
    } else if (pose === "talk" || pose === "hold_cup" || pose === "phone") {
        rArmDir = [-0.26, -0.68, 0.56];
        rForeDir = [0.1, 0.48, 0.86];
        if (pose === "talk") {
            lArmDir = [0.26, -0.8, 0.35];
            lForeDir = [0.05, 0.2, 0.96];
        }
    } else if (pose === "arms_crossed") {
        lArmDir = [0.28, -0.75, 0.55];
        lForeDir = [-0.92, 0.12, 0.38];
        rArmDir = [-0.28, -0.75, 0.55];
        rForeDir = [0.92, 0.12, 0.38];
    } else if (pose === "hands_hips") {
        lArmDir = [0.52, -0.84, 0.05];
        lForeDir = [-0.42, -0.75, 0.25];
        rArmDir = [-0.52, -0.84, 0.05];
        rForeDir = [0.42, -0.75, 0.25];
    } else if (pose === "reach" || pose === "push") {
        rArmDir = [-0.1, -0.08, 0.99];
        rForeDir = [-0.06, 0.04, 0.99];
        if (pose === "push") {
            lArmDir = [0.1, -0.08, 0.99];
            lForeDir = [0.06, 0.04, 0.99];
        }
    } else if (pose === "fight_guard" || pose === "punch") {
        lArmDir = [0.25, -0.3, 0.92];
        lForeDir = [-0.15, 0.85, 0.5];
        rArmDir = pose === "punch" ? [-0.06, 0.05, 0.99] : [-0.25, -0.35, 0.9];
        rForeDir = pose === "punch" ? [-0.02, 0.08, 0.99] : [0.15, 0.85, 0.5];
    }

    model.position.y = Math.max(-0.2, baseModelY - dropY);
    if (torsoPitch !== 0 || torsoYaw !== 0) {
        rotateGlbBoneModelAxis(THREE, model, bones.spine_01, [torsoPitch * 0.55, torsoYaw * 0.45, 0]);
        rotateGlbBoneModelAxis(THREE, model, bones.spine_02, [torsoPitch * 0.45, torsoYaw * 0.55, 0]);
    }
    if ((angles.headYaw || 0) !== 0 || (angles.headPitch || 0) !== 0) {
        rotateGlbBoneModelAxis(THREE, model, bones.Head, [angles.headPitch || 0, angles.headYaw || 0, 0]);
    }

    aimGlbBone(THREE, model, bones.upperarm_l, bones.lowerarm_l, lArmDir);
    aimGlbBone(THREE, model, bones.lowerarm_l, bones.hand_l, lForeDir);
    aimGlbBone(THREE, model, bones.upperarm_r, bones.lowerarm_r, rArmDir);
    aimGlbBone(THREE, model, bones.lowerarm_r, bones.hand_r, rForeDir);
    aimGlbBone(THREE, model, bones.thigh_l, bones.calf_l, lThighDir);
    aimGlbBone(THREE, model, bones.calf_l, bones.foot_l, lCalfDir);
    aimGlbBone(THREE, model, bones.thigh_r, bones.calf_r, rThighDir);
    aimGlbBone(THREE, model, bones.calf_r, bones.foot_r, rCalfDir);
}

function widthRatioForPreset(actor: CompiledCastMember): number {
    switch (actor.bodyPreset) {
        case "slim":
            return 0.84;
        case "standard_female":
            return 0.89;
        case "teen":
            return 0.9;
        case "child":
            return 0.92;
        case "athletic":
            return 1.07;
        case "broad":
            return 1.15;
        default:
            return isFemaleOrSlimActor(actor) ? 0.88 : 1.0;
    }
}

export function buildCapsuleProxy(
    THREE: ThreeModule,
    actor: CompiledCastMember,
    selected = false,
    options?: MannequinBuildOptions,
) {
    const root = new THREE.Group();
    root.name = `actor:${actor.id}`;
    const scale = actor.heightM / 1.72;
    const widthRatio = widthRatioForPreset(actor);
    const { badgeMesh } = attachFloorCueAndBadge(THREE, root, actor, selected, scale, options);

    const baseHex = ACTOR_CLAY_HEX[actor.colorTag] || "#1d4ed8";
    const bodyColor = selected ? new THREE.Color(baseHex).lerp(new THREE.Color("#ffffff"), 0.2) : new THREE.Color(baseHex);
    const bodyMat = new THREE.MeshStandardMaterial({ color: bodyColor, roughness: 0.68, metalness: 0.03 });
    // Neutral light-grey head sphere (LibTV 3D-BOX pattern) prevents literal video models from painting close-up faces bright blue/red.
    const headMat = new THREE.MeshStandardMaterial({
        color: selected ? new THREE.Color("#e2e8f0") : new THREE.Color("#cbd5e1"),
        roughness: 0.66,
        metalness: 0.03,
    });

    // Clean WAND/TapNow silhouette: colored torso cylinder + neutral grey head sphere + short front heading peg.
    // Seated actors sit atop chair height (~0.45m) so upper torso & head sit clearly above tables (matching LibTV 3D-BOX).
    const isSit = actor.pose === "sit";
    const poseHeightFactor =
        isSit ? 0.78 : actor.pose === "squat" || actor.pose === "kneel" ? 0.64 : actor.pose === "collapse" ? 0.28 : 1.0;
    const effectiveHeight = actor.heightM * poseHeightFactor;
    const seatBaseY = isSit ? 0.42 * scale : 0;
    const headRadius = 0.115 * scale;
    const torsoRadius = 0.215 * scale * widthRatio;
    const torsoH = Math.max(0.28, effectiveHeight - seatBaseY - headRadius * 2.05);
    const baseY = seatBaseY;

    const body = new THREE.Group();
    body.position.y = baseY;
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(torsoRadius * 0.96, torsoRadius, torsoH, 24), bodyMat);
    torso.position.y = torsoH * 0.5;
    torso.castShadow = true;
    torso.receiveShadow = true;
    body.add(torso);

    const head = new THREE.Mesh(new THREE.SphereGeometry(headRadius, 18, 14), headMat);
    head.position.set(0, torsoH + headRadius * 0.92, 0);
    head.castShadow = true;
    body.add(head);

    const headingPeg = new THREE.Mesh(new THREE.CylinderGeometry(0.032 * scale, 0.032 * scale, 0.065 * scale, 10), headMat);
    headingPeg.rotation.x = Math.PI / 2;
    headingPeg.position.set(0, torsoH + headRadius * 0.92, headRadius + 0.025 * scale);
    headingPeg.castShadow = true;
    body.add(headingPeg);

    root.add(body);
    root.userData.capsuleRig = {
        body,
        baseY,
        scale,
        pose: actor.pose,
        badgeMesh,
    } satisfies CapsuleRigState;

    const initLean = actor.pose === "run" ? 0.24 : 0;
    body.rotation.x = initLean;
    root.position.set(actor.position[0], Math.max(0, actor.position[1] || 0), actor.position[2]);
    root.rotation.y = (actor.yawDeg * Math.PI) / 180;
    return root;
}

export async function buildActorMannequinAsync(
    THREE: ThreeModule,
    actor: CompiledCastMember,
    selected = false,
    options?: MannequinBuildOptions,
) {
    if (options?.actorStyle === "capsule") {
        return buildCapsuleProxy(THREE, actor, selected, options);
    }
    const widthRatio = widthRatioForPreset(actor);
    const template = await loadQuaterniusTemplate("male");
    if (!template) {
        return buildActorMannequin(THREE, actor, selected, options);
    }
    try {
        const { SkeletonUtils } = await import("three-stdlib");
        const clone = SkeletonUtils.clone(template);
        const root = new THREE.Group();
        root.name = `actor:${actor.id}`;
        const rawScale = actor.heightM / 1.72;
        const { accent, badgeMesh } = attachFloorCueAndBadge(THREE, root, actor, selected, rawScale, options);

        // Distinct matte clay hue per actor colorTag so multi-character blocking never blurs into clones.
        const baseColor = new THREE.Color(ACTOR_CLAY_HEX[actor.colorTag] || "#cbd5e1");
        const clayColor = selected ? baseColor.clone().lerp(accent, 0.25) : baseColor;
        const clayMat = new THREE.MeshStandardMaterial({
            color: clayColor,
            roughness: 0.72,
            metalness: 0.02,
        });
        const eyeMat = new THREE.MeshStandardMaterial({
            color: new THREE.Color("#334155"),
            roughness: 0.55,
            metalness: 0.05,
        });

        clone.traverse((node) => {
            const mesh = node as import("three").Mesh;
            if (!mesh.isMesh) return;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            const n = (mesh.name || "").toLowerCase();
            mesh.material = n.includes("eye") || n.includes("brow") ? eyeMat : clayMat;
        });

        clone.updateMatrixWorld(true);
        const restBox = new THREE.Box3().setFromObject(clone);
        const restHeight = Math.max(0.5, restBox.max.y - restBox.min.y);
        const normScale = actor.heightM / restHeight;
        clone.scale.set(normScale * widthRatio, normScale, normScale * widthRatio);
        clone.updateMatrixWorld(true);
        const scaledBox = new THREE.Box3().setFromObject(clone);
        const baseModelY = -scaledBox.min.y;
        clone.position.set(0, baseModelY, 0);
        clone.updateMatrixWorld(true);

        const bones: Partial<Record<GlbBoneName, import("three").Object3D>> = {};
        const restQuats: Partial<Record<GlbBoneName, import("three").Quaternion>> = {};
        const restPositions: Partial<Record<GlbBoneName, import("three").Vector3>> = {};
        for (const name of GLB_BONE_NAMES) {
            const bone = clone.getObjectByName(name);
            if (!bone) continue;
            bones[name] = bone;
            restQuats[name] = bone.quaternion.clone();
            restPositions[name] = bone.position.clone();
        }

        root.add(clone);

        const glbRig: GlbRigState = {
            THREE,
            model: clone,
            bones,
            restQuats,
            restPositions,
            baseModelY,
            scale: rawScale,
            pose: actor.pose,
            badgeMesh,
        };
        root.userData.glbRig = glbRig;
        applyGlbRigPose(glbRig, { position: actor.position, yawDeg: actor.yawDeg, walkPhase: 0, isMoving: false });
        root.position.set(actor.position[0], Math.max(0, actor.position[1] || 0), actor.position[2]);
        root.rotation.y = (actor.yawDeg * Math.PI) / 180;
        return root;
    } catch {
        return buildActorMannequin(THREE, actor, selected, options);
    }
}

type PoseAngles = {
    torsoPitch?: number;
    headYaw?: number;
    headPitch?: number;
    lArmX?: number;
    lArmZ?: number;
    lElbowX?: number;
    rArmX?: number;
    rArmZ?: number;
    rElbowX?: number;
    lHipX?: number;
    lKneeX?: number;
    rHipX?: number;
    rKneeX?: number;
    pelvisDrop?: number;
};

type LimbRig = {
    upperPivot: import("three").Group;
    lowerPivot: import("three").Group;
    baseRotX: number;
    baseRotZ: number;
    baseLowerX: number;
};

type MannequinRig = {
    figure: import("three").Group;
    torsoPivot: import("three").Group;
    headGroup: import("three").Group;
    lArm: LimbRig;
    rArm: LimbRig;
    lLeg: LimbRig;
    rLeg: LimbRig;
    baseHipY: number;
    baseTorsoPitch: number;
    scale: number;
    badgeMesh?: import("three").Mesh;
};

function poseAnglesFor(pose?: string): PoseAngles {
    switch (pose) {
        case "walk":
            return { lHipX: -0.35, lKneeX: 0.25, rHipX: 0.35, rKneeX: 0.15, lArmX: 0.35, rArmX: -0.35 };
        case "run":
            return { torsoPitch: 0.22, lHipX: -0.65, lKneeX: 0.85, rHipX: 0.55, rKneeX: 0.3, lArmX: 0.6, rArmX: -0.6, pelvisDrop: 0.06 };
        case "sit":
            return { lHipX: -1.35, lKneeX: 1.35, rHipX: -1.35, rKneeX: 1.35, lArmX: -0.45, rArmX: -0.45, pelvisDrop: 0.42 };
        case "squat":
            return { torsoPitch: 0.25, lHipX: -1.3, lKneeX: 1.9, rHipX: -1.3, rKneeX: 1.9, pelvisDrop: 0.55 };
        case "kneel":
            return { lHipX: -1.2, lKneeX: 1.25, rHipX: 0.2, rKneeX: 1.45, pelvisDrop: 0.45 };
        case "lean":
            return { torsoPitch: -0.14, lArmZ: 0.18, rArmZ: -0.18 };
        case "look_back":
            return { headYaw: 1.35, lArmZ: 0.12 };
        case "talk":
            return { rArmX: -0.65, rElbowX: -0.7, lArmX: -0.25 };
        case "argue":
            return { torsoPitch: 0.12, lArmX: -0.95, lElbowX: -0.6, rArmX: -0.85, rElbowX: -0.5 };
        case "reach":
            return { torsoPitch: 0.14, rArmX: -1.35, rElbowX: -0.1 };
        case "hold_cup":
            return { rArmX: -0.6, rElbowX: -1.25 };
        case "phone":
            return { headPitch: 0.45, rArmX: -0.8, rElbowX: -1.2 };
        case "arms_crossed":
            return { lArmX: -0.65, lArmZ: -0.4, lElbowX: -1.25, rArmX: -0.65, rArmZ: 0.4, rElbowX: -1.25 };
        case "hands_hips":
            return { lArmZ: 0.45, lElbowX: -0.95, rArmZ: -0.45, rElbowX: -0.95 };
        case "bow":
            return { torsoPitch: 0.55, headPitch: 0.25 };
        case "wave":
            return { rArmX: -2.4, rArmZ: -0.25, rElbowX: -0.4 };
        case "fight_guard":
            return { torsoPitch: 0.15, lHipX: -0.25, lKneeX: 0.35, rHipX: 0.2, rKneeX: 0.3, lArmX: -1.1, lElbowX: -1.2, rArmX: -0.9, rElbowX: -1.3, pelvisDrop: 0.08 };
        case "punch":
            return { torsoPitch: 0.2, lHipX: -0.35, rArmX: -1.5, lArmX: -0.5, lElbowX: -1.2, pelvisDrop: 0.08 };
        case "kick":
            return { torsoPitch: -0.2, rHipX: -1.25, rKneeX: 0.15, lArmX: -0.7, rArmX: 0.4 };
        case "push":
            return { torsoPitch: 0.18, lArmX: -1.3, rArmX: -1.3 };
        case "collapse":
            return { torsoPitch: 1.35, lKneeX: 0.4, rKneeX: 0.6, pelvisDrop: 1.05 };
        default:
            return {};
    }
}

export function buildActorMannequin(
    THREE: ThreeModule,
    actor: CompiledCastMember,
    selected = false,
    options?: MannequinBuildOptions,
) {
    if (options?.actorStyle === "capsule") {
        return buildCapsuleProxy(THREE, actor, selected, options);
    }
    const root = new THREE.Group();
    root.name = `actor:${actor.id}`;
    const scale = actor.heightM / 1.72;
    const angles = poseAnglesFor(actor.pose);
    const { accent, accentMat, badgeMesh } = attachFloorCueAndBadge(THREE, root, actor, selected, scale, options);

    // Matte distinct-tinted clay tones
    const baseHex = ACTOR_CLAY_HEX[actor.colorTag] || "#e6ebf2";
    const clayMat = new THREE.MeshStandardMaterial({
        color: selected ? new THREE.Color(baseHex).lerp(accent, 0.25) : new THREE.Color(baseHex),
        roughness: 0.58,
        metalness: 0.04,
    });
    const jointMat = new THREE.MeshStandardMaterial({ color: new THREE.Color("#94a3b8"), roughness: 0.62 });

    const figure = new THREE.Group();
    const baseHipY = Math.max(0.14, (0.91 - (angles.pelvisDrop || 0)) * scale);
    figure.position.y = baseHipY;

    // Slim pelvis + thin color-tag waist sash
    const pelvis = new THREE.Mesh(new THREE.CylinderGeometry(0.115 * scale, 0.105 * scale, 0.12 * scale, 14), clayMat);
    pelvis.scale.set(1.12, 1, 0.78);
    figure.add(pelvis);

    const sash = new THREE.Mesh(new THREE.CylinderGeometry(0.118 * scale, 0.116 * scale, 0.042 * scale, 16), accentMat);
    sash.scale.set(1.13, 1, 0.8);
    sash.position.y = 0.065 * scale;
    figure.add(sash);

    // Sculpted upper torso + tapered neck
    const torsoPivot = new THREE.Group();
    const baseTorsoPitch = angles.torsoPitch || 0;
    torsoPivot.rotation.x = baseTorsoPitch;

    const abdomen = new THREE.Mesh(new THREE.CylinderGeometry(0.132 * scale, 0.108 * scale, 0.22 * scale, 14), clayMat);
    abdomen.scale.set(1.14, 1, 0.76);
    abdomen.position.y = 0.17 * scale;
    torsoPivot.add(abdomen);

    const chest = new THREE.Mesh(new THREE.CylinderGeometry(0.165 * scale, 0.132 * scale, 0.21 * scale, 16), clayMat);
    chest.scale.set(1.18, 1, 0.74);
    chest.position.y = 0.355 * scale;
    torsoPivot.add(chest);

    const shoulders = new THREE.Mesh(new THREE.SphereGeometry(0.168 * scale, 16, 12), clayMat);
    shoulders.scale.set(1.18, 0.42, 0.74);
    shoulders.position.y = 0.455 * scale;
    torsoPivot.add(shoulders);

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.046 * scale, 0.056 * scale, 0.09 * scale, 12), clayMat);
    neck.position.y = 0.505 * scale;
    torsoPivot.add(neck);

    // 1:7.5 proportioned sculpted head + subtle nose bridge direction cue
    const headGroup = new THREE.Group();
    headGroup.position.y = 0.61 * scale;
    headGroup.rotation.y = angles.headYaw || 0;
    headGroup.rotation.x = angles.headPitch || 0;
    const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.102 * scale, 16, 14), clayMat);
    cranium.scale.set(0.86, 1.08, 0.96);
    headGroup.add(cranium);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.018 * scale, 0.045 * scale, 8), jointMat);
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, -0.008 * scale, 0.102 * scale);
    headGroup.add(nose);
    const browBand = new THREE.Mesh(new THREE.BoxGeometry(0.09 * scale, 0.016 * scale, 0.018 * scale), accentMat);
    browBand.position.set(0, 0.022 * scale, 0.094 * scale);
    headGroup.add(browBand);
    torsoPivot.add(headGroup);

    const addLimb = (
        x: number,
        y: number,
        rTop: number,
        rMid: number,
        rBot: number,
        upperLen: number,
        lowerLen: number,
        rotX: number,
        rotZ: number,
        lowerX: number,
        parent: import("three").Group,
    ): LimbRig => {
        const upperPivot = new THREE.Group();
        upperPivot.position.set(x, y, 0);
        upperPivot.rotation.set(rotX, 0, rotZ);
        upperPivot.add(new THREE.Mesh(new THREE.SphereGeometry(rTop * 1.04, 10, 10), jointMat));

        const upper = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rMid, upperLen, 12), clayMat);
        upper.position.y = -upperLen * 0.5;
        upperPivot.add(upper);

        const lowerPivot = new THREE.Group();
        lowerPivot.position.y = -upperLen;
        lowerPivot.rotation.x = lowerX;
        lowerPivot.add(new THREE.Mesh(new THREE.SphereGeometry(rMid * 1.02, 10, 10), jointMat));

        const lower = new THREE.Mesh(new THREE.CylinderGeometry(rMid, rBot, lowerLen, 12), clayMat);
        lower.position.y = -lowerLen * 0.5;
        lowerPivot.add(lower);

        const tip = new THREE.Mesh(new THREE.SphereGeometry(rBot * 1.15, 8, 8), jointMat);
        tip.position.y = -lowerLen;
        lowerPivot.add(tip);

        upperPivot.add(lowerPivot);
        parent.add(upperPivot);
        return { upperPivot, lowerPivot, baseRotX: rotX, baseRotZ: rotZ, baseLowerX: lowerX };
    };

    const lArm = addLimb(-0.215 * scale, 0.43 * scale, 0.044 * scale, 0.036 * scale, 0.028 * scale, 0.27 * scale, 0.25 * scale, angles.lArmX || 0, angles.lArmZ || 0.08, angles.lElbowX || -0.16, torsoPivot);
    const rArm = addLimb(0.215 * scale, 0.43 * scale, 0.044 * scale, 0.036 * scale, 0.028 * scale, 0.27 * scale, 0.25 * scale, angles.rArmX || 0, angles.rArmZ || -0.08, angles.rElbowX || -0.16, torsoPivot);
    figure.add(torsoPivot);

    const lLeg = addLimb(-0.095 * scale, -0.03 * scale, 0.062 * scale, 0.048 * scale, 0.036 * scale, 0.43 * scale, 0.42 * scale, angles.lHipX || 0, 0, angles.lKneeX || 0.04, figure);
    const rLeg = addLimb(0.095 * scale, -0.03 * scale, 0.062 * scale, 0.048 * scale, 0.036 * scale, 0.43 * scale, 0.42 * scale, angles.rHipX || 0, 0, angles.rKneeX || 0.04, figure);

    root.add(figure);

    root.userData.rig = {
        figure,
        torsoPivot,
        headGroup,
        lArm,
        rArm,
        lLeg,
        rLeg,
        baseHipY,
        baseTorsoPitch,
        scale,
        badgeMesh,
    } satisfies MannequinRig;

    root.position.set(actor.position[0], Math.max(0, actor.position[1] || 0), actor.position[2]);
    root.rotation.y = (actor.yawDeg * Math.PI) / 180;
    return root;
}

export function applyActorFramePose(
    root: import("three").Object3D,
    sample: SampledActorPose,
    cameraPosition?: [number, number, number],
) {
    root.position.set(sample.position[0], Math.max(0, sample.position[1] || 0), sample.position[2]);
    root.rotation.y = (sample.yawDeg * Math.PI) / 180;

    const capsuleRig = root.userData.capsuleRig as CapsuleRigState | undefined;
    if (capsuleRig) {
        if (capsuleRig.badgeMesh && cameraPosition) {
            capsuleRig.badgeMesh.lookAt(cameraPosition[0], root.position.y + capsuleRig.badgeMesh.position.y, cameraPosition[2]);
        }
        const isSprint = capsuleRig.pose === "run";
        if (sample.isMoving || isSprint) {
            capsuleRig.body.position.y = capsuleRig.baseY + (sample.isMoving ? Math.abs(Math.sin(sample.walkPhase)) * (isSprint ? 0.055 : 0.02) * capsuleRig.scale : 0);
            capsuleRig.body.rotation.x = isSprint ? 0.24 : 0.09;
        } else {
            capsuleRig.body.position.y = capsuleRig.baseY;
            capsuleRig.body.rotation.x = 0;
        }
        return;
    }

    const glbRig = root.userData.glbRig as GlbRigState | undefined;
    if (glbRig) {
        if (glbRig.badgeMesh && cameraPosition) {
            glbRig.badgeMesh.lookAt(cameraPosition[0], root.position.y + glbRig.badgeMesh.position.y, cameraPosition[2]);
        }
        applyGlbRigPose(glbRig, sample);
        return;
    }

    const rig = root.userData.rig as MannequinRig | undefined;
    if (!rig) return;

    if (rig.badgeMesh && cameraPosition) {
        rig.badgeMesh.lookAt(cameraPosition[0], root.position.y + rig.badgeMesh.position.y, cameraPosition[2]);
    }

    if (sample.isMoving) {
        const stride = Math.sin(sample.walkPhase);
        const isSprint = rig.baseTorsoPitch >= 0.2;
        rig.figure.position.y = rig.baseHipY + Math.abs(stride) * (isSprint ? 0.065 : 0.025) * rig.scale;
        rig.torsoPivot.rotation.x = rig.baseTorsoPitch + (isSprint ? 0.22 : 0.06);
        rig.lLeg.upperPivot.rotation.x = stride * (isSprint ? 0.88 : 0.48);
        rig.rLeg.upperPivot.rotation.x = -stride * (isSprint ? 0.88 : 0.48);
        rig.lLeg.lowerPivot.rotation.x = Math.max(0.1, -stride * (isSprint ? 0.9 : 0.45));
        rig.rLeg.lowerPivot.rotation.x = Math.max(0.1, stride * (isSprint ? 0.9 : 0.45));
        rig.lArm.upperPivot.rotation.x = -stride * (isSprint ? 0.95 : 0.45);
        rig.rArm.upperPivot.rotation.x = stride * (isSprint ? 0.95 : 0.45);
        rig.lArm.lowerPivot.rotation.x = isSprint ? -1.35 : -0.35;
        rig.rArm.lowerPivot.rotation.x = isSprint ? -1.35 : -0.35;
    } else {
        rig.figure.position.y = rig.baseHipY;
        rig.torsoPivot.rotation.x = rig.baseTorsoPitch;
        rig.lLeg.upperPivot.rotation.x = rig.lLeg.baseRotX;
        rig.rLeg.upperPivot.rotation.x = rig.rLeg.baseRotX;
        rig.lLeg.lowerPivot.rotation.x = rig.lLeg.baseLowerX;
        rig.rLeg.lowerPivot.rotation.x = rig.rLeg.baseLowerX;
        rig.lArm.upperPivot.rotation.x = rig.lArm.baseRotX;
        rig.rArm.upperPivot.rotation.x = rig.rArm.baseRotX;
        rig.lArm.lowerPivot.rotation.x = rig.lArm.baseLowerX;
        rig.rArm.lowerPivot.rotation.x = rig.rArm.baseLowerX;
    }
}
