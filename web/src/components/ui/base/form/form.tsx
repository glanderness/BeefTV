import {
    cloneElement,
    createContext,
    isValidElement,
    useContext,
    useEffect,
    useId,
    useRef,
    useSyncExternalStore,
    type CSSProperties,
    type FormEvent,
    type FormHTMLAttributes,
    type ReactElement,
    type ReactNode,
} from "react";
import { Input, InputNumber, PasswordInput, SearchInput, TextArea } from "@/components/ui/base/input";
import { AutoComplete, Select } from "@/components/ui/base/select";
import { cn } from "@/lib/utils";
import {
    createFormInstance,
    namePathKey,
    normalizeNamePath,
    type FormInstance,
    type FormRule,
    type InternalNamePath,
    type NamePath,
    type ScrollToFieldOptions,
    type ValidateErrorEntity,
} from "./form-store";
import "./form.css";

export type FormLayout = "vertical" | "horizontal" | "inline";

export interface FormProps<Values extends object = Record<string, unknown>>
    extends Omit<FormHTMLAttributes<HTMLFormElement>, "onSubmit"> {
    form?: FormInstance<Values>;
    name?: string;
    layout?: FormLayout;
    requiredMark?: boolean;
    initialValues?: Partial<Values>;
    disabled?: boolean;
    scrollToFirstError?: boolean | ScrollToFieldOptions;
    onFinish?: (values: Values) => void;
    onFinishFailed?: (errorInfo: ValidateErrorEntity<Values>) => void;
    onValuesChange?: (changedValues: Partial<Values>, allValues: Values) => void;
    className?: string;
    style?: CSSProperties;
    children?: ReactNode;
}

export interface FormItemProps {
    name?: NamePath;
    label?: ReactNode;
    htmlFor?: string;
    rules?: FormRule[];
    valuePropName?: string;
    getValueFromEvent?: (...args: any[]) => any;
    extra?: ReactNode;
    help?: ReactNode;
    hidden?: boolean;
    className?: string;
    style?: CSSProperties;
    children?: ReactNode;
}

export interface FormListFieldData {
    key: number;
    name: number;
}

export interface FormListOperations {
    add: (defaultValue?: unknown, index?: number) => void;
    remove: (index: number | number[]) => void;
}

export interface FormListProps {
    name: NamePath;
    children: (fields: FormListFieldData[], operations: FormListOperations) => ReactNode;
}

interface FormContextValue {
    store: FormInstance<Record<string, unknown>>;
    formName?: string;
    fallbackPrefix: string;
    requiredMark: boolean;
    disabled: boolean;
}

const FormContext = createContext<FormContextValue | null>(null);
const FormListContext = createContext<InternalNamePath | null>(null);

export function useForm<Values extends object = Record<string, unknown>>(
    existing?: FormInstance<Values>,
): [FormInstance<Values>] {
    const ref = useRef<FormInstance<Values> | null>(existing ?? null);
    if (!ref.current) {
        ref.current = createFormInstance<Values>();
    }
    return [ref.current];
}

export function useWatch<Values extends object, K extends keyof Values>(
    name: K,
    form?: FormInstance<Values>,
): Values[K] | undefined;
export function useWatch<T = any>(
    name: NamePath,
    form?: FormInstance<any>,
): T;
export function useWatch<T = any>(
    name: NamePath,
    form?: FormInstance<any>,
): T | undefined {
    const ctx = useContext(FormContext);
    const store = (form ?? ctx?.store) as FormInstance<Record<string, unknown>> | undefined;
    useSyncExternalStore(
        store ? store.subscribe : () => () => {},
        store ? store.getVersion : () => 0,
        store ? store.getVersion : () => 0,
    );
    if (!store) return undefined;
    return store.getFieldValue(name) as T | undefined;
}

const TEXT_CONTROL_TYPES = new Set<unknown>([Input, PasswordInput, SearchInput, TextArea]);
const STATUS_CONTROL_TYPES = new Set<unknown>([Input, PasswordInput, SearchInput, TextArea, InputNumber, Select, AutoComplete]);

function isTextControlElement(element: ReactElement<Record<string, unknown>>): boolean {
    if (TEXT_CONTROL_TYPES.has(element.type)) return true;
    if (element.type === "textarea") return true;
    if (element.type === "input") {
        const inputType = String(element.props?.type ?? "text").toLowerCase();
        return inputType !== "file" && inputType !== "checkbox" && inputType !== "radio";
    }
    return false;
}

function extractEventValue(args: unknown[], valuePropName: string): unknown {
    const first = args[0];
    if (first && typeof first === "object" && "target" in first) {
        const target = (first as { target: Record<string, unknown> }).target;
        if (target && typeof target === "object") {
            if (valuePropName === "checked" && "checked" in target) return target.checked;
            if ("value" in target) return target.value;
        }
    }
    return first;
}

function FormBase<Values extends object = Record<string, unknown>>({
    form,
    id,
    name,
    layout = "vertical",
    requiredMark = true,
    initialValues,
    disabled = false,
    scrollToFirstError = false,
    onFinish,
    onFinishFailed,
    onValuesChange,
    className,
    style,
    children,
    ...rest
}: FormProps<Values>) {
    const [internalForm] = useForm<Values>(form);
    const store = form ?? internalForm;
    const fallbackPrefix = useId();

    store.initInitialValues(initialValues);
    store.setCallbacks({ onFinish, onFinishFailed, onValuesChange, scrollToFirstError });

    const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        event.stopPropagation();
        store.submit();
    };

    return (
        <FormContext.Provider
            value={{
                store: store as unknown as FormInstance<Record<string, unknown>>,
                formName: name ?? id,
                fallbackPrefix,
                requiredMark,
                disabled,
            }}
        >
            <form
                {...rest}
                id={id}
                name={name}
                noValidate
                data-slot="form"
                data-layout={layout}
                className={cn(className)}
                style={style}
                onSubmit={handleSubmit}
            >
                {children}
            </form>
        </FormContext.Provider>
    );
}

function FormItem({
    name,
    label,
    htmlFor,
    rules,
    valuePropName = "value",
    getValueFromEvent,
    extra,
    help,
    hidden = false,
    className,
    style,
    children,
}: FormItemProps) {
    const ctx = useContext(FormContext);
    const listPrefix = useContext(FormListContext);
    const store = ctx?.store;

    useSyncExternalStore(
        store ? store.subscribe : () => () => {},
        store ? store.getVersion : () => 0,
        store ? store.getVersion : () => 0,
    );

    const fullPath: InternalNamePath | null = name !== undefined
        ? listPrefix
            ? [...listPrefix, ...normalizeNamePath(name)]
            : normalizeNamePath(name)
        : null;
    const fieldKey = fullPath ? namePathKey(fullPath) : undefined;
    const controlId = htmlFor ?? (
        fullPath && ctx
            ? `${ctx.formName ?? ctx.fallbackPrefix}_${fullPath.map(String).join("_")}`
            : undefined
    );
    const explainId = controlId ? `${controlId}_explain` : undefined;

    const rulesRef = useRef(rules);
    rulesRef.current = rules;
    const controlIdRef = useRef(controlId);
    controlIdRef.current = controlId;

    useEffect(() => {
        if (!store || !fullPath) return;
        return store.registerField({
            path: fullPath,
            get rules() {
                return rulesRef.current;
            },
            getControlId: () => controlIdRef.current,
        });
    }, [store, fieldKey]);

    const errors = store && fullPath ? store.getFieldErrors(fullPath) : [];
    const hasError = errors.length > 0;
    const isRequired = Boolean(rules?.some((rule) => rule.required));
    const showRequiredMark = Boolean(ctx?.requiredMark && isRequired);
    const explainContent = hasError ? errors.join("；") : help;

    let renderedChild = children;
    if (isValidElement(children)) {
        const element = children as ReactElement<Record<string, unknown>>;
        const childProps = element.props ?? {};
        const injected: Record<string, unknown> = {};

        if (fullPath && store) {
            const rawValue = store.getFieldValue(fullPath);
            if (valuePropName === "checked") {
                injected.checked = Boolean(rawValue);
            } else if (valuePropName === "value" && isTextControlElement(element)) {
                injected.value = rawValue ?? "";
            } else {
                injected[valuePropName] = rawValue;
            }
            injected.onChange = (...args: unknown[]) => {
                const nextValue = getValueFromEvent
                    ? getValueFromEvent(...args)
                    : extractEventValue(args, valuePropName);
                store.updateFromUserInput(fullPath, nextValue);
                if (typeof childProps.onChange === "function") {
                    (childProps.onChange as (...innerArgs: unknown[]) => void)(...args);
                }
            };
        }
        if (controlId && childProps.id === undefined) {
            injected.id = controlId;
        }
        if (isRequired && childProps["aria-required"] === undefined) {
            injected["aria-required"] = "true";
        }
        if (hasError) {
            injected["aria-invalid"] = "true";
            if (STATUS_CONTROL_TYPES.has(element.type) && childProps.status === undefined) {
                injected.status = "error";
            }
        }
        if (explainContent && explainId && childProps["aria-describedby"] === undefined) {
            injected["aria-describedby"] = explainId;
        }
        if (ctx?.disabled && childProps.disabled === undefined) {
            injected.disabled = true;
        }

        renderedChild = cloneElement(element, injected);
    }

    return (
        <div
            hidden={hidden || undefined}
            data-slot="form-item"
            data-has-error={hasError ? "true" : undefined}
            data-hidden={hidden ? "true" : undefined}
            data-field-key={fieldKey}
            className={cn(className)}
            style={style}
        >
            <div data-slot="form-item-row">
                {label !== undefined ? (
                    <div data-slot="form-item-label">
                        <label htmlFor={controlId} data-required={showRequiredMark ? "true" : undefined}>
                            {label}
                        </label>
                    </div>
                ) : null}
                <div data-slot="form-item-control">
                    {renderedChild}
                    {explainContent ? (
                        <div
                            id={explainId}
                            role={hasError ? "alert" : undefined}
                            data-slot="form-item-explain"
                        >
                            {explainContent}
                        </div>
                    ) : null}
                    {extra ? <div data-slot="form-item-extra">{extra}</div> : null}
                </div>
            </div>
        </div>
    );
}

function FormList({ name, children }: FormListProps) {
    const ctx = useContext(FormContext);
    const parentPrefix = useContext(FormListContext);
    const store = ctx?.store;
    const keyCounterRef = useRef(0);
    const keysRef = useRef<number[]>([]);

    useSyncExternalStore(
        store ? store.subscribe : () => () => {},
        store ? store.getVersion : () => 0,
        store ? store.getVersion : () => 0,
    );

    const listPath = parentPrefix
        ? [...parentPrefix, ...normalizeNamePath(name)]
        : normalizeNamePath(name);
    const rawValue = store ? store.getFieldValue(listPath) : undefined;
    const items = Array.isArray(rawValue) ? rawValue : [];

    while (keysRef.current.length < items.length) {
        keysRef.current.push(keyCounterRef.current++);
    }
    if (keysRef.current.length > items.length) {
        keysRef.current = keysRef.current.slice(0, items.length);
    }

    const fields: FormListFieldData[] = items.map((_, index) => ({
        key: keysRef.current[index]!,
        name: index,
    }));

    const add = (defaultValue?: unknown, insertIndex?: number) => {
        if (!store) return;
        const next = [...items];
        const newKey = keyCounterRef.current++;
        const indexMap = new Map<number, number>();
        if (insertIndex !== undefined && insertIndex >= 0 && insertIndex <= next.length) {
            next.splice(insertIndex, 0, defaultValue);
            keysRef.current.splice(insertIndex, 0, newKey);
            for (let i = 0; i < items.length; i += 1) {
                indexMap.set(i, i >= insertIndex ? i + 1 : i);
            }
        } else {
            next.push(defaultValue);
            keysRef.current.push(newKey);
            for (let i = 0; i < items.length; i += 1) {
                indexMap.set(i, i);
            }
        }
        store.updateListFromUserInput(listPath, next, indexMap);
    };

    const remove = (index: number | number[]) => {
        if (!store) return;
        const removeSet = new Set(Array.isArray(index) ? index : [index]);
        const next = items.filter((_, idx) => !removeSet.has(idx));
        keysRef.current = keysRef.current.filter((_, idx) => !removeSet.has(idx));
        const indexMap = new Map<number, number>();
        let nextIdx = 0;
        for (let i = 0; i < items.length; i += 1) {
            if (!removeSet.has(i)) {
                indexMap.set(i, nextIdx++);
            }
        }
        store.updateListFromUserInput(listPath, next, indexMap);
    };

    return (
        <FormListContext.Provider value={listPath}>
            {children(fields, { add, remove })}
        </FormListContext.Provider>
    );
}

export const Form = Object.assign(FormBase, {
    Item: FormItem,
    List: FormList,
    useForm,
    useWatch,
});
