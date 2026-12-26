import { useState } from "react";
import { AppNameModal, appModalDefaults } from "../../src/components/ui/product/app-modal";
import { RecycleBinDialog } from "../../src/components/canvas/recycle-bin-dialog";
import { useCanvasHistoryStore } from "../../src/stores/canvas/use-canvas-history-store";
import { createRoot } from "react-dom/client";
import { ConfigProvider } from "antd";
import { CanvasDeleteProjectsDialog } from "../../src/components/canvas/canvas-delete-projects-dialog";
import { useCanvasUiStore } from "../../src/stores/canvas/use-canvas-ui-store";
import { setActiveUserScope } from "../../src/lib/user-scope";
import { FeedbackProvider, useFeedback } from "@/components/ui/product/feedback";

setActiveUserScope("owner-a");
(window as any).__deletion = {
    select: (ids: string[]) => useCanvasUiStore.getState().setDeleteProjectIds(ids),
};
function DialogExamples() {
    const { modal } = useFeedback();
    const [name, setName] = useState("示例");
    const [editing, setEditing] = useState(false);
    const [recycling, setRecycling] = useState(false);
    return <>
        <button onClick={() => setEditing(true)}>改名</button>
        <AppNameModal open={editing} title="命名项目" label="项目名称" value={name} onChange={setName} onSave={() => setEditing(false)} onCancel={() => setEditing(false)} />
        <button onClick={() => modal.confirm({ title: "清空记录？", content: "此操作不可撤销", okText: "清空", cancelText: "取消", okButtonProps: { danger: true } })}>打开确认</button>
        <button onClick={() => {
            useCanvasHistoryStore.setState({ deletedProjects: [{ id: "test", title: "样片", deletedAt: "", createdAt: "", updatedAt: "", nodeCount: 0 }] });
            setRecycling(true);
        }}>打开回收站</button>
        <RecycleBinDialog open={recycling} onClose={() => setRecycling(false)} />
    </>;
}

function Harness() {
    const ids = useCanvasUiStore(state => state.deleteProjectIds);
    const motion = new URLSearchParams(window.location.search).has("motion");
    return <ConfigProvider theme={{ token: { motion } }} modal={appModalDefaults}><FeedbackProvider><DialogExamples /><button onClick={() => useCanvasUiStore.getState().setDeleteProjectIds(["c1"])}>删除单个</button>
        <button onClick={() => useCanvasUiStore.getState().setDeleteProjectIds(["c1", "c2"])}>批量删除</button>
        {ids.length ? <CanvasDeleteProjectsDialog /> : null}</FeedbackProvider></ConfigProvider>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
