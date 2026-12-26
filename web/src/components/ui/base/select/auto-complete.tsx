import { OverlayZIndexContext as ZIndexContext } from "@/components/ui/product/app-modal/overlay-scroll-lock";
import { X } from "lucide-react";
import {
    useCallback,
    useContext,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type FocusEvent,
    type KeyboardEvent,
    type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";
import {
    applyFloatingCoords,
    computeFloatingPosition,
    hasHigherOverlayThan,
    isInsideHigherSiblingPortal,
    isTopmostFloatingPopup,
    resolvePopupContainer,
} from "../popover/floating-position";
import { normalizeSelectSize, type SelectOption, type SelectSize } from "./select-types";
import "./select.css";

/**
 * AutoComplete — Celadon 自动补全输入框（自研，复用 select.css 与 floating-position）。
 *
 * 用途：替代 AntD AutoComplete（自由输入 + 可筛选下拉建议）。
 * token：同 Select，走 `--ui-control` / `--ui-edge` / `--ui-hover` / `--ui-ink` / `--ui-muted`。
 * 对标：AntD AutoComplete、macOS ComboBox。
 * 明暗：全部走语义 token，深浅双主题自动适配。
 */

export interface AutoCompleteProps<OptionType extends SelectOption<string> = SelectOption<string>> {
    value?: string;
    defaultValue?: string;
    onChange?: (value: string) => void;
    onSelect?: (value: string, option: OptionType) => void;
    options?: ReadonlyArray<OptionType>;
    filterOption?: boolean | ((inputValue: string, option?: OptionType) => boolean);
    placeholder?: string;
    disabled?: boolean;
    allowClear?: boolean;
    size?: SelectSize;
    suffixIcon?: ReactNode | null;
    className?: string;
    style?: CSSProperties;
    id?: string;
    "aria-label"?: string;
}

export function AutoComplete<OptionType extends SelectOption<string> = SelectOption<string>>({
    value,
    defaultValue = "",
    onChange,
    onSelect,
    options = [],
    filterOption = true,
    placeholder,
    disabled = false,
    allowClear = false,
    size = "md",
    suffixIcon,
    className,
    style,
    id,
    "aria-label": ariaLabel,
}: AutoCompleteProps<OptionType>) {
    const isControlled = value !== undefined;
    const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue);
    const currentValue = isControlled ? value : uncontrolledValue;
    const [open, setOpen] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);
    const listboxId = useId();
    const rootRef = useRef<HTMLDivElement | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const dropdownRef = useRef<HTMLDivElement | null>(null);
    const isComposingRef = useRef(false);
    const parentZIndex = useContext(ZIndexContext);
    const popupZIndex = parentZIndex ? parentZIndex + 50 : 1050;
    const resolvedSize = normalizeSelectSize(size);

    const setValue = useCallback((next: string) => {
        if (!isControlled) setUncontrolledValue(next);
        onChange?.(next);
    }, [isControlled, onChange]);

    const filteredOptions = useMemo(() => {
        if (!currentValue || filterOption === false) return options;
        if (typeof filterOption === "function") {
            return options.filter((opt) => filterOption(currentValue, opt));
        }
        const q = currentValue.trim().toLowerCase();
        return options.filter((opt) => {
            const text = typeof opt.label === "string" ? opt.label : String(opt.value);
            return text.toLowerCase().includes(q) || String(opt.value).toLowerCase().includes(q);
        });
    }, [currentValue, filterOption, options]);

    const isPopupVisible = !disabled && open && filteredOptions.length > 0;

    useEffect(() => {
        if (!isPopupVisible || activeIndex < 0) return;
        const listEl = dropdownRef.current?.querySelector<HTMLElement>('[data-slot="select-list"]');
        const activeEl = listEl?.querySelector<HTMLElement>(`[data-option-index="${activeIndex}"]`);
        activeEl?.scrollIntoView({ block: "nearest" });
    }, [activeIndex, isPopupVisible]);

    useLayoutEffect(() => {
        if (!isPopupVisible) return;
        setPortalContainer(resolvePopupContainer(undefined, rootRef.current));
    }, [isPopupVisible]);

    const updatePosition = useCallback(() => {
        const trigger = rootRef.current;
        const popup = dropdownRef.current;
        if (!trigger || !popup) return;
        const rect = trigger.getBoundingClientRect();
        popup.style.width = `${Math.round(rect.width)}px`;
        const coords = computeFloatingPosition(rect, popup.getBoundingClientRect(), {
            placement: "bottomLeft",
            container: portalContainer ?? document.body,
            gap: 4,
        });
        applyFloatingCoords(popup, coords);
    }, [portalContainer]);

    useLayoutEffect(() => {
        if (!isPopupVisible || !portalContainer) return;
        updatePosition();
        const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updatePosition) : null;
        if (observer && rootRef.current) observer.observe(rootRef.current);
        if (observer && dropdownRef.current) observer.observe(dropdownRef.current);
        window.addEventListener("scroll", updatePosition, true);
        window.addEventListener("resize", updatePosition);
        return () => {
            observer?.disconnect();
            window.removeEventListener("scroll", updatePosition, true);
            window.removeEventListener("resize", updatePosition);
        };
    }, [filteredOptions.length, isPopupVisible, portalContainer, updatePosition]);

    useEffect(() => {
        if (!isPopupVisible) return;
        const handlePointerDown = (event: globalThis.PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (rootRef.current?.contains(target)) return;
            if (dropdownRef.current?.contains(target)) return;
            if (isInsideHigherSiblingPortal(target, dropdownRef.current, popupZIndex)) return;
            setOpen(false);
            setActiveIndex(-1);
        };
        document.addEventListener("pointerdown", handlePointerDown, true);
        return () => document.removeEventListener("pointerdown", handlePointerDown, true);
    }, [isPopupVisible, popupZIndex]);

    useEffect(() => {
        if (!isPopupVisible) return;
        const handleKeyDown = (event: globalThis.KeyboardEvent) => {
            if (event.key !== "Escape") return;
            if (!isTopmostFloatingPopup(dropdownRef.current)) return;
            if (hasHigherOverlayThan(popupZIndex)) return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            setActiveIndex(-1);
            inputRef.current?.focus();
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [isPopupVisible, popupZIndex]);

    const pickOption = (opt: OptionType) => {
        if (opt.disabled) return;
        setValue(opt.value);
        onSelect?.(opt.value, opt);
        setOpen(false);
        setActiveIndex(-1);
    };

    const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
        const next = event.relatedTarget as Node | null;
        if (next && (rootRef.current?.contains(next) || dropdownRef.current?.contains(next))) return;
        setOpen(false);
        setActiveIndex(-1);
    };

    const moveActive = (delta: 1 | -1) => {
        if (!filteredOptions.length) return;
        let next = activeIndex;
        for (let step = 0; step < filteredOptions.length; step += 1) {
            next = (next + delta + filteredOptions.length) % filteredOptions.length;
            if (!filteredOptions[next].disabled) {
                setActiveIndex(next);
                return;
            }
        }
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "ArrowDown") {
            event.preventDefault();
            if (!open) {
                setOpen(true);
                const firstEnabled = filteredOptions.findIndex((opt) => !opt.disabled);
                setActiveIndex(firstEnabled);
            } else {
                moveActive(1);
            }
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            if (open) moveActive(-1);
        } else if (event.key === "Enter" && isPopupVisible && activeIndex >= 0) {
            if (isComposingRef.current || event.nativeEvent.isComposing) return;
            const target = filteredOptions[activeIndex];
            if (target && !target.disabled) {
                event.preventDefault();
                pickOption(target);
            }
        } else if (event.key === "Tab") {
            setOpen(false);
            setActiveIndex(-1);
        }
    };

    return (
        <div
            ref={rootRef}
            data-slot="autocomplete"
            data-open={isPopupVisible ? "true" : "false"}
            data-size={resolvedSize}
            data-disabled={disabled ? "true" : undefined}
            className={cn(className)}
            style={style}
            onBlur={handleBlur}
        >
            <input
                ref={inputRef}
                id={id}
                role="combobox"
                type="text"
                data-slot="autocomplete-input"
                aria-label={ariaLabel}
                aria-expanded={isPopupVisible}
                aria-haspopup="listbox"
                aria-controls={isPopupVisible ? listboxId : undefined}
                disabled={disabled}
                placeholder={placeholder}
                value={currentValue}
                onCompositionStart={() => { isComposingRef.current = true; }}
                onCompositionEnd={() => { isComposingRef.current = false; }}
                onFocus={() => { if (!disabled) setOpen(true); }}
                onClick={() => { if (!disabled) setOpen(true); }}
                onChange={(e) => {
                    setValue(e.target.value);
                    if (!open) setOpen(true);
                    setActiveIndex(-1);
                }}
                onKeyDown={handleKeyDown}
            />
            {allowClear && currentValue && !disabled ? (
                <button
                    type="button"
                    tabIndex={-1}
                    data-slot="autocomplete-clear"
                    aria-label="清空"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                        setValue("");
                        inputRef.current?.focus();
                    }}
                >
                    <X size={12} aria-hidden="true" />
                </button>
            ) : null}
            {suffixIcon !== undefined && suffixIcon !== null ? (
                <span data-slot="autocomplete-suffix" aria-hidden="true">{suffixIcon}</span>
            ) : null}
            {isPopupVisible && portalContainer
                ? createPortal(
                      <ZIndexContext.Provider value={popupZIndex}>
                          <div
                              ref={dropdownRef}
                              data-slot="select-dropdown"
                              data-open="true"
                              style={{ zIndex: popupZIndex, visibility: "hidden" }}
                              onMouseDown={(e) => e.preventDefault()}
                          >
                              <div id={listboxId} role="listbox" data-slot="select-list" style={{ maxHeight: 256 }}>
                                  {filteredOptions.map((opt, idx) => (
                                      <div
                                          key={opt.value}
                                          role="option"
                                          data-slot="select-option"
                                          data-option-index={idx}
                                          data-selected={currentValue === opt.value ? "true" : undefined}
                                          data-active={idx === activeIndex ? "true" : undefined}
                                          data-disabled={opt.disabled ? "true" : undefined}
                                          aria-selected={currentValue === opt.value}
                                          aria-disabled={opt.disabled ? "true" : undefined}
                                          onMouseEnter={() => { if (!opt.disabled) setActiveIndex(idx); }}
                                          onClick={() => pickOption(opt)}
                                      >
                                          <span data-slot="select-option-content">{opt.label ?? opt.value}</span>
                                      </div>
                                  ))}
                              </div>
                          </div>
                      </ZIndexContext.Provider>,
                      portalContainer,
                  )
                : null}
        </div>
    );
}
