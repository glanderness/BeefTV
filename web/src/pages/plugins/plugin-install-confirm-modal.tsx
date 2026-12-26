import { AlertTriangle } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { PluginArt } from "../extensions/plugin-cards";
import { AppModal } from "@/components/ui/product/app-modal";
import type { PluginInstallConfirmRequest } from "@/lib/plugins/plugin-types";
import type { BackendPlugin, PluginUpdateCheck } from "@/services/api/plugins";
import "./plugin-install-confirm.css";
import { Callout } from "@/components/ui/product/callout";
import { Checkbox } from "@/components/ui/base/checkbox";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Button } from "@/components/ui/base/buttons";
import { Input } from "@/components/ui/base/input";

/** 本地文件夹的绝对路径；其余来源是 npm 包名、地址或仓库。 */
export function isLocalFolderSource(source: string | undefined): boolean {
    return Boolean(source && /^([a-zA-Z]:)?[\\/]/.test(source));
}

// Requests come from plugins too, so nothing in them can waive the risk confirmation.
export function installSourceLabel(request: PluginInstallConfirmRequest): string {
    if (isLocalFolderSource(request.source)) return "本地目录";
    return /^(?:https?:|git[+:]|github:|git@)/i.test(request.source) ? "远程地址" : "npm 包";
}

/** 更新换的是另一份代码，和安装一样要确认。 */
export function pluginUpdateRequest(plugin: BackendPlugin, check?: PluginUpdateCheck): PluginInstallConfirmRequest {
    const notice = check?.updates.find((item) => item.id === plugin.manifest.id);
    return {
        source: plugin.packageSpec ?? plugin.manifest.id,
        name: plugin.manifest.name,
        version: notice ? `${notice.version} → ${notice.latest}` : plugin.manifest.version,
        author: plugin.manifest.author,
        description: plugin.manifest.description,
        isUpdate: true,
    };
}

type PluginInstallConfirmModalProps = {
    open: boolean;
    initialRequest?: PluginInstallConfirmRequest | null;
    loading?: boolean;
    onCancel: () => void;
    onConfirm: (request: PluginInstallConfirmRequest) => Promise<void> | void;
};

export function PluginInstallConfirmModal({ open, initialRequest, loading = false, onCancel, onConfirm }: PluginInstallConfirmModalProps) {
    const riskId = useId();
    const [installMode, setInstallMode] = useState<"npm" | "local">("npm");
    const [sourceInput, setSourceInput] = useState("");
    const [draftRequest, setDraftRequest] = useState<PluginInstallConfirmRequest | null>(initialRequest ?? null);
    const [riskAccepted, setRiskAccepted] = useState(false);
    const [error, setError] = useState("");

    const action = draftRequest?.isUpdate ? "更新" : "安装";
    const next = () => {
        if (sourceInput.trim()) setDraftRequest({ source: sourceInput.trim() });
    };
    const confirm = async () => {
        if (!draftRequest || !riskAccepted || loading) return;
        setError("");
        try {
            await onConfirm(draftRequest);
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : action + "插件失败，请稍后重试");
        }
    };

    useEffect(() => {
        setError("");
        setDraftRequest(initialRequest ?? null);
        setRiskAccepted(false);
        if (!initialRequest) setSourceInput("");
    }, [initialRequest, open]);

    const canConfirm = Boolean(draftRequest && riskAccepted);

    return (
        <AppModal
            variant="form"
            scrollBody
            className="plugin-install-dialog"
            width="min(488px, calc(100vw - 32px))"
            keyboard={!loading}
            closable={!loading}
            mask={{ closable: !loading }}
            title={draftRequest ? "确认" + action + "插件" : "安装插件"}
            open={open}
            centered
            footer={<>
                {draftRequest && !initialRequest && (
                    <Button className="plugin-install-back" variant="text" disabled={loading} onClick={() => {
                        setDraftRequest(null);
                        setError("");
                        setRiskAccepted(false);
                    }}>
                        返回修改
                    </Button>
                )}
                <Button variant="text" onClick={onCancel} disabled={loading}>取消</Button>
                {draftRequest ? (
                    <Button data-testid="plugin-install-submit" variant="primary" loading={loading} disabled={!canConfirm} onClick={() => void confirm()}>
                        {loading ? action + "中…" : "确认" + action}
                    </Button>
                ) : (
                    <Button variant="primary" disabled={!sourceInput.trim()} onClick={next}>下一步</Button>
                )}
            </>}
            destroyOnHidden
            onCancel={loading ? undefined : onCancel}
        >
            {!draftRequest ? (
                <div className="plugin-install-content">
                    <SegmentedControl aria-label="安装来源" value={installMode} onChange={(mode) => { setInstallMode(mode as "npm" | "local"); setSourceInput(""); }} options={[{ value: "npm", label: "npm 插件包" }, { value: "local", label: "本地目录" }]} />
                    <div className="plugin-install-field">
                        <span>{installMode === "npm" ? "插件包" : "目录路径"}</span>
                        <Input
                            onPressEnter={event => { if (!event.nativeEvent.isComposing) next(); }}
                            value={sourceInput}
                            onChange={(e) => setSourceInput(e.target.value)}
                            placeholder={installMode === "npm" ? "beeftv-plugin-example" : "/path/to/my-plugin"}
                            aria-label={installMode === "npm" ? "npm 插件包名" : "本地插件目录路径"}
                        />
                        <p className="plugin-install-hint">{installMode === "npm" ? "支持包名、指定版本或仓库地址" : "填写包含 package.json 的目录完整路径"}</p>
                    </div>
                </div>
            ) : (
                <div className="plugin-install-content" data-testid="plugin-install-confirm-body">
                    <div className="plugin-install-identity">
                        <PluginArt id={draftRequest.source} />
                        <div>
                            <div className="plugin-install-name">
                                <strong>{draftRequest.name || installSourceLabel(draftRequest)}</strong>
                                {draftRequest.version && <span>版本 {draftRequest.version}</span>}
                            </div>
                            <bdi className="plugin-install-source">{draftRequest.source}</bdi>
                        </div>
                    </div>
                    {draftRequest.description && <p className="plugin-install-description">{draftRequest.description}</p>}
                    <div className="plugin-install-notice" id={riskId}>
                        <AlertTriangle size={16} aria-hidden="true" />
                        <div>
                            <strong>插件代码未经 BeefTV 审核</strong>
                            <p>插件可读取 BeefTV 数据和本机保存的 API&nbsp;Key，也可调用付费生成服务，费用由你的账户承担。</p>
                        </div>
                    </div>
                    {error && <Callout tone="error" title={error} />}
                    <Checkbox
                        data-testid="plugin-install-confirm-checkbox"
                        aria-describedby={riskId}
                        checked={riskAccepted}
                        disabled={loading}
                        onChange={event => setRiskAccepted(event.target.checked)}
                    >
                        我了解风险，并信任此插件来源
                    </Checkbox>
                </div>
            )}
        </AppModal>
    );
}
