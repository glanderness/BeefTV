import {
    useCallback,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type CSSProperties,
    type KeyboardEvent,
    type ReactNode,
} from "react";
import { cn } from "@/lib/utils";
import "./tabs.css";

export type TabsSize = "small" | "middle" | "large";

export interface TabItem {
    key: string;
    label: ReactNode;
    children?: ReactNode;
    disabled?: boolean;
    forceRender?: boolean;
}

export interface TabsProps {
    items?: TabItem[];
    activeKey?: string;
    defaultActiveKey?: string;
    onChange?: (activeKey: string) => void;
    size?: TabsSize;
    animated?: boolean;
    tabBarGutter?: number;
    className?: string;
    style?: CSSProperties;
}

export function Tabs(rawProps: TabsProps) {
    const {
        items = [],
        activeKey: controlledKey,
        defaultActiveKey,
        onChange,
        size = "middle",
        animated = true,
        tabBarGutter,
        className,
        style,
    } = rawProps;

    const baseId = useId();
    const isControlled = Object.prototype.hasOwnProperty.call(rawProps, "activeKey");
    const firstKey = items[0]?.key ?? "";
    const [uncontrolledKey, setUncontrolledKey] = useState<string>(defaultActiveKey ?? firstKey);
    const activeKey = isControlled ? (controlledKey ?? firstKey) : uncontrolledKey;

    const navListRef = useRef<HTMLDivElement | null>(null);
    const tabRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
    const [inkStyle, setInkStyle] = useState<{ left: number; width: number; ready: boolean }>({
        left: 0,
        width: 0,
        ready: false,
    });

    const measureInkBar = useCallback(() => {
        const list = navListRef.current;
        const activeButton = tabRefs.current.get(activeKey);
        if (!list || !activeButton) {
            setInkStyle((prev) => (prev.ready ? { left: 0, width: 0, ready: false } : prev));
            return;
        }
        const listRect = list.getBoundingClientRect();
        const buttonRect = activeButton.getBoundingClientRect();
        const nextLeft = buttonRect.left - listRect.left;
        const nextWidth = buttonRect.width;
        setInkStyle((prev) => {
            if (prev.ready && Math.abs(prev.left - nextLeft) < 0.25 && Math.abs(prev.width - nextWidth) < 0.25) {
                return prev;
            }
            return { left: nextLeft, width: nextWidth, ready: true };
        });
    }, [activeKey]);

    useLayoutEffect(() => {
        measureInkBar();
        const list = navListRef.current;
        if (!list || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(() => measureInkBar());
        observer.observe(list);
        const activeButton = tabRefs.current.get(activeKey);
        if (activeButton) observer.observe(activeButton);
        return () => observer.disconnect();
    }, [activeKey, items.length, measureInkBar]);

    const selectKey = (key: string) => {
        if (!isControlled) setUncontrolledKey(key);
        if (key !== activeKey) onChange?.(key);
    };

    const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
        const enabledIndices = items
            .map((item, idx) => (item.disabled ? -1 : idx))
            .filter((idx) => idx >= 0);
        if (enabledIndices.length === 0) return;

        const currentPos = enabledIndices.indexOf(currentIndex);
        let targetIndex: number | null = null;
        if (event.key === "ArrowRight") {
            targetIndex = enabledIndices[(currentPos + 1) % enabledIndices.length] ?? null;
        } else if (event.key === "ArrowLeft") {
            targetIndex = enabledIndices[(currentPos - 1 + enabledIndices.length) % enabledIndices.length] ?? null;
        } else if (event.key === "Home") {
            targetIndex = enabledIndices[0] ?? null;
        } else if (event.key === "End") {
            targetIndex = enabledIndices[enabledIndices.length - 1] ?? null;
        }

        if (targetIndex === null) return;
        event.preventDefault();
        const targetItem = items[targetIndex];
        if (!targetItem) return;
        tabRefs.current.get(targetItem.key)?.focus();
        selectKey(targetItem.key);
    };

    const mergedStyle: CSSProperties = tabBarGutter !== undefined
        ? ({ ...style, "--tabs-gutter": `${tabBarGutter}px` } as CSSProperties)
        : (style ?? {});

    return (
        <div
            data-slot="tabs"
            data-size={size}
            data-animated={animated ? "true" : "false"}
            className={cn(className)}
            style={mergedStyle}
        >
            <div data-slot="tabs-nav">
                <div data-slot="tabs-nav-wrap">
                    <div ref={navListRef} data-slot="tabs-nav-list" role="tablist">
                        {items.map((item, index) => {
                            const isActive = item.key === activeKey;
                            return (
                                <button
                                    key={item.key}
                                    ref={(el) => {
                                        if (el) tabRefs.current.set(item.key, el);
                                        else tabRefs.current.delete(item.key);
                                    }}
                                    type="button"
                                    role="tab"
                                    id={`${baseId}-tab-${item.key}`}
                                    aria-selected={isActive}
                                    aria-controls={`${baseId}-panel-${item.key}`}
                                    tabIndex={isActive ? 0 : -1}
                                    disabled={item.disabled}
                                    data-slot="tab"
                                    data-active={isActive ? "true" : undefined}
                                    onClick={() => {
                                        if (!item.disabled) selectKey(item.key);
                                    }}
                                    onKeyDown={(event) => handleTabKeyDown(event, index)}
                                >
                                    {item.label}
                                </button>
                            );
                        })}
                        <span
                            data-slot="tabs-ink-bar"
                            aria-hidden="true"
                            style={{
                                transform: `translateX(${inkStyle.left}px)`,
                                width: `${inkStyle.width}px`,
                                opacity: inkStyle.ready ? 1 : 0,
                            }}
                        />
                    </div>
                </div>
            </div>
            <div data-slot="tabs-body-holder">
                {items.map((item) => {
                    const isActive = item.key === activeKey;
                    if (!isActive && !item.forceRender) return null;
                    return (
                        <div
                            key={item.key}
                            role="tabpanel"
                            id={`${baseId}-panel-${item.key}`}
                            aria-labelledby={`${baseId}-tab-${item.key}`}
                            hidden={!isActive}
                            data-slot="tab-panel"
                            data-active={isActive ? "true" : undefined}
                        >
                            {item.children}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
