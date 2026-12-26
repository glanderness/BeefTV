import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConfigProvider, theme } from "antd";
import { AppChangelogDialog } from "@/components/layout/app-changelog-dialog";
import { ExpandableSearch } from "@/components/layout/expandable-search";
import "@/styles/workspace-product.css";
import { FeedbackProvider } from "@/components/ui/product/feedback";

function Harness() {
    const [value, setValue] = useState("");
    const [dark, setDark] = useState(false);
    const [notesOpen, setNotesOpen] = useState(false);
    const [restart, setRestart] = useState(false);
    const pending = new URLSearchParams(location.search).has("pending");
    return <ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm }}><FeedbackProvider>
        <main style={{ padding: 20, width: "100%", boxSizing: "border-box", background: dark ? "#141414" : "#fff" }}>
            <ExpandableSearch value={value} onChange={setValue} placeholder="搜索项目" />
            <output>{value}</output>
            <button onClick={() => setDark(!dark)}>切换主题</button>
            <button onClick={() => setNotesOpen(true)}>更新日志</button>
            {restart && <span>已请求重启</span>}
            <AppChangelogDialog
                open={notesOpen}
                onClose={() => setNotesOpen(false)}
                mode={pending ? "pending-update" : "changelog"}
                pendingRelease={pending ? { version: "v99.0.0", notes: "- 修复导入问题" } : null}
                onRestartUpdate={() => setRestart(true)}
            />
        </main>
    </FeedbackProvider></ConfigProvider>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
