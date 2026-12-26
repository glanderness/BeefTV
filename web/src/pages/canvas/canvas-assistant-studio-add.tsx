import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { ChevronLeft, ChevronRight, FolderUp, ImagePlus, Images, LayoutTemplate, Plus, Sparkles, Upload } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { anchorLaunchpadMenu, launchpadMenuAnchorProps, launchpadMenuFade, launchpadMenuStart, useAssistantMenuPanel } from "./canvas-assistant-launchpad-menu";
import "./canvas-assistant-studio-add.css";

type Props = {
    launchpad: boolean;
    stackSkills?: boolean;
    disabled: boolean;
    filesDisabled: boolean;
    onFiles?: () => void;
    onFolder?: () => void;
    onLibrary?: () => void;
    onSkills?: () => void;
    renderSkills?: (close: () => void) => ReactNode;
    onTemplates?: () => void;
    renderTemplates?: (close: () => void) => ReactNode;
    onCanvas?: () => void;
};

export function CanvasAssistantStudioAdd({ launchpad, stackSkills, disabled, filesDisabled, onFiles, onFolder, onLibrary, onSkills, renderSkills, onTemplates, renderTemplates, onCanvas }: Props) {
    const [pane, setPane] = useState<"add" | "templates" | "skills" | null>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const menuFocusFrame = useRef(0);
    const open = pane !== null && !disabled;
    const setAddPanel = useAssistantMenuPanel(open, triggerRef, launchpad);
    const focusAddMenu = useCallback((node: HTMLDivElement | null) => {
        cancelAnimationFrame(menuFocusFrame.current);
        if (!node || pane !== "add" || disabled) return;
        menuFocusFrame.current = requestAnimationFrame(() => {
            node.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus({ preventScroll: true });
        });
    }, [pane, disabled]);
    const close = () => {
        setPane(null);
        triggerRef.current?.focus({ preventScroll: true });
    };
    const items: MenuProps["items"] = [];
    const actions: Record<string, () => void> = {};
    if (onFiles) {
        items.push({ key: "files", label: "文件和素材", icon: <Upload size={16} />, disabled: filesDisabled });
        actions.files = onFiles;
    }
    if (onFolder) {
        items.push({ key: "folder", label: "文件夹", icon: <FolderUp size={16} />, disabled: filesDisabled });
        actions.folder = onFolder;
    }
    if (onLibrary) {
        items.push({ key: "library", label: "资产库", icon: <Images size={16} /> });
        actions.library = onLibrary;
    }
    if (onCanvas) {
        items.push({ key: "canvas", label: "引用画布素材", icon: <ImagePlus size={16} /> });
        actions.canvas = onCanvas;
    }
    const hasTemplates = Boolean(renderTemplates);
    const hasSkills = Boolean(onSkills && renderSkills);
    if (hasTemplates || hasSkills) {
        items.push({ type: "divider" });
    }
    if (hasTemplates) {
        items.push({
            key: "templates",
            label: <span className="canvas-assistant-add-skill-label">模版<ChevronRight size={14} aria-hidden="true" /></span>,
            icon: <LayoutTemplate size={16} />,
        });
    }
    if (hasSkills) {
        items.push({ key: "skills", label: <span className="canvas-assistant-add-skill-label">技能<ChevronRight size={14} aria-hidden="true" /></span>, icon: <Sparkles size={16} /> });
    }
    if (!items.length) return null;

    const menu = (
        <Dropdown open={open} classNames={{ root: "app-menu-popup" }} onOpenChange={(next, info) => {
            if (info.source === "trigger") setPane(next && !disabled ? "add" : null);
        }} trigger={["click"]} placement={launchpad ? "bottomLeft" : "topLeft"}
        {...(launchpad ? launchpadMenuAnchorProps : undefined)}
        styles={launchpad ? { root: launchpadMenuStart } : undefined}
        transitionName={launchpad ? launchpadMenuFade : undefined}
        popupRender={(menu) => (
            <div ref={setAddPanel} className="canvas-assistant-studio-add-popover" data-launchpad={launchpad ? "true" : undefined} data-stack-skills={stackSkills ? "true" : undefined} data-pane={pane ?? undefined} onKeyDownCapture={event => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                close();
            }}>
                <div ref={focusAddMenu} className="canvas-assistant-studio-add-popup">
                    {menu}
                </div>
                {pane === "templates" && renderTemplates ? <div className="canvas-assistant-studio-skill-popup app-menu-surface workspace-popup-enter" onKeyDown={event => {
                    if (event.key === "Tab") event.stopPropagation();
                }}>
                    <button type="button" className="canvas-assistant-studio-skill-back" onClick={() => setPane("add")}><ChevronLeft size={15} aria-hidden="true" />添加</button>
                    {renderTemplates(close)}
                </div> : null}
                {pane === "skills" && renderSkills ? <div className="canvas-assistant-studio-skill-popup app-menu-surface workspace-popup-enter" onKeyDown={event => {
                    // Dropdown's global Tab handler otherwise sends focus back to the trigger.
                    if (event.key === "Tab") event.stopPropagation();
                }}>
                    <button type="button" className="canvas-assistant-studio-skill-back" onClick={() => setPane("add")}><ChevronLeft size={15} aria-hidden="true" />添加素材</button>
                    {renderSkills(close)}
                </div> : null}
            </div>
        )} menu={{
            className: "app-menu-surface",
            items,
            selectedKeys: pane === "templates" ? ["templates"] : pane === "skills" ? ["skills"] : [],
            onClick: ({ key }) => {
                if (key === "templates") {
                    setPane("templates");
                    onTemplates?.();
                    return;
                }
                if (key === "skills") {
                    setPane("skills");
                    onSkills?.();
                    return;
                }
                setPane(null);
                actions[key]?.();
            },
        }}>
            <button ref={triggerRef} type="button" className="canvas-assistant-studio-add" aria-haspopup="menu" aria-expanded={open} aria-label="添加素材或技能" disabled={disabled}>
                <Plus size={16} aria-hidden="true" />
            </button>
        </Dropdown>
    );
    return anchorLaunchpadMenu(launchpad, menu);
}
