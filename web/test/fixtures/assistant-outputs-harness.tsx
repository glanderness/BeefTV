import { createRoot } from "react-dom/client";
import { useCanvasAssistant } from "@/pages/canvas/use-canvas-assistant";
import { CanvasAssistantTranscriptLog } from "@/pages/canvas/canvas-assistant-transcript";
import { configureApiRuntime } from "@/services/api/request";
import { hydrateModelConfig } from "@/services/model-config-repository";
import { setDirectMediaAssetsEnabled } from "@/services/media-asset-url";
import "@/pages/canvas/canvas-assistant-sidebar.css";
import { FeedbackProvider } from "@/components/ui/product/feedback";
configureApiRuntime(location.origin + "/api", "synthetic-output-desktop");
setDirectMediaAssetsEnabled(true);
await hydrateModelConfig();
function Harness() {
    const assistant = useCanvasAssistant({ canvasId: "output-canvas" });
    return <FeedbackProvider><main><button onClick={() => void assistant.send("合成短片", [])}>发送合成要求</button>
        <div className="canvas-assistant-thread">
            <CanvasAssistantTranscriptLog assistant={assistant} isPage readOnly={false} inputReady composerDisabled={false}
                slowStreamingHint={false} errorElement={null} onLocateNodes={() => {}} onRunProposal={() => {}} onPickEmptyDraft={() => {}} />
        </div>
    </main></FeedbackProvider>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
