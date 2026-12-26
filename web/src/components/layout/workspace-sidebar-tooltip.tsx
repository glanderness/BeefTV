import type { ReactElement, ReactNode } from "react";
import { Tooltip } from "@/components/ui/base/tooltip";

export function WorkspaceSidebarTooltip({ children, title }: { children: ReactElement; title: ReactNode }) {
    return (
        <Tooltip
            title={title}
            placement="top"
            trigger={["hover", "focus"]}
            delay={150}
            closeDelay={100}
            shouldCloseOnPress={false}
            className="app-workspace-sidebar-tooltip"
            contentClassName="app-workspace-sidebar-tooltip-content"
        >
            {children}
        </Tooltip>
    );
}
