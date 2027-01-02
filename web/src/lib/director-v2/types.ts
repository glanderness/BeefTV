export type Vec3 = [number, number, number];

export type StageKind = "template" | "metric_3d" | "depth_mesh";
export type ReconstructionMode = "cloud" | "local";
export type ActorStyle = "mannequin" | "capsule";
export type DepthEncoding = "da3_metric_rgba16_v1" | "relative_gray8_v1";

export type StageConfig = {
    kind: StageKind;
    templateId?: string;
    reconstructionMode?: ReconstructionMode;
    actorStyle?: ActorStyle;
    sourceImageNodeId?: string;
    sourceImageTitle?: string;
    depthMapResourceId?: string;
    depthMapStorageKey?: string;
    depthEncoding?: DepthEncoding | string;
    minDepthM?: number;
    maxDepthM?: number;
    fovDeg?: number;
    lightingMood?: string;
    stageScale?: number;
};

export type CastMove = {
    position: Vec3;
    startSec: number;
    endSec: number;
    style?: string;
    peakHeightM?: number;
    elevationM?: number;
};

export type CastMember = {
    id: string;
    name: string;
    characterNodeId?: string;
    colorTag: string;
    bodyPreset?: string;
    position: Vec3;
    elevationM?: number;
    facing?: string;
    pose?: string;
    moveTo?: CastMove;
    waypoints?: CastMove[];
};

export type StageProp = {
    id: string;
    name: string;
    preset: string;
    shape?: "box" | "cylinder" | "sphere" | "cone" | "plane";
    color?: string;
    opacity?: number;
    position: Vec3;
    rotationY?: number;
    scale?: Vec3;
    glbResourceId?: string;
};

export type CameraOverride = {
    position: Vec3;
    target: Vec3;
    fovDeg?: number;
};

export type CameraKeyframeEasing = "linear" | "ease_in_out" | "ease_in" | "ease_out" | "snap";

export type CameraKeyframe = {
    timeSec: number;
    position: Vec3;
    target: Vec3;
    fovDeg?: number;
    rollDeg?: number;
    easing?: CameraKeyframeEasing;
};

export type ShotExportRefs = {
    firstFrameNodeId?: string;
    endFrameNodeId?: string;
    clayVideoNodeId?: string;
    heroFrameNodeId?: string;
    finalVideoNodeId?: string;
    updatedAt?: string;
};

export type DirectorShot = {
    id: string;
    name: string;
    durationSec: number;
    fps?: number;
    shotSize: string;
    angle: string;
    subjectId?: string;
    overShoulderActorId?: string;
    focalLengthMm?: number;
    cameraMove: string;
    followSubject?: boolean;
    cameraOverride?: CameraOverride;
    cameraKeyframes?: CameraKeyframe[];
    notes?: string;
    exported?: ShotExportRefs;
};

export type DirectorStageSpec = {
    version: 2;
    title: string;
    aspectRatio?: string;
    activeShotId?: string;
    stage: StageConfig;
    cast: CastMember[];
    props: StageProp[];
    shots: DirectorShot[];
};

export type CompiledCastMember = CastMember & {
    heightM: number;
    yawDeg: number;
};

export type CameraSample = {
    timeSec: number;
    position: Vec3;
    target: Vec3;
    fovDeg: number;
    rollDeg: number;
};

export type CompiledShot = {
    shotId: string;
    name: string;
    durationSec: number;
    fps: number;
    fovDeg: number;
    startCam: CameraSample;
    midCam: CameraSample;
    endCam: CameraSample;
    samples: CameraSample[];
};

export type CompiledWarning = {
    code: string;
    severity: "info" | "warning" | "error";
    message: string;
    actorId?: string;
};

export type CompiledSequenceSegment = {
    shotId: string;
    name: string;
    startSec: number;
    endSec: number;
    compiled: CompiledShot;
};

export type CompiledStage = {
    spec: DirectorStageSpec;
    cast: CompiledCastMember[];
    activeShot: CompiledShot;
    sequence?: CompiledSequenceSegment[];
    totalDurationSec?: number;
    warnings: CompiledWarning[];
};

export type CompiledPrompts = {
    heroFramePrompt: string;
    videoMotionPrompt: string;
};

export type ReconstructResponse = {
    canvasId: string;
    nodeId: string;
    revision: number;
    reconstruction: {
        mode: ReconstructionMode;
        stageKind: StageKind;
        depthMapResourceId: string;
        depthMapStorageKey: string;
        depthMapUrl: string;
        depthEncoding: string;
        minDepthM?: number;
        maxDepthM?: number;
        fovDeg?: number;
        width: number;
        height: number;
        engineLabel: string;
    };
    directorStage: DirectorStageSpec;
};

export type DirectorRenderCommandPayload = {
    requestId: string;
    canvasId: string;
    nodeId: string;
    kind: "inspect_contact_sheet" | "export_pack";
    shotId: string;
    sequence?: boolean;
    spec: DirectorStageSpec;
    sourceImageUrl?: string;
    depthMapUrl?: string;
    resolution?: string;
    fps?: number;
    durationSec?: number;
};
