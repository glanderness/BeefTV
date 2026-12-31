import { useEffect, useState } from "react";
import { Slider } from "@/components/ui/base/slider";

import {
    clampCloudSyncConcurrency,
    clampTaskWorkerConcurrency,
    MAX_CLOUD_SYNC_CONCURRENCY,
    MAX_TASK_WORKER_CONCURRENCY,
    MIN_CLOUD_SYNC_CONCURRENCY,
    MIN_TASK_WORKER_CONCURRENCY,
    normalizeCloudSyncConcurrency,
    normalizeTaskWorkerConcurrency,
} from "@/services/api/workspace-settings";
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";
import { InputNumber } from "@/components/ui/base/input";
import { useI18n } from "@/i18n";

const limits = {
    taskWorkerConcurrency: {
        labelZh: "同时生成任务数",
        labelEn: "Concurrent Generation Tasks",
        min: MIN_TASK_WORKER_CONCURRENCY,
        max: MAX_TASK_WORKER_CONCURRENCY,
        normalize: normalizeTaskWorkerConcurrency,
        clamp: clampTaskWorkerConcurrency,
    },
    cloudSyncConcurrency: {
        labelZh: "云同步并发数",
        labelEn: "Cloud Sync Concurrency",
        min: MIN_CLOUD_SYNC_CONCURRENCY,
        max: MAX_CLOUD_SYNC_CONCURRENCY,
        normalize: normalizeCloudSyncConcurrency,
        clamp: clampCloudSyncConcurrency,
    },
};

export function ConcurrencyRow({ setting }: { setting: keyof typeof limits }) {
    const { l } = useI18n();
    const { labelZh, labelEn, min, max, normalize, clamp } = limits[setting];
    const label = l(labelZh, labelEn);
    const failed = useWorkspaceSettingsStore(state => state.failedSettings.has(setting));
    const saved = useWorkspaceSettingsStore((state) => normalize(state.preferences[setting]));
    const update = useWorkspaceSettingsStore((state) => state.updateSettings);
    const [draft, setDraft] = useState<number | null>(saved);

    useEffect(() => setDraft(saved), [saved]);

    const commit = async (value: number) => {
        const next = clamp(value);
        setDraft(next);
        if (next === normalize(useWorkspaceSettingsStore.getState().preferences[setting])) return;
        const result = await update({ [setting]: next });
        if (!result) {
            setDraft(normalize(useWorkspaceSettingsStore.getState().preferences[setting]));
        }
    };

    const commitInput = ({ target }: { target: EventTarget }) => {
        if (!(target instanceof HTMLInputElement)) return;
        const raw = target.value.trim();
        const value = Number(raw);
        if (raw && Number.isFinite(value)) void commit(value);
        else setDraft(saved);
    };

    return (
        <div className="account-setting-row">
            <div>
                <h3>{label}</h3>
                {failed && <p role="alert" className="account-setting-error">{l("保存失败，请重试", "Failed to save. Please try again.")}</p>}
            </div>
            <div className="account-concurrency-controls">
                <Slider
                    className="account-concurrency-slider"
                    min={min}
                    max={max}
                    value={draft ?? saved}
                    ariaLabelForHandle={l(`${label}滑块`, `${label} slider`)}
                    ariaValueTextFormatterForHandle={(value) => l(`${value ?? saved} 个`, `${value ?? saved}`)}
                    tooltip={{ formatter: (value) => l(`${value ?? saved} 个`, `${value ?? saved}`) }}
                    onChange={setDraft}
                    onChangeComplete={(value) => void commit(value)}
                />
                <InputNumber<number>
                    className="account-concurrency-input"
                    aria-label={label}
                    min={min}
                    max={max}
                    precision={0}
                    changeOnWheel={false}
                    value={draft}
                    onChange={setDraft}
                    onStep={(value) => void commit(value)}
                    onBlur={commitInput}
                    onPressEnter={commitInput}
                />
                <span className="account-concurrency-unit">{l("个", "")}</span>
            </div>
        </div>
    );
}
