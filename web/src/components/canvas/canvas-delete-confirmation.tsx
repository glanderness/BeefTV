import { useRef, useState } from "react";
import { AppModal } from "@/components/ui/product/app-modal";

export function CanvasDeleteConfirmation({ title, description, onConfirm, onCancel }: {
    title: string;
    description: string;
    onConfirm: () => Promise<void>;
    onCancel: () => void;
}) {
    const busy = useRef(false);
    const [deleting, setDeleting] = useState(false);
    const [error, setError] = useState("");
    const confirm = async () => {
        if (busy.current) return;
        busy.current = true;
        setDeleting(true);
        setError("");
        try {
            await onConfirm();
            onCancel();
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "删除失败，请稍后重试");
        } finally {
            busy.current = false;
            setDeleting(false);
        }
    };
    return <AppModal variant="confirm" open title={title} closable={!deleting} keyboard={!deleting} maskClosable={!deleting}
        onCancel={() => { if (!busy.current) onCancel(); }}
        okText="删除" okButtonProps={{ danger: true }} confirmLoading={deleting} onOk={() => void confirm()}
        cancelText="取消" cancelButtonProps={{ disabled: deleting }}>
        <p className="text-sm text-foreground/60">{description}</p>
        {error ? <p role="alert" className="mt-3 text-sm">{error}</p> : null}
    </AppModal>;
}
