import { OverlayZIndexContext as ZIndexContext } from "@/components/ui/product/app-modal/overlay-scroll-lock";
import { Check, ChevronDown, Loader2, X } from "lucide-react";
import {
    useCallback,
    useContext,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type FocusEvent,
    type KeyboardEvent,
    type MouseEvent,
    type Ref,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";
import {
    applyFloatingCoords,
    computeFloatingPosition,
    hasHigherOverlayThan,
    isInsideHigherSiblingPortal,
    isTopmostFloatingPopup,
    mergeRefs,
    resolvePopupContainer,
} from "../popover/floating-position";
import {
    defaultFilterOption,
    isOptionGroup,
    isValueEmpty,
    nodeToText,
    normalizeSelectSize,
    splitBySeparators,
    type DefaultOptionType,
    type FlatSelectItem,
    type RefSelectProps,
    type SelectOption,
    type SelectOptionGroup,
    type SelectPrimitiveValue,
    type SelectProps,
    type SelectRef,
    type SelectSize,
    type SelectStatus,
    type SelectVariant,
    type ShowSearchConfig,
} from "./select-types";
import "./select.css";

export {
    type DefaultOptionType,
    type RefSelectProps,
    type SelectOption,
    type SelectOptionGroup,
    type SelectPrimitiveValue,
    type SelectProps,
    type SelectRef,
    type SelectSize,
    type SelectStatus,
    type SelectVariant,
    type ShowSearchConfig,
};

/**
 * Select — Celadon 下拉选择原语（自研，零 AntD 依赖；通过 OverlayZIndexContext 维护层级）。
 *
 * 用途：替代 AntD Select（单选、多选、标签输入、搜索过滤、分组选项、自定义 optionRender/labelRender）。
 * token：几何与配色在 select.css（@layer components）中消费 `--ui-control` / `--ui-panel` /
 *   `--ui-edge` / `--ui-hover` / `--ui-selected` / `--ui-focus` / `--ui-ink` / `--ui-muted` / `--status-*`。
 * 对标：AntD Select、macOS Pop-Up Button / ComboBox。
 * 明暗：全部走语义 token，深浅双主题自动适配；浮层复用 menu-surfaces.css。
 */

export function Select<V = any, OptionType extends SelectOption<any> = SelectOption<any>>(rawProps: SelectProps<V, OptionType>) {
    const {
    value,
    defaultValue,
    onChange,
    onSelect,
    onDeselect,
    onClear,
    onSearch,
    options = [],
    mode,
    showSearch,
    optionFilterProp,
    filterOption,
    optionRender,
    labelRender,
    open: controlledOpen,
    defaultOpen = false,
    onOpenChange,
    placeholder,
    disabled = false,
    loading = false,
    allowClear = false,
    size = "md",
    variant = "outlined",
    status,
    prefix,
    suffixIcon,
    menuItemSelectedIcon,
    maxTagCount,
    maxCount,
    tokenSeparators = [],
    listHeight = 256,
    virtual: _virtual,
    placement = "bottomLeft",
    popupAlign,
    popupMatchSelectWidth = true,
    getPopupContainer,
    notFoundContent = "暂无数据",
    className,
    rootClassName,
    style,
    classNames: semanticClassNames,
    styles: semanticStyles,
    id,
    name: _name,
    "aria-label": ariaLabelProp,
    ariaLabel,
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
    title,
    ref,
    autoFocus,
    onFocus,
    onBlur,
    onClick,
    onKeyDown,
    onMouseEnter,
    onMouseLeave,
    onPointerEnter,
    onPointerLeave,
    } = rawProps;
    const isMultiple = mode === "multiple" || mode === "tags";
    const isTags = mode === "tags";
    const searchConfig = typeof showSearch === "object" && showSearch !== null ? showSearch : undefined;
    const isSearchable = Boolean(showSearch) || isMultiple || isTags;
    const resolvedFilterProp = searchConfig?.optionFilterProp ?? optionFilterProp ?? "label";
    const resolvedFilterOption = searchConfig?.filterOption ?? filterOption;
    const resolvedAriaLabel = ariaLabelProp ?? ariaLabel;
    const resolvedSize = normalizeSelectSize(size);
    const parentZIndex = useContext(ZIndexContext);
    const popupZIndex = parentZIndex ? parentZIndex + 50 : 1050;
    const listboxId = useId();

    const rootRef = useRef<HTMLDivElement | null>(null);
    const comboboxRef = useRef<HTMLElement | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const dropdownRef = useRef<HTMLDivElement | null>(null);
    const isComposingRef = useRef(false);

    const isValueControlled = Object.prototype.hasOwnProperty.call(rawProps, "value");
    const [uncontrolledValue, setUncontrolledValue] = useState<any>(defaultValue);
    const rawValue = isValueControlled ? value : uncontrolledValue;
    const selectedValues: any[] = useMemo(() => {
        if (!isMultiple) return rawValue !== undefined && rawValue !== null ? [rawValue] : [];
        return Array.isArray(rawValue) ? rawValue : [];
    }, [isMultiple, rawValue]);

    const isOpenControlled = controlledOpen !== undefined;
    const [uncontrolledOpen, setUncontrolledOpen] = useState<boolean>(defaultOpen);
    const rawOpen = isOpenControlled ? Boolean(controlledOpen) : uncontrolledOpen;
    const isDropdownOpen = !disabled && controlledOpen !== false && rawOpen;

    const [searchText, setSearchText] = useState(searchConfig?.searchValue ?? "");
    const effectiveSearch = searchConfig?.searchValue !== undefined ? searchConfig.searchValue : searchText;
    const [isFocused, setIsFocused] = useState(false);
    const [isHovered, setIsHovered] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);

    const setOpenState = useCallback((next: boolean) => {
        if (disabled && next) return;
        if (controlledOpen === false && next) return;
        if (!isOpenControlled) setUncontrolledOpen(next);
        onOpenChange?.(next);
    }, [controlledOpen, disabled, isOpenControlled, onOpenChange]);

    const updateSearch = useCallback((next: string) => {
        if (searchConfig?.searchValue === undefined) setSearchText(next);
        searchConfig?.onSearch?.(next);
        onSearch?.(next);
    }, [onSearch, searchConfig]);

    // Build flattened list and option lookup map.
    const { allOptions, optionMap } = useMemo(() => {
        const list: SelectOption<any>[] = [];
        const map = new Map<any, SelectOption<any>>();
        for (const entry of options) {
            if (isOptionGroup(entry)) {
                for (const opt of entry.options) {
                    list.push(opt);
                    if (!map.has(opt.value)) map.set(opt.value, opt);
                }
            } else {
                list.push(entry);
                if (!map.has(entry.value)) map.set(entry.value, entry);
            }
        }
        return { allOptions: list, optionMap: map };
    }, [options]);

    const filteredItems: FlatSelectItem[] = useMemo(() => {
        const query = isSearchable ? effectiveSearch : "";
        const matchFn = (opt: SelectOption<any>): boolean => {
            if (!query || resolvedFilterOption === false) return true;
            if (typeof resolvedFilterOption === "function") return resolvedFilterOption(query, opt as OptionType);
            return defaultFilterOption(query, opt, resolvedFilterProp);
        };

        const items: FlatSelectItem[] = [];
        let optIndex = 0;
        let groupIndex = 0;
        for (const entry of options) {
            if (isOptionGroup(entry)) {
                const matched = entry.options.filter(matchFn);
                if (!matched.length) continue;
                items.push({
                    type: "group",
                    key: `group-${groupIndex++}`,
                    label: entry.label ?? entry.title,
                    title: entry.title,
                });
                for (const opt of matched) {
                    items.push({ type: "option", key: `opt-${String(opt.value)}-${optIndex}`, option: opt, index: optIndex });
                    optIndex += 1;
                }
            } else if (matchFn(entry)) {
                items.push({ type: "option", key: `opt-${String(entry.value)}-${optIndex}`, option: entry, index: optIndex });
                optIndex += 1;
            }
        }

        // In tags mode, offer creating the typed value if not already present.
        const trimmed = query.trim();
        if (isTags && trimmed && !allOptions.some((opt) => String(opt.value) === trimmed)) {
            items.unshift({
                type: "option",
                key: `tag-create-${trimmed}`,
                option: { value: trimmed, label: trimmed },
                index: optIndex,
                synthetic: true,
            });
        }
        return items;
    }, [allOptions, effectiveSearch, isSearchable, isTags, options, resolvedFilterOption, resolvedFilterProp]);

    const selectableItems = useMemo(
        () => filteredItems.filter((item): item is Extract<FlatSelectItem, { type: "option" }> => item.type === "option"),
        [filteredItems],
    );

    // Ensure ref exposes HTMLElement + focus() delegating to inner combobox.
    const focusInner = useCallback((opts?: FocusOptions) => {
        if (disabled) return;
        (inputRef.current ?? comboboxRef.current ?? rootRef.current)?.focus(opts);
    }, [disabled]);

    useEffect(() => {
        if (autoFocus && !disabled) {
            focusInner();
        }
    }, [autoFocus, disabled, focusInner]);

    // Sync active index when opening dropdown.
    useEffect(() => {
        if (!isDropdownOpen) {
            setActiveIndex(-1);
            return;
        }
        const selectedIdx = selectableItems.findIndex((item) => selectedValues.includes(item.option.value) && !item.option.disabled);
        if (selectedIdx >= 0) {
            setActiveIndex(selectedIdx);
        } else {
            const firstEnabled = selectableItems.findIndex((item) => !item.option.disabled);
            setActiveIndex(firstEnabled);
        }
    }, [isDropdownOpen, selectableItems.length]); // eslint-disable-line react-hooks/exhaustive-deps

    // Scroll active option into view during keyboard navigation.
    useEffect(() => {
        if (!isDropdownOpen || activeIndex < 0) return;
        const listEl = dropdownRef.current?.querySelector<HTMLElement>('[data-slot="select-list"]');
        const activeEl = listEl?.querySelector<HTMLElement>(`[data-option-index="${activeIndex}"]`);
        activeEl?.scrollIntoView({ block: "nearest" });
    }, [activeIndex, isDropdownOpen]);

    // Resolve portal container and position synchronously on frame 1 (no scale/translate lag).
    useLayoutEffect(() => {
        if (!isDropdownOpen) return;
        const container = resolvePopupContainer(getPopupContainer, rootRef.current);
        setPortalContainer(container);
    }, [getPopupContainer, isDropdownOpen]);

    const updatePosition = useCallback(() => {
        const trigger = rootRef.current;
        const popup = dropdownRef.current;
        if (!trigger || !popup) return;
        const triggerRect = trigger.getBoundingClientRect();
        if (popupMatchSelectWidth === true) {
            popup.style.width = `${Math.round(triggerRect.width)}px`;
            popup.style.minWidth = "";
        } else if (typeof popupMatchSelectWidth === "number") {
            popup.style.width = `${popupMatchSelectWidth}px`;
            popup.style.minWidth = "";
        } else {
            popup.style.width = "";
            popup.style.minWidth = `${Math.round(triggerRect.width)}px`;
        }
        const container = portalContainer ?? resolvePopupContainer(getPopupContainer, trigger);
        const coords = computeFloatingPosition(triggerRect, popup.getBoundingClientRect(), {
            placement,
            align: popupAlign,
            container,
            gap: 4,
        });
        applyFloatingCoords(popup, coords, semanticStyles?.popup?.root);
    }, [getPopupContainer, placement, popupAlign, popupMatchSelectWidth, portalContainer, semanticStyles?.popup?.root]);

    useLayoutEffect(() => {
        if (!isDropdownOpen || !portalContainer) return;
        updatePosition();
        const trigger = rootRef.current;
        const popup = dropdownRef.current;
        const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updatePosition) : null;
        if (observer && trigger) observer.observe(trigger);
        if (observer && popup) observer.observe(popup);
        window.addEventListener("scroll", updatePosition, true);
        window.addEventListener("resize", updatePosition);
        return () => {
            observer?.disconnect();
            window.removeEventListener("scroll", updatePosition, true);
            window.removeEventListener("resize", updatePosition);
        };
    }, [filteredItems.length, isDropdownOpen, portalContainer, updatePosition]);

    // Outside click dismiss.
    useEffect(() => {
        if (!isDropdownOpen) return;
        const handlePointerDown = (event: globalThis.PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (rootRef.current?.contains(target)) return;
            if (dropdownRef.current?.contains(target)) return;
            if (isInsideHigherSiblingPortal(target, dropdownRef.current, popupZIndex)) return;
            setOpenState(false);
            if (isSearchable) updateSearch("");
        };
        document.addEventListener("pointerdown", handlePointerDown, true);
        return () => document.removeEventListener("pointerdown", handlePointerDown, true);
    }, [isDropdownOpen, isSearchable, popupZIndex, setOpenState, updateSearch]);

    // Escape LIFO dismiss on window bubble phase (matches Popover/Dropdown/AppModal).
    useEffect(() => {
        if (!isDropdownOpen) return;
        const handleKeyDown = (event: globalThis.KeyboardEvent) => {
            if (event.key !== "Escape") return;
            if (!isTopmostFloatingPopup(dropdownRef.current)) return;
            if (hasHigherOverlayThan(popupZIndex)) return;
            event.preventDefault();
            event.stopPropagation();
            setOpenState(false);
            if (isSearchable) updateSearch("");
            focusInner();
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [focusInner, isDropdownOpen, isSearchable, popupZIndex, setOpenState, updateSearch]);

    const commitOption = useCallback((opt: SelectOption<any>) => {
        if (disabled || opt.disabled) return;
        if (isMultiple) {
            const exists = selectedValues.includes(opt.value);
            if (exists) {
                const next = selectedValues.filter((v) => v !== opt.value);
                if (!isValueControlled) setUncontrolledValue(next);
                onDeselect?.(opt.value, opt);
                onChange?.(next as V, next.map((v) => optionMap.get(v) ?? { value: v, label: String(v) }));
            } else {
                if (typeof maxCount === "number" && selectedValues.length >= maxCount) return;
                const next = [...selectedValues, opt.value];
                if (!isValueControlled) setUncontrolledValue(next);
                onSelect?.(opt.value, opt);
                onChange?.(next as V, next.map((v) => optionMap.get(v) ?? { value: v, label: String(v) }));
            }
            updateSearch("");
            focusInner();
        } else {
            const changed = !Object.is(rawValue, opt.value);
            if (!isValueControlled) setUncontrolledValue(opt.value);
            onSelect?.(opt.value, opt);
            if (changed) onChange?.(opt.value as V, opt);
            updateSearch("");
            setOpenState(false);
            focusInner();
        }
    }, [disabled, focusInner, isMultiple, isValueControlled, maxCount, onChange, onDeselect, onSelect, optionMap, rawValue, selectedValues, setOpenState, updateSearch]);

    const commitTags = useCallback((rawList: string[]) => {
        if (!isTags || disabled) return;
        const additions: string[] = [];
        for (const item of rawList) {
            const trimmed = item.trim();
            if (!trimmed) continue;
            if (selectedValues.includes(trimmed) || additions.includes(trimmed)) continue;
            if (typeof maxCount === "number" && selectedValues.length + additions.length >= maxCount) break;
            additions.push(trimmed);
        }
        if (!additions.length) {
            updateSearch("");
            return;
        }
        const next = [...selectedValues, ...additions];
        if (!isValueControlled) setUncontrolledValue(next);
        for (const tag of additions) onSelect?.(tag, { value: tag, label: tag });
        onChange?.(next as V, next.map((v) => optionMap.get(v) ?? { value: v, label: String(v) }));
        updateSearch("");
    }, [disabled, isTags, isValueControlled, maxCount, onChange, onSelect, optionMap, selectedValues, updateSearch]);

    const removeTag = useCallback((targetValue: any) => {
        if (disabled || !isMultiple) return;
        const next = selectedValues.filter((v) => v !== targetValue);
        if (!isValueControlled) setUncontrolledValue(next);
        onDeselect?.(targetValue, optionMap.get(targetValue) ?? { value: targetValue, label: String(targetValue) });
        onChange?.(next as V, next.map((v) => optionMap.get(v) ?? { value: v, label: String(v) }));
    }, [disabled, isMultiple, isValueControlled, onChange, onDeselect, optionMap, selectedValues]);

    const handleClear = useCallback((event: MouseEvent<HTMLButtonElement>) => {
        event.stopPropagation();
        event.preventDefault();
        if (disabled) return;
        const next = isMultiple ? [] : undefined;
        if (!isValueControlled) setUncontrolledValue(next);
        updateSearch("");
        onClear?.();
        onChange?.(next as V, isMultiple ? [] : undefined);
        focusInner();
    }, [disabled, focusInner, isMultiple, isValueControlled, onChange, onClear, updateSearch]);

    const moveActive = (delta: 1 | -1) => {
        if (!selectableItems.length) return;
        let next = activeIndex;
        for (let step = 0; step < selectableItems.length; step += 1) {
            next = (next + delta + selectableItems.length) % selectableItems.length;
            if (!selectableItems[next].option.disabled) {
                setActiveIndex(next);
                return;
            }
        }
    };

    const handleComboboxKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (disabled) return;
        if (event.key === "ArrowDown") {
            event.preventDefault();
            if (!isDropdownOpen && controlledOpen !== false) {
                setOpenState(true);
            } else {
                moveActive(1);
            }
            return;
        }
        if (event.key === "ArrowUp") {
            event.preventDefault();
            if (!isDropdownOpen && controlledOpen !== false) {
                setOpenState(true);
            } else {
                moveActive(-1);
            }
            return;
        }
        if (event.key === "Home" && isDropdownOpen) {
            event.preventDefault();
            const idx = selectableItems.findIndex((item) => !item.option.disabled);
            if (idx >= 0) setActiveIndex(idx);
            return;
        }
        if (event.key === "End" && isDropdownOpen) {
            event.preventDefault();
            for (let i = selectableItems.length - 1; i >= 0; i -= 1) {
                if (!selectableItems[i].option.disabled) {
                    setActiveIndex(i);
                    break;
                }
            }
            return;
        }
        if (event.key === "Enter") {
            if (isComposingRef.current || event.nativeEvent.isComposing) return;
            if (isDropdownOpen) {
                const active = selectableItems[activeIndex];
                if (active && !active.synthetic) {
                    event.preventDefault();
                    if (!active.option.disabled) commitOption(active.option);
                    return;
                }
            }
            if (isTags && effectiveSearch.trim()) {
                event.preventDefault();
                const parts = tokenSeparators.length ? splitBySeparators(effectiveSearch, tokenSeparators) : [effectiveSearch];
                const allowed = parts.filter((part) => {
                    const trimmed = part.trim();
                    if (!trimmed) return false;
                    const existing = allOptions.find((opt) => String(opt.value) === trimmed);
                    return !existing?.disabled;
                });
                if (allowed.length) commitTags(allowed);
                else updateSearch("");
                return;
            }
            if (isDropdownOpen) {
                const active = selectableItems[activeIndex];
                if (active && !active.option.disabled) {
                    event.preventDefault();
                    commitOption(active.option);
                }
            } else if (controlledOpen !== false) {
                event.preventDefault();
                setOpenState(true);
            }
            return;
        }
        if (event.key === "Escape" && controlledOpen === false && isTags && effectiveSearch) {
            event.preventDefault();
            event.stopPropagation();
            event.nativeEvent.stopPropagation();
            updateSearch("");
            return;
        }
        if (event.key === " " && !isSearchable) {
            event.preventDefault();
            if (!isDropdownOpen && controlledOpen !== false) {
                setOpenState(true);
            } else {
                const active = selectableItems[activeIndex];
                if (active && !active.option.disabled) commitOption(active.option);
            }
            return;
        }
        if (event.key === "Backspace" && isMultiple && !effectiveSearch && selectedValues.length > 0) {
            removeTag(selectedValues[selectedValues.length - 1]);
            return;
        }
        if (event.key === "Tab" && isDropdownOpen) {
            setOpenState(false);
            if (isSearchable) updateSearch("");
        }
    };

    const handleRootClick = (event: MouseEvent<HTMLDivElement>) => {
        onClick?.(event);
        if (disabled) return;
        const target = event.target as HTMLElement;
        if (target.closest('[data-slot="select-clear"], [data-slot="select-tag-remove"]')) return;
        if (controlledOpen === false) {
            focusInner();
            return;
        }
        if (isSearchable) {
            focusInner();
            if (!isDropdownOpen) setOpenState(true);
        } else {
            focusInner();
            setOpenState(!isDropdownOpen);
        }
    };

    const handleRootFocus = (event: FocusEvent<HTMLDivElement>) => {
        setIsFocused(true);
        if (event.target === rootRef.current && !disabled) {
            focusInner();
        }
        onFocus?.(event);
    };

    const handleRootBlur = (event: FocusEvent<HTMLDivElement>) => {
        const next = event.relatedTarget as Node | null;
        if (next && (rootRef.current?.contains(next) || dropdownRef.current?.contains(next))) return;
        setIsFocused(false);
        if (isSearchable && effectiveSearch) {
            updateSearch("");
        }
        onBlur?.(event);
    };

    const selectedOption = !isMultiple && rawValue !== undefined && rawValue !== null ? optionMap.get(rawValue) : undefined;
    const hasValue = isMultiple ? selectedValues.length > 0 : !isValueEmpty(rawValue);
    const showClear = Boolean(allowClear) && hasValue && !disabled && (isHovered || isFocused || isDropdownOpen);
    const clearIcon = typeof allowClear === "object" && allowClear?.clearIcon ? allowClear.clearIcon : <X size={12} aria-hidden="true" />;

    const singleRenderedLabel = useMemo(() => {
        if (isMultiple || isValueEmpty(rawValue)) return null;
        const rawLabel = selectedOption?.label ?? String(rawValue);
        if (labelRender) return labelRender({ label: rawLabel, value: rawValue });
        return rawLabel;
    }, [isMultiple, labelRender, rawValue, selectedOption]);

    const selectionTitle = useMemo(() => {
        if (isMultiple || !selectedOption) return undefined;
        if (typeof selectedOption.title === "string") return selectedOption.title;
        if (typeof selectedOption.label === "string") return selectedOption.label;
        return undefined;
    }, [isMultiple, selectedOption]);

    const showSinglePlaceholder = !isMultiple && isValueEmpty(rawValue) && !(isSearchable && effectiveSearch);
    const showSingleSelection = !isMultiple && !isValueEmpty(rawValue) && !(isSearchable && isDropdownOpen && effectiveSearch);
    const showMultiPlaceholder = isMultiple && selectedValues.length === 0 && !effectiveSearch;

    const visibleTags = useMemo(() => {
        if (!isMultiple) return { shown: [] as any[], overflow: 0 };
        if (typeof maxTagCount === "number" && maxTagCount >= 0 && selectedValues.length > maxTagCount) {
            return { shown: selectedValues.slice(0, maxTagCount), overflow: selectedValues.length - maxTagCount };
        }
        return { shown: selectedValues, overflow: 0 };
    }, [isMultiple, maxTagCount, selectedValues]);

    const resolvedSuffix = suffixIcon === null
        ? null
        : loading
            ? <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            : suffixIcon !== undefined
                ? suffixIcon
                : <ChevronDown size={14} aria-hidden="true" />;

    const shouldRenderPopup = isDropdownOpen && portalContainer !== null;

    let optionCursor = 0;

    return (
        <div
            ref={mergeRefs(rootRef, ref)}
            data-slot="select"
            data-open={isDropdownOpen ? "true" : "false"}
            data-size={resolvedSize}
            data-variant={variant}
            data-multiple={isMultiple ? "true" : undefined}
            data-disabled={disabled ? "true" : undefined}
            data-status={status || undefined}
            tabIndex={-1}
            title={title}
            className={cn(rootClassName, semanticClassNames?.root, className)}
            style={{ ...semanticStyles?.root, ...style }}
            onClick={handleRootClick}
            onFocus={handleRootFocus}
            onBlur={handleRootBlur}
            onKeyDown={onKeyDown}
            onMouseEnter={(event) => {
                setIsHovered(true);
                onMouseEnter?.(event);
            }}
            onMouseLeave={(event) => {
                setIsHovered(false);
                onMouseLeave?.(event);
            }}
            onPointerEnter={onPointerEnter}
            onPointerLeave={onPointerLeave}
        >
            {prefix !== undefined && prefix !== null ? (
                <span data-slot="select-prefix" aria-hidden="true">{prefix}</span>
            ) : null}

            <div data-slot="select-body">
                {isMultiple ? (
                    <>
                        {visibleTags.shown.map((tagVal) => {
                            const opt = optionMap.get(tagVal);
                            const rawLabel = opt?.label ?? String(tagVal);
                            const tagLabel = labelRender ? labelRender({ label: rawLabel, value: tagVal }) : rawLabel;
                            return (
                                <span key={String(tagVal)} data-slot="select-tag">
                                    <span data-slot="select-tag-label">{tagLabel}</span>
                                    {!disabled ? (
                                        <button
                                            type="button"
                                            tabIndex={-1}
                                            data-slot="select-tag-remove"
                                            aria-label={`移除 ${nodeToText(rawLabel) || String(tagVal)}`}
                                            onMouseDown={(e) => e.preventDefault()}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                removeTag(tagVal);
                                            }}
                                        >
                                            <X size={11} aria-hidden="true" />
                                        </button>
                                    ) : null}
                                </span>
                            );
                        })}
                        {visibleTags.overflow > 0 ? (
                            <span data-slot="select-tag">
                                <span data-slot="select-tag-label">+{visibleTags.overflow}</span>
                            </span>
                        ) : null}
                        <input
                            ref={(el) => {
                                inputRef.current = el;
                                comboboxRef.current = el;
                            }}
                            id={id}
                            role="combobox"
                            type="text"
                            data-slot="select-search-input"
                            aria-label={resolvedAriaLabel}
                            aria-describedby={ariaDescribedBy}
                            aria-invalid={ariaInvalid}
                            aria-expanded={isDropdownOpen}
                            aria-haspopup="listbox"
                            aria-controls={isDropdownOpen ? listboxId : undefined}
                            disabled={disabled}
                            value={effectiveSearch}
                            onCompositionStart={() => { isComposingRef.current = true; }}
                            onCompositionEnd={() => { isComposingRef.current = false; }}
                            onChange={(e) => {
                                const val = e.target.value;
                                if (isTags && !isComposingRef.current && tokenSeparators.some((sep) => sep && val.includes(sep))) {
                                    commitTags(splitBySeparators(val, tokenSeparators));
                                    return;
                                }
                                updateSearch(val);
                                if (!isDropdownOpen && controlledOpen !== false) setOpenState(true);
                            }}
                            onKeyDown={handleComboboxKeyDown}
                        />
                        {showMultiPlaceholder && placeholder ? (
                            <span data-slot="select-placeholder" data-overlay="true">{placeholder}</span>
                        ) : null}
                    </>
                ) : isSearchable ? (
                    <>
                        {showSingleSelection ? (
                            <span
                                data-slot="select-selection"
                                title={selectionTitle}
                                style={isDropdownOpen && !effectiveSearch ? { opacity: 0.45 } : undefined}
                            >
                                {singleRenderedLabel}
                            </span>
                        ) : showSinglePlaceholder ? (
                            <span data-slot="select-placeholder">{placeholder}</span>
                        ) : null}
                        <input
                            ref={(el) => {
                                inputRef.current = el;
                                comboboxRef.current = el;
                            }}
                            id={id}
                            role="combobox"
                            type="text"
                            data-slot="select-search-input"
                            data-overlay="true"
                            aria-label={resolvedAriaLabel}
                            aria-describedby={ariaDescribedBy}
                            aria-invalid={ariaInvalid}
                            aria-expanded={isDropdownOpen}
                            aria-haspopup="listbox"
                            aria-controls={isDropdownOpen ? listboxId : undefined}
                            disabled={disabled}
                            value={effectiveSearch}
                            autoComplete="off"
                            onCompositionStart={() => { isComposingRef.current = true; }}
                            onCompositionEnd={() => { isComposingRef.current = false; }}
                            onChange={(e) => {
                                updateSearch(e.target.value);
                                if (!isDropdownOpen && controlledOpen !== false) setOpenState(true);
                            }}
                            onKeyDown={handleComboboxKeyDown}
                        />
                    </>
                ) : (
                    <div
                        ref={comboboxRef as Ref<HTMLDivElement>}
                        id={id}
                        role="combobox"
                        data-slot="select-combobox"
                        tabIndex={disabled ? -1 : 0}
                        aria-label={resolvedAriaLabel}
                        aria-describedby={ariaDescribedBy}
                        aria-invalid={ariaInvalid}
                        aria-disabled={disabled || undefined}
                        aria-expanded={isDropdownOpen}
                        aria-haspopup="listbox"
                        aria-controls={isDropdownOpen ? listboxId : undefined}
                        onKeyDown={handleComboboxKeyDown}
                    >
                        {showSingleSelection ? (
                            <span data-slot="select-selection" title={selectionTitle}>
                                {singleRenderedLabel}
                            </span>
                        ) : (
                            <span data-slot="select-placeholder">{placeholder}</span>
                        )}
                    </div>
                )}
            </div>

            {showClear ? (
                <button
                    type="button"
                    tabIndex={-1}
                    data-slot="select-clear"
                    aria-label="清空选择"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={handleClear}
                >
                    {clearIcon}
                </button>
            ) : null}

            {resolvedSuffix !== null ? (
                <span
                    data-slot="select-suffix"
                    data-rotate={suffixIcon === undefined && !loading ? "true" : undefined}
                    aria-hidden="true"
                >
                    {resolvedSuffix}
                </span>
            ) : null}

            {shouldRenderPopup && portalContainer
                ? createPortal(
                      <ZIndexContext.Provider value={popupZIndex}>
                          <div
                              ref={dropdownRef}
                              data-slot="select-dropdown"
                              data-open="true"
                              className={semanticClassNames?.popup?.root}
                              style={{
                                  ...semanticStyles?.popup?.root,
                                  zIndex: popupZIndex,
                                  visibility: "hidden",
                              }}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={(e) => e.stopPropagation()}
                          >
                              <div
                                  id={listboxId}
                                  role="listbox"
                                  aria-multiselectable={isMultiple || undefined}
                                  aria-label={resolvedAriaLabel}
                                  data-slot="select-list"
                                  style={{ maxHeight: listHeight }}
                              >
                                  {filteredItems.length === 0 ? (
                                      <div data-slot="select-empty">{notFoundContent}</div>
                                  ) : (
                                      filteredItems.map((item) => {
                                          if (item.type === "group") {
                                              return (
                                                  <div key={item.key} data-slot="select-group-label" title={item.title}>
                                                      {item.label}
                                                  </div>
                                              );
                                          }
                                          const currentIdx = optionCursor++;
                                          const opt = item.option;
                                          const isSelected = selectedValues.includes(opt.value);
                                          const isActive = currentIdx === activeIndex;
                                          const optTitle = typeof opt.title === "string"
                                              ? opt.title
                                              : typeof opt.label === "string"
                                                  ? opt.label
                                                  : undefined;
                                          const body = optionRender
                                              ? optionRender({ data: opt as OptionType, label: opt.label, value: opt.value, index: item.index })
                                              : (opt.label ?? String(opt.value));
                                          const stateIcon = menuItemSelectedIcon === null
                                              ? null
                                              : menuItemSelectedIcon !== undefined
                                                  ? (isSelected ? menuItemSelectedIcon : null)
                                                  : (isMultiple && isSelected ? <Check size={14} aria-hidden="true" /> : null);
                                          return (
                                              <div
                                                  key={item.key}
                                                  role="option"
                                                  data-slot="select-option"
                                                  data-option-index={currentIdx}
                                                  data-selected={isSelected ? "true" : undefined}
                                                  data-active={isActive ? "true" : undefined}
                                                  data-disabled={opt.disabled ? "true" : undefined}
                                                  aria-selected={isSelected}
                                                  aria-disabled={opt.disabled ? "true" : undefined}
                                                  title={optTitle}
                                                  style={semanticStyles?.popup?.listItem}
                                                  onMouseEnter={() => {
                                                      if (!opt.disabled) setActiveIndex(currentIdx);
                                                  }}
                                                  onClick={() => {
                                                      if (!opt.disabled) commitOption(opt);
                                                  }}
                                              >
                                                  <span data-slot="select-option-content">{body}</span>
                                                  {stateIcon !== null ? (
                                                      <span data-slot="select-option-state" aria-hidden="true">{stateIcon}</span>
                                                  ) : null}
                                              </div>
                                          );
                                      })
                                  )}
                              </div>
                          </div>
                      </ZIndexContext.Provider>,
                      portalContainer,
                  )
                : null}
        </div>
    );
}
