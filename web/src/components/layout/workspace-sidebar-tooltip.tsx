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


        >
            {children}
        </Tooltip>
    );
}
