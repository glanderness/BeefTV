import type { CSSProperties, FocusEvent, KeyboardEvent, MouseEvent, PointerEvent as ReactPointerEvent, ReactNode, Ref } from "react";
import type { PopupAlign, PopupPlacement } from "../popover/floating-position";

export type SelectSize = "sm" | "md" | "lg" | "small" | "middle" | "large";
export type SelectVariant = "outlined" | "filled" | "borderless" | "underlined";
export type SelectStatus = "error" | "warning";
export type SelectPrimitiveValue = string | number;

export interface SelectOption<V = SelectPrimitiveValue> {
    value: V;
    label?: ReactNode;
    disabled?: boolean;
    title?: string;
    [key: string]: unknown;
}

export interface SelectOptionGroup<V = SelectPrimitiveValue> {
    label?: ReactNode;
    title?: string;
    options: ReadonlyArray<SelectOption<V>>;
}

export type DefaultOptionType = SelectOption<any> | SelectOptionGroup<any>;

export type SelectRef = HTMLElement & {
    focus: (options?: FocusOptions) => void;
    blur: () => void;
    scrollTo?: (arg?: unknown) => void;
};

export type RefSelectProps = SelectRef;

export type ShowSearchConfig<OptionType = SelectOption<any>> = {
    optionFilterProp?: string;
    filterOption?: boolean | ((input: string, option?: OptionType) => boolean);
    searchValue?: string;
    onSearch?: (value: string) => void;
};

export interface SelectProps<V = any, OptionType extends SelectOption<any> = SelectOption<any>> {
    value?: V | null;
    defaultValue?: V;
    onChange?: (value: V, option?: any) => void;
    onSelect?: (value: any, option?: any) => void;
    onDeselect?: (value: any, option?: any) => void;
    onClear?: () => void;
    onSearch?: (value: string) => void;
    options?: ReadonlyArray<OptionType | SelectOptionGroup<any>>;
    mode?: "multiple" | "tags";
    showSearch?: boolean | ShowSearchConfig<OptionType>;
    optionFilterProp?: string;
    filterOption?: boolean | ((input: string, option?: OptionType) => boolean);
    optionRender?: (option: { data: OptionType; label: ReactNode; value: any; index: number }) => ReactNode;
    labelRender?: (props: { label: ReactNode; value: any }) => ReactNode;
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChange?: (open: boolean) => void;
    placeholder?: ReactNode;
    disabled?: boolean;
    loading?: boolean;
    allowClear?: boolean | { clearIcon?: ReactNode };
    size?: SelectSize;
    variant?: SelectVariant;
    status?: SelectStatus;
    prefix?: ReactNode;
    suffixIcon?: ReactNode | null;
    menuItemSelectedIcon?: ReactNode | null;
    maxTagCount?: number | "responsive";
    maxCount?: number;
    tokenSeparators?: string[];
    listHeight?: number;
    virtual?: boolean;
    placement?: PopupPlacement;
    popupAlign?: PopupAlign;
    popupMatchSelectWidth?: boolean | number;
    getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
    notFoundContent?: ReactNode;
    className?: string;
    rootClassName?: string;
    style?: CSSProperties;
    classNames?: { root?: string; popup?: { root?: string } };
    styles?: { root?: CSSProperties; popup?: { root?: CSSProperties; listItem?: CSSProperties } };
    id?: string;
    name?: string;
    "aria-label"?: string;
    ariaLabel?: string;
    "aria-describedby"?: string;
    "aria-invalid"?: boolean | "true" | "false";
    title?: string;
    ref?: Ref<any>;
    autoFocus?: boolean;
    onFocus?: (event: FocusEvent<HTMLElement>) => void;
    onBlur?: (event: FocusEvent<HTMLElement>) => void;
    onClick?: (event: MouseEvent<HTMLElement>) => void;
    onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
    onMouseEnter?: (event: MouseEvent<HTMLElement>) => void;
    onMouseLeave?: (event: MouseEvent<HTMLElement>) => void;
    onPointerEnter?: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerLeave?: (event: ReactPointerEvent<HTMLElement>) => void;
}

export type FlatSelectItem = {
    type: "group";
    key: string;
    label: ReactNode;
    title?: string;
} | {
    type: "option";
    key: string;
    option: SelectOption<any>;
    index: number;
    synthetic?: boolean;
};

export function normalizeSelectSize(size: SelectSize | undefined): "sm" | "md" | "lg" {
    if (size === "small" || size === "sm") return "sm";
    if (size === "large" || size === "lg") return "lg";
    return "md";
}

export function isOptionGroup(item: unknown): item is SelectOptionGroup<any> {
    return Boolean(item && typeof item === "object" && "options" in item && Array.isArray((item as SelectOptionGroup).options));
}

export function nodeToText(node: unknown): string {
    if (typeof node === "string" || typeof node === "number") return String(node);
    return "";
}

export function defaultFilterOption(input: string, option: SelectOption<any> | undefined, prop: string): boolean {
    if (!option) return false;
    const query = input.trim().toLowerCase();
    if (!query) return true;
    const candidate = option[prop];
    const text = candidate !== undefined ? nodeToText(candidate) : nodeToText(option.label) || nodeToText(option.value);
    return text.toLowerCase().includes(query);
}

export function isValueEmpty(value: unknown): boolean {
    if (value === undefined || value === null) return true;
    if (Array.isArray(value)) return value.length === 0;
    return false;
}

export function splitBySeparators(raw: string, separators: string[]): string[] {
    if (!separators.length) return [raw];
    let parts = [raw];
    for (const sep of separators) {
        if (!sep) continue;
        parts = parts.flatMap((part) => part.split(sep));
    }
    return parts;
}
