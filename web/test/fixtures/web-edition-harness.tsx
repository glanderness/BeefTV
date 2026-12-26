import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfigProvider } from "antd";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";

import { WorkspaceSettingsModalHost } from "@/components/account-settings/account-settings-modal";
import { BeefTVConnectionProvider } from "@/components/layout/beeftv-connection-provider";
import { WorkspaceSidebarAccount } from "@/components/layout/workspace-sidebar-account";
import { ModelPicker } from "@/components/model-picker";
import { WorkspaceBootstrapHydrator } from "@/components/workspace/workspace-bootstrap-hydrator";
import { getWorkspaceAntThemeConfig } from "@/lib/app-theme";
import { useEffectiveConfig } from "@/stores/use-config-store";
import { useSettingsModalStore } from "@/stores/use-settings-modal-store";
import { Button } from "@/components/ui/base/buttons";
import { FeedbackProvider } from "@/components/ui/product/feedback";

function WebEditionShell() {
    const openSettings = useSettingsModalStore((state) => state.openSettings);
    const config = useEffectiveConfig();
    return (
        <div className="p-6">
            <div data-testid="web-workspace-ready">已进入网页版创作工作区</div>
            <div className="mt-4 flex items-center gap-3">
                <WorkspaceSidebarAccount collapsed={false} />
                <Button onClick={() => openSettings("account")}>打开设置中心</Button>
                <div data-testid="web-harness-creation-picker">
                    <ModelPicker config={config} capability="image" variant="creation" placeholder="创建生图模型" value="" onChange={() => {}} />
                </div>
                <div data-testid="web-harness-canvas-picker">
                    <ModelPicker config={config} capability="image" variant="canvas" placeholder="画布生图模型" value="" onChange={() => {}} />
                </div>
            </div>
            <WorkspaceSettingsModalHost />
        </div>
    );
}

const queryClient = new QueryClient({
    defaultOptions: {
        queries: { retry: false },
    },
});

createRoot(document.getElementById("root")!).render(
    <ConfigProvider theme={getWorkspaceAntThemeConfig()}>
        <FeedbackProvider>
            <QueryClientProvider client={queryClient}>
                <MemoryRouter>
                    <WorkspaceBootstrapHydrator>
                        <BeefTVConnectionProvider>
                            <WebEditionShell />
                        </BeefTVConnectionProvider>
                    </WorkspaceBootstrapHydrator>
                </MemoryRouter>
            </QueryClientProvider>
        </FeedbackProvider>
    </ConfigProvider>,
);
