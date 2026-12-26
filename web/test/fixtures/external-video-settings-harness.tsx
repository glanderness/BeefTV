import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ModelServiceEditor } from "../../src/pages/settings/model-service-editor";
import { createModelChannel, type ModelChannel } from "../../src/stores/use-config-store";
import { ensureModelProfilesWithUiDefaults } from "../../src/lib/model-protocols";
import { FeedbackProvider } from "@/components/ui/product/feedback";

function Harness() {
    const [saved, setSaved] = useState<ModelChannel>();
    const dark = new URLSearchParams(location.search).get("theme") === "dark";
    const inherited = new URLSearchParams(location.search).has("inherited");
    return <><FeedbackProvider>
        <ModelServiceEditor initial={createModelChannel({ name: "外接服务", baseUrl: "https://video.example.com/v1", apiKey: "fixture-key", models: inherited ? ["seedance-2.5"] : [], ...(inherited ? { interfaceType: "video-generations-json", modelProfiles: ensureModelProfilesWithUiDefaults(["seedance-2.5"], undefined) } : {}) })} onClose={() => {}} onSave={async (channel) => { setSaved(channel); }} />
        <output data-testid="saved-profile">{saved?.modelProfiles?.[0]?.protocol || "unsaved"}</output>
    </FeedbackProvider></>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
