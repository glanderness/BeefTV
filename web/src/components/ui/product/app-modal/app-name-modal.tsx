import type { KeyboardEvent, ReactNode } from "react";
import { AppModal } from "./app-modal";
import { Input } from "@/components/ui/base/input";

/** 无动画时关闭会同步把焦点还给触发按钮，阻止同一次回车再次点击它。 */
export function submitDialogOnEnter(submit: () => void) {
    return (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) submit();
    };
}

type AppNameModalProps = {
    open: boolean;
    title: string;
    label: string;
    value: string;
    maxLength?: number;
    saving?: boolean;
    okText?: string;
    onChange: (value: string) => void;
    onSave: () => void;
    onCancel: () => void;
    children?: ReactNode;
};

export function AppNameModal({
    open, title, label, value, maxLength, saving, okText = "保存", onChange, onSave, onCancel, children,
}: AppNameModalProps) {
    const disabled = saving || !value.trim();
    const submit = () => {
        if (!disabled) onSave();
    };

    return (
        <AppModal
            variant="prompt"
            open={open}
            title={title}
            confirmLoading={saving}
            okButtonProps={{ disabled }}
            cancelButtonProps={{ disabled: saving }}
            okText={okText}
            cancelText="取消"
            onOk={submit}
            onCancel={() => { if (!saving) onCancel(); }}
        >
            <div className="grid gap-3">
                <label className="grid min-w-0 gap-1">
                    {children && <span className="text-xs text-muted-foreground">{label}</span>}
                    <Input
                        autoFocus
                        aria-label={label}
                        value={value}
                        maxLength={maxLength}
                        disabled={saving}
                        placeholder={`输入${label}`}
                        onFocus={(event) => event.currentTarget.select()}
                        onChange={(event) => onChange(event.target.value)}
                        onPressEnter={submitDialogOnEnter(submit)}
                    />
                </label>
                {children}
            </div>
        </AppModal>
    );
}
