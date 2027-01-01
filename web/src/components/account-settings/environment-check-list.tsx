import { useI18n } from "@/i18n";
import type { EnvironmentCheck } from "@/services/diagnostics/environment-check";

const priority = { error: 0, warning: 1, unknown: 2, repaired: 3, pass: 4, skipped: 5 };

export function EnvironmentCheckList({ checks, busy }: { checks: EnvironmentCheck[]; busy: boolean }) {
    const { l } = useI18n();
    const labels: Record<EnvironmentCheck["status"], string> = {
        pass: l("正常", "OK"),
        warning: l("需留意", "Warning"),
        error: l("需处理", "Error"),
        repaired: l("已修复", "Repaired"),
        skipped: l("可选", "Optional"),
        unknown: l("未确认", "Unverified"),
    };
    const ordered = [...checks].sort((a, b) => priority[a.status] - priority[b.status]);
    return (
        <ul className="divide-y divide-foreground/10 text-xs [overflow-wrap:anywhere]" aria-busy={busy}>
            {ordered.map(({ id, title, status, detail }) => (
                <li key={id} className="py-3 last:pb-0">
                    <div className="flex items-center justify-between gap-3">
                        <span className="font-medium">{title}</span>
                        <span className={status === "error" ? "shrink-0 text-destructive" : "shrink-0 text-foreground/70"}>
                            {labels[status]}
                        </span>
                    </div>
                    {status !== "pass" && detail && <p className="mt-1 leading-5 text-foreground/70">{detail}</p>}
                </li>
            ))}
        </ul>
    );
}
