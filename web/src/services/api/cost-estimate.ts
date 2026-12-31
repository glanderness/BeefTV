import { executeWorkspaceOperation } from "@/services/api/operations";

/** 后端按 BeefTV 官方算力价格目录算出的单项费用；amount 为 null 表示暂无价格，text 写明原因。 */
export type CostEstimate = {
    amount: number | null;
    approx?: boolean;
    /** 服务端生成的按钮旁紧凑标签；自带 Key 或缺价格表时为空。 */
    label?: string;
    /** 按实际产出量事后结算（如拆图层、含参考视频）。 */
    variable?: boolean;
    /** 官方报价暂时连不上或超时；不猜测旧价、不阻塞提交。 */
    unavailable?: boolean;
    basis: string;
    text: string;
    /** 先扣、出账后结算的金额，不计入合计。 */
    reserve?: number;
};

export type CostSummary = {
    amount: number;
    priced: number;
    unknown: number;
    unavailable?: number;
    approx?: boolean;
    text: string;
};

export type CostEstimateTarget = {
    modelKey: string;
    kind: "image" | "video" | "audio";
    parameters?: Record<string, string>;
    referenceImages?: number;
    referenceVideos?: number;
    /** 参考视频总时长（秒），用于按生成 + 参考视频秒数计价的模型。 */
    referenceVideoSeconds?: number;
    /** 当输出时长跟随原视频（seconds=-1 或未指定）时用于估算的源视频秒数。 */
    sourceDurationSeconds?: number;
    /** 生成操作，如 inpaint、replace_element、style_transfer、draft_to_final。 */
    operation?: string;
    text?: string;
};

export type GenerationCostEstimate = {
    items: CostEstimate[];
    summary: CostSummary;
};

/** 只读估算：不联网、不扣费、不建任务。 */
export async function estimateGenerationCost(targets: CostEstimateTarget[], signal?: AbortSignal) {
    const response = await executeWorkspaceOperation<GenerationCostEstimate>("generation.estimate", { params: { targets } }, signal);
    return response.result;
}
