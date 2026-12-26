import { useQuery } from "@tanstack/react-query";
import { Alert, App, Button, InputNumber, Segmented } from "antd";
import { ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";

import { TableSurface } from "@/components/layout/workspace-page";
import {
    getExternalAgentGuardrails,
    updateExternalAgentGuardrails,
    type ExternalGuardrailMode,
} from "@/services/api/agent-guardrails";
import { ApiError } from "@/services/api/request";

const GUARDRAILS_QUERY_KEY = ["agent-clients", "guardrails"] as const;
const RECOMMENDED_PER_CALL_CNY = 20;
const RECOMMENDED_DAILY_CNY = 100;
const QUICK_PRESET_VALUES = [20, 50, 100, 0] as const;

export function isExternalGuardrailUnguarded(
    mode: ExternalGuardrailMode,
    maxPerCallCny: number,
    dailyBudgetCny: number,
): boolean {
    return mode === "allow" && (maxPerCallCny || 0) === 0 && (dailyBudgetCny || 0) === 0;
}

export function ExternalGuardrailSection() {
    const { message } = App.useApp();
    const [mode, setMode] = useState<ExternalGuardrailMode>("allow");
    const [maxPerCallCny, setMaxPerCallCny] = useState<number>(0);
    const [dailyBudgetCny, setDailyBudgetCny] = useState<number>(0);
    const [saveFailed, setSaveFailed] = useState(false);
    const [saving, setSaving] = useState(false);

    const query = useQuery({
        queryKey: GUARDRAILS_QUERY_KEY,
        queryFn: ({ signal }) => getExternalAgentGuardrails(signal),
        retry: false,
    });

    useEffect(() => {
        if (!query.data) return;
        setMode(query.data.mode);
        setMaxPerCallCny(query.data.maxPerCallCny || 0);
        setDailyBudgetCny(query.data.dailyBudgetCny || 0);
    }, [query.data]);

    if (query.error instanceof ApiError && (query.error.status === 404 || query.error.status === 403)) {
        return null;
    }

    if (!query.data) {
        return (
            <section className="agent-external-mcp" aria-label="付费生成限制">
                <p role="status" className="agent-external-mcp-empty">
                    {query.isPending ? "正在读取付费生成限制…" : "无法读取付费生成限制"}
                    {query.isError && <Button type="link" onClick={() => void query.refetch()}>重试</Button>}
                </p>
            </section>
        );
    }

    const dirty = Boolean(
        query.data && (
            query.data.mode !== mode
            || (query.data.maxPerCallCny || 0) !== (maxPerCallCny || 0)
            || (query.data.dailyBudgetCny || 0) !== (dailyBudgetCny || 0)
        ),
    );

    const persistGuardrails = async (next: { mode: ExternalGuardrailMode; maxPerCallCny: number; dailyBudgetCny: number }, successText: string) => {
        setSaveFailed(false);
        setSaving(true);
        try {
            const saved = await updateExternalAgentGuardrails(next);
            setMode(saved.mode);
            setMaxPerCallCny(saved.maxPerCallCny || 0);
            setDailyBudgetCny(saved.dailyBudgetCny || 0);
            message.success(successText);
            await query.refetch();
        } catch {
            setSaveFailed(true);
        } finally {
            setSaving(false);
        }
    };

    const handleSave = () => persistGuardrails({
        mode,
        maxPerCallCny: Number(maxPerCallCny || 0),
        dailyBudgetCny: Number(dailyBudgetCny || 0),
    }, "已更新付费生成限制");

    const handleApplyRecommended = () => {
        setMode("allow");
        setMaxPerCallCny(RECOMMENDED_PER_CALL_CNY);
        setDailyBudgetCny(RECOMMENDED_DAILY_CNY);
        return persistGuardrails({
            mode: "allow",
            maxPerCallCny: RECOMMENDED_PER_CALL_CNY,
            dailyBudgetCny: RECOMMENDED_DAILY_CNY,
        }, "已套用推荐护栏（单次 ¥20 / 每日 ¥100）");
    };

    const todaySpent = query.data?.todaySpentCny ?? 0;
    const unguarded = isExternalGuardrailUnguarded(mode, maxPerCallCny, dailyBudgetCny);

    return (
        <section className="agent-external-mcp" aria-labelledby="external-agent-guardrails-heading">
            <div className="agent-external-mcp-header">
                <h2 id="external-agent-guardrails-heading" className="inline-flex items-center gap-2">
                    <ShieldCheck size={16} aria-hidden="true" />
                    付费生成限制
                </h2>
                <div className="agent-external-mcp-actions">
                    <span className="text-xs text-[var(--user-ink-muted)]" style={{ fontVariantNumeric: "tabular-nums" }}>
                        今日预估 ¥{todaySpent.toFixed(2)}
                    </span>
                    <Button
                        size="small"
                        type={dirty ? "primary" : "default"}
                        disabled={!dirty}
                        loading={saving}
                        onClick={() => void handleSave()}
                    >
                        保存设置
                    </Button>
                </div>
            </div>
            {saveFailed && <p role="alert" className="text-sm text-destructive">付费生成限制保存失败，请重试</p>}
            <TableSurface>
                <div className="grid gap-4 p-4 sm:px-5">
                    {unguarded ? (
                        <Alert
                            type="warning"
                            showIcon
                            message="当前未设置单次与每日消费上限"
                            description="外部工具调用付费模型时将不会自动拦截。建议一键启用推荐护栏以控制误操作支出。"
                            action={(
                                <Button
                                    size="small"
                                    type="primary"
                                    loading={saving}
                                    onClick={() => void handleApplyRecommended()}
                                >
                                    套用推荐护栏（单次 ¥20 / 每日 ¥100）
                                </Button>
                            )}
                        />
                    ) : null}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="grid gap-0.5">
                            <span className="text-sm font-medium text-[var(--user-ink)]">外部工具权限</span>
                            <span className="text-xs text-[var(--user-ink-muted)]">
                                操作由外部客户端审批
                            </span>
                        </div>
                        <Segmented<ExternalGuardrailMode>
                            aria-label="外部工具权限"
                            value={mode}
                            onChange={setMode}
                            options={[
                                { value: "allow", label: "允许直接生成" },
                                { value: "propose_only", label: "仅允许提草稿" },
                            ]}
                        />
                    </div>
                    {mode === "allow" ? (
                        <div className="grid gap-3 sm:grid-cols-2 border-t border-[var(--border)] pt-4">
                            <div className="grid gap-1.5">
                                <label className="grid gap-1.5 text-xs font-medium text-[var(--user-ink)]">
                                    <span>单次上限（0 不限）</span>
                                    <InputNumber
                                        min={0}
                                        max={10000}
                                        step={1}
                                        precision={2}
                                        value={maxPerCallCny}
                                        prefix="¥"
                                        style={{ width: "100%" }}
                                        onChange={(value) => setMaxPerCallCny(Number(value ?? 0))}
                                    />
                                </label>
                                <div className="flex flex-wrap gap-1.5" role="group" aria-label="单次上限快捷预设">
                                    {QUICK_PRESET_VALUES.map((preset) => (
                                        <button
                                            key={preset}
                                            type="button"
                                            className={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
                                                maxPerCallCny === preset
                                                    ? "border-[var(--user-ink)] bg-[var(--user-ink)] text-[var(--background)]"
                                                    : "border-[var(--border)] bg-transparent text-[var(--user-ink-muted)] hover:text-[var(--user-ink)]"
                                            }`}
                                            onClick={() => setMaxPerCallCny(preset)}
                                        >
                                            {preset === 0 ? "不限" : `¥${preset}`}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div className="grid gap-1.5">
                                <label className="grid gap-1.5 text-xs font-medium text-[var(--user-ink)]">
                                    <span>每日上限（0 不限）</span>
                                    <InputNumber
                                        min={0}
                                        max={100000}
                                        step={5}
                                        precision={2}
                                        value={dailyBudgetCny}
                                        prefix="¥"
                                        style={{ width: "100%" }}
                                        onChange={(value) => setDailyBudgetCny(Number(value ?? 0))}
                                    />
                                </label>
                                <div className="flex flex-wrap gap-1.5" role="group" aria-label="每日上限快捷预设">
                                    {QUICK_PRESET_VALUES.map((preset) => (
                                        <button
                                            key={preset}
                                            type="button"
                                            className={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
                                                dailyBudgetCny === preset
                                                    ? "border-[var(--user-ink)] bg-[var(--user-ink)] text-[var(--background)]"
                                                    : "border-[var(--border)] bg-transparent text-[var(--user-ink-muted)] hover:text-[var(--user-ink)]"
                                            }`}
                                            onClick={() => setDailyBudgetCny(preset)}
                                        >
                                            {preset === 0 ? "不限" : `¥${preset}`}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                    ) : null}
                </div>
            </TableSurface>
        </section>
    );
}
