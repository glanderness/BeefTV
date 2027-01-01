import { useEffect, useRef, useState } from "react";
import { Cloud } from "lucide-react";
import { DetailDrawer } from "@/components/ui/product/app-drawer";
import { StorageRow } from "./storage-layout";
import { getDesktopAppBinding, type ReferenceStorageConfig } from "@/services/desktop-runtime";
import { Callout } from "@/components/ui/product/callout";
import { Switch } from "@/components/ui/base/switch";
import { Button } from "@/components/ui/base/buttons";
import { Input, PasswordInput } from "@/components/ui/base/input";
import { useFeedback } from "@/components/ui/product/feedback";

const fieldsBeforeSecret = [
    ["endpoint", "S3 端点", "如 https://tos-s3-cn-beijing.volces.com 或 https://s3.cn-east-1.qiniucs.com"],
    ["bucket", "存储桶名称", "例如 beeftv-media（腾讯云 COS 须含 -APPID）"],
    ["region", "区域", "常见服务商留 auto 自动识别；也可手填如 cn-beijing / cn-east-1"],
    ["accessKeyId", "Access Key ID", "七牛云填 AccessKey；腾讯云 COS 填 SecretId"],
] as const;

const publicBaseField = ["publicBaseURL", "存储桶公网地址", "如 https://media.example.com（七牛云填已开启 HTTPS 的绑定域名）"] as const;

const EMPTY_CONFIG: ReferenceStorageConfig = {
    enabled: false, endpoint: "", bucket: "", region: "auto", accessKeyId: "", publicBaseURL: "", hasSecret: false,
};

export function ReferenceStoragePane({ binding = getDesktopAppBinding(), simulation = false }: { simulation?: boolean; binding?: ReturnType<typeof getDesktopAppBinding> }) {
    const { message, modal } = useFeedback();
    const [config, setConfig] = useState<ReferenceStorageConfig>(EMPTY_CONFIG);
    const [open, setOpen] = useState(false);
    const [saved, setSaved] = useState(config);
    const [secret, setSecret] = useState("");
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [confirmingClear, setConfirmingClear] = useState(false);
    const confirmingClearRef = useRef(false);
    const [testResult, setTestResult] = useState<{ success: boolean; detail: string } | null>(null);
    useEffect(() => {
        let active = true;
        void binding
            ?.ReferenceStorageSettings?.()
            .then((value) => {
                if (active) { setConfig(value); setSaved(value); }
            })
            .catch(() => {
                if (active) setLoadError(true);
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, [binding]);
    if (!binding?.SaveReferenceStorage && !binding?.ClearReferenceStorage) return null;
    const hasSavedConfig = loadError || saved.enabled || Boolean(saved.endpoint || saved.bucket || saved.accessKeyId || saved.publicBaseURL || saved.hasSecret);
    const canClear = Boolean(binding.ClearReferenceStorage || binding.SaveReferenceStorage);
    const save = async (test = false) => {
        setBusy(true);
        setTestResult(null);
        try {
            const value = await binding.SaveReferenceStorage!({ ...config, secretAccessKey: secret });
            setConfig(value);
            setSaved(value);
            setLoadError(false);
            setSecret("");
            if (test) {
                await binding.TestReferenceStorage!();
                setTestResult({ success: true, detail: simulation ? "仅模拟测试结果，未连接存储服务" : "上传、公开读取和测试文件清理均已通过" });
            } else message.success("云端素材库配置已保存");
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            if (test) setTestResult({ success: false, detail });
            else message.error(detail);
        } finally {
            setBusy(false);
        }
    };
    const clearConfig = async () => {
        setBusy(true);
        setTestResult(null);
        try {
            const value = binding.ClearReferenceStorage
                ? await binding.ClearReferenceStorage()
                : await binding.SaveReferenceStorage!({ ...EMPTY_CONFIG, secretAccessKey: "" });
            setConfig(value);
            setSaved(value);
            setLoadError(false);
            setSecret("");
            setOpen(false);
            message.success("云端素材库配置已删除");
        } catch (error) {
            message.error(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    };
    const confirmClear = () => {
        if (busy || confirmingClearRef.current) return;
        confirmingClearRef.current = true;
        setConfirmingClear(true);
        modal.confirm({
            title: "删除云端素材库配置？",
            content: "将清除本地保存的端点、存储桶及访问密钥并关闭自动上传。不会删除云端存储桶中已上传的文件。",
            okText: "确认删除",
            cancelText: "取消",
            okButtonProps: { danger: true },
            onOk: clearConfig,
            afterClose: () => {
                confirmingClearRef.current = false;
                setConfirmingClear(false);
            },
        });
    };
    return (
        <>
            <StorageRow name="云端素材库" value={loading ? "读取中…" : loadError ? "配置读取失败" : saved.enabled ? saved.bucket || "已启用" : hasSavedConfig ? "已保存 · 未启用" : "未启用"}
                action={<>
                    {!loading && hasSavedConfig && canClear && (
                        <Button size="sm" danger variant="text" aria-label="删除云端素材库配置" disabled={busy} onClick={confirmClear}>删除</Button>
                    )}
                    <Button size="sm" aria-label="配置云端素材库" onClick={() => setOpen(true)}>配置</Button>
                </>} />
            <DetailDrawer rootClassName="storage-drawer" icon={<Cloud size={22} />} title="云端素材库" open={open} busy={busy} keyboard={!busy && !confirmingClear} focusable={{ trap: !confirmingClear }} onClose={() => {
                setOpen(false);
                setConfig(saved);
                setSecret("");
                setTestResult(null);
            }} footer={<div className="storage-buttons">
                {!loading && hasSavedConfig && canClear && (
                    <Button danger className="mr-auto" aria-label="删除云端素材库配置" disabled={busy || loading} onClick={confirmClear}>删除配置</Button>
                )}
                {binding.TestReferenceStorage && <Button onClick={() => void save(true)} loading={busy} disabled={loading || !config.enabled}>保存并测试上传</Button>}
                {binding.SaveReferenceStorage && <Button variant="primary" aria-label="保存云端素材库配置" onClick={() => void save()} loading={busy} disabled={loading}>保存配置</Button>}
            </div>}>
                <div className="storage-detail-sections">
                    {simulation && <p role="note">桌面模拟 · 请勿输入真实密钥</p>}
                    <section className="storage-detail-card">
                        <label className="storage-detail-heading">
                            <span>生成时上传参考素材</span>
                            <Switch aria-label="生成时上传参考素材" checked={config.enabled} disabled={busy || loading} onChange={(enabled) => { setTestResult(null); setConfig((value) => ({ ...value, enabled })); }} />
                        </label>
                        <p className="storage-detail-note">仅在渠道需要公网地址时上传。原始素材保留在本机，存储和流量由服务商计费。</p>
                    </section>
                    <section className="storage-fields">
                        <h3>自定义对象存储</h3>
                        {fieldsBeforeSecret.map(([key, label, placeholder]) => (
                            <label key={key} className="block min-w-0 space-y-2 text-sm">
                                <span>{label}</span>
                                <Input aria-label={label} value={config[key]} placeholder={placeholder} disabled={busy || loading} autoComplete="off" onChange={(event) => { setTestResult(null); setConfig((value) => ({ ...value, [key]: event.target.value })); }} />
                            </label>
                        ))}
                        <label className="block min-w-0 space-y-2 text-sm">
                            <span>Secret Access Key</span>
                            <PasswordInput
                                aria-label="Secret Access Key"
                                value={secret}
                                autoComplete="new-password"
                                placeholder={config.hasSecret ? "已保存，留空保持" : "请输入访问密钥"}
                                disabled={busy || loading}
                                onChange={(event) => { setTestResult(null); setSecret(event.target.value); }}
                            />
                        </label>
                        <label className="block min-w-0 space-y-2 text-sm">
                            <span>{publicBaseField[1]}</span>
                            <Input aria-label={publicBaseField[1]} value={config[publicBaseField[0]]} placeholder={publicBaseField[2]} disabled={busy || loading} autoComplete="off" onChange={(event) => { setTestResult(null); setConfig((value) => ({ ...value, [publicBaseField[0]]: event.target.value })); }} />
                        </label>
                    </section>
                    {loadError ? (
                        <p role="alert" className="text-sm text-destructive">
                            已有云端素材库配置无法读取（如本机密钥已重置），可点击「删除配置」清除旧凭据，或重新填写完整配置与 Secret Key 后保存覆盖。
                        </p>
                    ) : null}
                    {testResult && <Callout tone={testResult.success ? "success" : "error"} title={testResult.success ? "存储测试通过" : "存储测试未通过"} >{testResult.detail}</Callout>}
                    <ul className="storage-detail-note list-disc space-y-1 pl-4">
                        <li><strong>前提：</strong>开启「公共读」（七牛云选「公开空间」）；「区域」留 <code>auto</code> 自动识别。</li>
                        <li><strong>火山引擎 TOS：</strong>端点 <code className="whitespace-nowrap">https://tos-s3-&lt;区域&gt;.volces.com</code>（勿填 <code className="whitespace-nowrap">tos-&lt;区域&gt;.volces.com</code>）；公网地址 <code className="whitespace-nowrap">https://&lt;桶名&gt;.tos-&lt;区域&gt;.volces.com</code> 或绑定域名。</li>
                        <li><strong>七牛云 Kodo：</strong>端点 <code className="whitespace-nowrap">https://s3.&lt;区域&gt;.qiniucs.com</code>（AK/SK 即 AccessKey / SecretKey）；公网地址须填已开启 HTTPS 的绑定域名。</li>
                        <li><strong>其他：</strong>腾讯云 COS 桶名须含 <code className="whitespace-nowrap">-APPID</code>；亦支持阿里云 OSS、<span className="whitespace-nowrap">华为云 OBS</span> 与 Cloudflare R2。</li>
                    </ul>
                    {!simulation && <p className="storage-detail-note">测试会上传图片，验证公开读取后删除，可能产生少量请求费用。</p>}
                </div>
            </DetailDrawer>
        </>
    );
}
