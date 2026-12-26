import { Table } from "antd";
import { AppModal } from "@/components/ui/product/app-modal";
import type { ColumnsType } from "antd/es/table";
import { ChevronDown, ChevronUp, Copy, Film, Image as ImageIcon, Link2, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { StoryboardAssetsCell } from "@/components/canvas/storyboard-assets-cell";
import { CheckboxGroup } from "@/components/ui/base/checkbox";
import { createStoryboardRow } from "@/lib/canvas/canvas-project-domain";
import { applyAssetsToStoryboardRows, collectSelectedBindableAssetNodes } from "@/lib/canvas/canvas-storyboard-assets";
import { resolveStoryboardVisibleColumns } from "@/lib/canvas/canvas-storyboard-columns";
import type { CanvasNodeData, StoryboardColumn, StoryboardRow, StoryboardVideoInputMode } from "@/types/canvas";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Tooltip } from "@/components/ui/base/tooltip";
import { Button } from "@/components/ui/base/buttons";
import { InputNumber, SearchInput, TextArea } from "@/components/ui/base/input";
import { useFeedback } from "@/components/ui/product/feedback";

const EMPTY_STORYBOARD_ROWS: StoryboardRow[] = [];

// 默认仅展示参与图片/视频生成的 7 个核心列；其余导演级字段按需在列选择器中勾选展开。
const columnOptions: Array<{ label: string; hint?: string; value: StoryboardColumn; width: number }> = [
    { label: "序号", value: "shotNumber", width: 56 },
    { label: "时长", value: "durationSeconds", width: 84 },
    { label: "画面描述", hint: "剧情概要备注", value: "plotDescription", width: 185 },
    { label: "台词/旁白", hint: "角色对白或旁白", value: "dialogue", width: 155 },
    { label: "图片提示词", hint: "用于生成分镜图/首帧", value: "imageGenerationPrompt", width: 210 },
    { label: "视频提示词", hint: "用于生成视频动态", value: "videoMotionPrompt", width: 210 },
    { label: "关联资产", hint: "角色/场景/道具/参考图/关键帧", value: "assets", width: 165 },
    { label: "景别", hint: "远/全/中/近/特写等构图景别", value: "shotSize", width: 110 },
    { label: "运镜", hint: "推拉摇移跟环绕等镜头运动", value: "camera", width: 140 },
    { label: "主体动态", hint: "角色或物体的核心动作变化", value: "motion", width: 150 },
    { label: "时间节拍", hint: "原片时间段或镜内节奏节点", value: "timeBeats", width: 120 },
    { label: "叙事意图", hint: "这一镜想传达的信息或作用", value: "narrativeIntent", width: 150 },
    { label: "观众视角", hint: "机位立场或观众代入角度", value: "viewerPOV", width: 140 },
    { label: "表演调度", hint: "站位、走位与互动关系", value: "performanceBlocking", width: 150 },
    { label: "情绪", hint: "本镜情绪基调与起伏", value: "emotion", width: 110 },
    { label: "光影氛围", hint: "色调、光源与环境氛围", value: "lightingAndAtmosphere", width: 160 },
    { label: "音效", hint: "拟音、环境声与配乐提示", value: "audioEffects", width: 150 },
    { label: "接戏状态", hint: "镜尾姿态/道具状态（和上一镜怎么衔接）", value: "continuityOut", width: 160 },
    { label: "负向约束", hint: "不希望画面出现的元素或穿帮", value: "negativePrompt", width: 160 },
];

export function resolveStoryboardGenerationRowIds(filteredRows: StoryboardRow[], selectedIds: string[]): string[] {
    if (selectedIds.length > 0) return selectedIds;
    return filteredRows.map((row) => row.id);
}

export function storyboardEditorImageButtonLabel(
    videoInputMode: StoryboardVideoInputMode,
    selectedCount: number,
    filteredCount: number,
): string {
    const noun = videoInputMode === "keyframe" ? "首帧" : "分镜图";
    if (selectedCount > 0) return `生成${noun} (${selectedCount})`;
    if (filteredCount > 0) return `生成全部${noun} (${filteredCount})`;
    return `生成${noun}`;
}

export function storyboardEditorVideoButtonLabel(
    videoInputMode: StoryboardVideoInputMode,
    selectedCount: number,
    filteredCount: number,
): string {
    if (videoInputMode === "keyframe") {
        if (selectedCount > 0) return `确认首帧并生成 (${selectedCount})`;
        if (filteredCount > 0) return `确认首帧并生成全部 (${filteredCount})`;
        return "确认首帧并生成";
    }
    if (selectedCount > 0) return `生成视频 (${selectedCount})`;
    if (filteredCount > 0) return `生成全部视频 (${filteredCount})`;
    return "生成视频";
}

export function CanvasScriptEditor({
    node,
    nodes,
    selectedCanvasNodeIds,
    readOnly = false,
    open,
    onClose,
    onUpdateRows,
    onVisibleColumnsChange,
    onGenerateImages,
    onGenerateVideos,
    onVideoInputModeChange,
}: {
    node: CanvasNodeData | null;
    nodes: CanvasNodeData[];
    selectedCanvasNodeIds?: Iterable<string>;
    readOnly?: boolean;
    open: boolean;
    onClose: () => void;
    onUpdateRows: (rows: StoryboardRow[]) => void;
    onVisibleColumnsChange: (columns: StoryboardColumn[]) => void;
    onGenerateImages: (rowIds: string[]) => void;
    onGenerateVideos: (rowIds: string[]) => void;
    onVideoInputModeChange: (mode: StoryboardVideoInputMode) => void;
}) {
    const { message } = useFeedback();
    const [query, setQuery] = useState("");
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const rows = node?.metadata?.storyboard?.rows || EMPTY_STORYBOARD_ROWS;
    const visibleColumns = resolveStoryboardVisibleColumns(node?.metadata?.storyboard?.visibleColumns, rows, node?.metadata?.storyboardVisibleColumnsCustomized);
    const videoInputMode = node?.metadata?.storyboardVideoInputMode || "direct";
    const nodeById = useMemo(() => new Map(nodes.map((item) => [item.id, item])), [nodes]);
    const selectedBindableNodes = useMemo(
        () => collectSelectedBindableAssetNodes(nodes, selectedCanvasNodeIds),
        [nodes, selectedCanvasNodeIds],
    );
    const filteredRows = useMemo(() => {
        const keyword = query.trim().toLowerCase();
        return keyword
            ? rows.filter((row) =>
                  [
                      row.plotDescription,
                      row.dialogue,
                      row.imageGenerationPrompt,
                      row.videoMotionPrompt,
                      row.shotSize,
                      row.camera,
                      row.motion,
                      row.timeBeats,
                      row.narrativeIntent,
                      row.viewerPOV,
                      row.performanceBlocking,
                      row.emotion,
                      row.lightingAndAtmosphere,
                      row.audioEffects,
                      row.continuityOut,
                      row.negativePrompt,
                      ...(row.assetBindings || []).map((binding) => nodeById.get(binding.nodeId)?.title || ""),
                  ].some((value) =>
                      String(value || "")
                          .toLowerCase()
                          .includes(keyword),
                  ),
              )
            : rows;
    }, [nodeById, query, rows]);
    useEffect(() => {
        setSelectedIds((current) => {
            const next = current.filter((id) => rows.some((row) => row.id === id));
            return next.length === current.length && next.every((id, index) => id === current[index]) ? current : next;
        });
    }, [rows]);
    const targetRowIds = useMemo(
        () => resolveStoryboardGenerationRowIds(filteredRows, selectedIds),
        [filteredRows, selectedIds],
    );
    const updateRow = (rowId: string, patch: Partial<StoryboardRow>) => onUpdateRows(rows.map((row) => (row.id === rowId ? { ...row, ...patch } : row)));
    const moveRow = (rowId: string, direction: -1 | 1) => {
        const index = rows.findIndex((row) => row.id === rowId);
        const nextIndex = index + direction;
        if (index < 0 || nextIndex < 0 || nextIndex >= rows.length) return;
        const next = [...rows];
        [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
        onUpdateRows(next.map((row, rowIndex) => ({ ...row, shotNumber: rowIndex + 1 })));
    };
    const duplicateRow = (row: StoryboardRow) => {
        const index = rows.findIndex((item) => item.id === row.id);
        const next = [...rows];
        next.splice(index + 1, 0, { ...row, id: `shot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, imageNodeId: undefined, videoNodeId: undefined, status: "idle" });
        onUpdateRows(next.map((item, rowIndex) => ({ ...item, shotNumber: rowIndex + 1 })));
    };
    const removeRow = (rowId: string) => onUpdateRows(rows.filter((row) => row.id !== rowId).map((row, index) => ({ ...row, shotNumber: index + 1 })));
    const bindSelectedAssetsToTargetRows = () => {
        if (!selectedBindableNodes.length || !targetRowIds.length) return;
        const result = applyAssetsToStoryboardRows(rows, targetRowIds, selectedBindableNodes);
        onUpdateRows(result.rows);
        if (result.updatedShotNumbers.length === 1) {
            message?.success?.(`已将 ${selectedBindableNodes.length} 个素材关联到第 ${result.updatedShotNumbers[0]} 镜`);
        } else if (result.updatedShotNumbers.length > 1) {
            message?.success?.(`已将 ${selectedBindableNodes.length} 个素材关联到 ${result.updatedShotNumbers.length} 个镜头`);
        }
    };

    const activeColumnOptions = columnOptions.filter((option) => visibleColumns.includes(option.value));
    const columns: ColumnsType<StoryboardRow> = activeColumnOptions.map((option) => ({
            title: option.hint ? (
                <Tooltip title={option.hint}>
                    <span className="inline-flex cursor-help items-center gap-1">{option.label}</span>
                </Tooltip>
            ) : option.label,
            dataIndex: option.value,
            key: option.value,
            width: option.width,
            fixed: option.value === "shotNumber" ? ("left" as const) : undefined,
            render: (_: unknown, row: StoryboardRow) =>
                option.value === "shotNumber" ? (
                    <span className="font-semibold tabular-nums">{row.shotNumber}</span>
                ) : option.value === "durationSeconds" ? (
                    <InputNumber className="w-full" min={1} max={60} disabled={readOnly} value={row.durationSeconds} suffix="s" onChange={(value) => updateRow(row.id, { durationSeconds: Number(value) || 1 })} />
                ) : option.value === "assets" ? (
                    <StoryboardAssetsCell
                        bindings={row.assetBindings || []}
                        nodes={nodes}
                        selectedCanvasNodeIds={selectedCanvasNodeIds}
                        onChange={readOnly ? undefined : (assetBindings) => updateRow(row.id, { assetBindings })}
                    />
                ) : (
                    <TextArea
                        autoSize={{ minRows: 1, maxRows: 4 }}
                        readOnly={readOnly}
                        value={String(row[option.value] || "")}
                        placeholder={`填写${option.label}`}
                        onChange={(event) => updateRow(row.id, { [option.value]: event.target.value } as Partial<StoryboardRow>)}
                    />
                ),
        }));
    columns.push({
        title: "操作",
        key: "actions",
        dataIndex: "shotNumber",
        width: 128,
        fixed: "right" as const,
        render: (_: unknown, row: StoryboardRow) => (
            <div className="flex gap-0.5">
                <SmallButton title="上移" disabled={readOnly} onClick={() => moveRow(row.id, -1)}>
                    <ChevronUp className="size-3.5" />
                </SmallButton>
                <SmallButton title="下移" disabled={readOnly} onClick={() => moveRow(row.id, 1)}>
                    <ChevronDown className="size-3.5" />
                </SmallButton>
                <SmallButton title="复制" disabled={readOnly} onClick={() => duplicateRow(row)}>
                    <Copy className="size-3.5" />
                </SmallButton>
                <SmallButton title="删除" disabled={readOnly} onClick={() => removeRow(row.id)}>
                    <Trash2 className="size-3.5" />
                </SmallButton>
            </div>
        ),
    });
    const tableScrollX = (readOnly ? 0 : 40) + activeColumnOptions.reduce((sum, item) => sum + item.width, 0) + 128;

    return (
        <AppModal stageDocked title={node?.title || "分镜脚本"} open={open} onCancel={onClose} footer={null} width="min(1480px, calc(100vw - 40px))">
            <div data-agent-quote-source={`分镜脚本「${node?.title || "分镜脚本"}」`} data-agent-quote-kind="text" data-agent-quote-node-id={node?.id || ""}>
            <div className="mb-3 flex flex-wrap items-center gap-2">
                <SearchInput className="w-64" allowClear placeholder="筛选画面、台词、提示词或导演字段" value={query} onChange={(event) => setQuery(event.target.value)} />
                <CheckboxGroup className="script-column-picker" options={columnOptions.map(({ label, value }) => ({ label, value }))} value={visibleColumns} onChange={(values) => onVisibleColumnsChange(values)} />
                <span className="min-w-0 flex-1" />
                {!readOnly && selectedBindableNodes.length > 0 && targetRowIds.length > 0 ? (
                    <Button icon={<Link2 className="size-4" />} onClick={bindSelectedAssetsToTargetRows}>
                        关联已选素材 ({selectedBindableNodes.length})
                    </Button>
                ) : null}
                <Button icon={<Plus className="size-4" />} disabled={readOnly} onClick={() => onUpdateRows([...rows, createStoryboardRow(rows.length + 1)])}>
                    新增镜头
                </Button>
                <Tooltip title={videoInputMode === "keyframe" ? "按图片提示词为目标镜头生成首帧图，确认后再用于生成视频" : "按图片提示词为目标镜头生成分镜参考图"}>
                    <Button icon={<ImageIcon className="size-4" />} disabled={readOnly || !targetRowIds.length} onClick={() => onGenerateImages(targetRowIds)}>
                        {storyboardEditorImageButtonLabel(videoInputMode, selectedIds.length, filteredRows.length)}
                    </Button>
                </Tooltip>
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-foreground/[0.03] p-1">
                    <Tooltip title={videoInputMode === "keyframe" ? "先做首帧：点击右侧按钮时，会基于已生成的首帧图生成视频" : "直接生成：点击右侧按钮时，直接根据视频提示词和关联资产生成视频"}>
                        <SegmentedControl<StoryboardVideoInputMode>
                            size="sm"
                            disabled={readOnly}
                            value={videoInputMode}
                            options={[
                                { value: "direct", label: "直接生成" },
                                { value: "keyframe", label: "先做首帧" },
                            ]}
                            onChange={onVideoInputModeChange}
                        />
                    </Tooltip>
                    <Button variant="primary" size="sm" icon={<Film className="size-3.5" />} disabled={readOnly || !targetRowIds.length} onClick={() => onGenerateVideos(targetRowIds)}>
                        {storyboardEditorVideoButtonLabel(videoInputMode, selectedIds.length, filteredRows.length)}
                    </Button>
                </div>
            </div>
            <Table<StoryboardRow>
                rowKey="id"
                size="small"
                bordered
                sticky
                pagination={false}
                scroll={{ x: tableScrollX, y: "calc(78vh - 170px)" }}
                dataSource={filteredRows}
                columns={columns}
                rowSelection={readOnly ? undefined : { selectedRowKeys: selectedIds, onChange: (keys) => setSelectedIds(keys.map(String)) }}
            />
            </div>
        </AppModal>
    );
}

function SmallButton({ title, children, onClick, disabled }: { title: string; children: ReactNode; onClick: () => void; disabled?: boolean }) {
    return (
        <button
            type="button"
            disabled={disabled}
            className="grid size-7 shrink-0 place-items-center rounded opacity-65 transition enabled:hover:bg-black/5 enabled:hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-25 dark:enabled:hover:bg-white/10"
            title={title}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                onClick();
            }}
        >
            {children}
        </button>
    );
}
