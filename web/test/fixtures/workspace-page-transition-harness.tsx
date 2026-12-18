import { useState } from "react";
import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { router } from "@/router";
import "@/styles/globals/shell/workspace-motion-and-transitions.css";

function LocalSwitch() {
    const [value, setValue] = useState("a");
    const [pending, setPending] = useState(false);
    const ref = useWorkspaceSwitchFade(value, { pending });
    return <>
        {["a", "b", "c"].map(key => <button key={key} role="tab" aria-selected={value === key}
            onClick={() => setValue(key)}>{key}</button>)}
        <button onClick={() => setPending(!pending)}>pending</button>
        <div ref={ref} role="tabpanel"><input defaultValue="draft" />{value}</div>
    </>;
}

createRoot(document.getElementById("root")!).render(
    location.pathname === "/local-switch" ? <LocalSwitch /> : <RouterProvider router={router} />,
);
