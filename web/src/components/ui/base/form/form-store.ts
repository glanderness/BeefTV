export type NamePath = string | number | Array<string | number>;
export type InternalNamePath = Array<string | number>;

export interface FormRule {
    required?: boolean;
    whitespace?: boolean;
    type?: "url" | "array" | "string" | "number" | "email";
    min?: number;
    max?: number;
    message?: string;
    validator?: (rule: FormRule, value: any) => Promise<void> | void;
}

export interface FieldErrorInfo {
    name: InternalNamePath;
    errors: string[];
}

export interface ValidateErrorEntity<Values = Record<string, unknown>> {
    values: Values;
    errorFields: FieldErrorInfo[];
}

export interface FieldData {
    name: NamePath;
    value?: unknown;
    errors?: string[];
}

export interface ScrollToFieldOptions {
    block?: ScrollLogicalPosition;
    focus?: boolean;
}

export interface FieldInstanceHandle {
    focus: (options?: FocusOptions & { cursor?: "start" | "end" | "all" }) => void;
}

export interface RegisteredField {
    path: InternalNamePath;
    rules?: FormRule[];
    getControlId: () => string | undefined;
}

export function normalizeNamePath(name: NamePath): InternalNamePath {
    return Array.isArray(name) ? name : [name];
}

export function namePathKey(path: InternalNamePath): string {
    return path.map(String).join(".");
}

export function getIn(obj: unknown, path: InternalNamePath): unknown {
    let cursor: unknown = obj;
    for (const seg of path) {
        if (cursor === null || cursor === undefined || typeof cursor !== "object") return undefined;
        cursor = (cursor as Record<string | number, unknown>)[seg];
    }
    return cursor;
}

export function setIn<T>(obj: T, path: InternalNamePath, value: unknown): T {
    if (path.length === 0) return value as T;
    const [head, ...rest] = path;
    const isIndex = typeof head === "number";
    const base: Record<string | number, unknown> | unknown[] = Array.isArray(obj)
        ? [...obj]
        : obj && typeof obj === "object"
          ? { ...(obj as Record<string | number, unknown>) }
          : isIndex
            ? []
            : {};
    const currentChild = (base as Record<string | number, unknown>)[head!];
    const nextChild = rest.length === 0 ? value : setIn(currentChild, rest, value);
    (base as Record<string | number, unknown>)[head!] = nextChild;
    return base as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

function deepClone<T>(value: T): T {
    if (Array.isArray(value)) return value.map(deepClone) as unknown as T;
    if (isPlainObject(value)) {
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(value)) {
            out[key] = deepClone(value[key]);
        }
        return out as T;
    }
    return value;
}

function mergeShallowDeep(target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
    const next: Record<string, unknown> = { ...target };
    for (const key of Object.keys(patch)) {
        const incoming = patch[key];
        const existing = next[key];
        if (isPlainObject(existing) && isPlainObject(incoming)) {
            next[key] = mergeShallowDeep(existing, incoming);
        } else {
            next[key] = deepClone(incoming);
        }
    }
    return next;
}

function isValidUrl(raw: string): boolean {
    try {
        const parsed = new URL(raw);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
        return false;
    }
}

async function runRules(rules: FormRule[] | undefined, value: unknown): Promise<string[]> {
    if (!rules || rules.length === 0) return [];
    const errors: string[] = [];
    for (const rule of rules) {
        if (rule.required) {
            if (rule.type === "array") {
                const len = Array.isArray(value) ? value.length : 0;
                const minLen = rule.min ?? 1;
                if (len < minLen) {
                    errors.push(rule.message ?? "请至少选择一项");
                    continue;
                }
            } else if (value === undefined || value === null || value === "") {
                errors.push(rule.message ?? "此项为必填");
                continue;
            } else if (rule.whitespace && typeof value === "string" && value.trim().length === 0) {
                errors.push(rule.message ?? "此项不能为空白");
                continue;
            }
        }

        if (rule.type === "url" && typeof value === "string" && value.trim().length > 0) {
            if (!isValidUrl(value.trim())) {
                errors.push(rule.message ?? "请输入有效的链接");
                continue;
            }
        }

        if (rule.type === "array" && Array.isArray(value) && rule.min !== undefined && value.length < rule.min) {
            errors.push(rule.message ?? `请至少选择 ${rule.min} 项`);
            continue;
        }

        if (rule.max !== undefined && typeof value === "string" && value.length > rule.max) {
            errors.push(rule.message ?? `最多 ${rule.max} 个字符`);
            continue;
        }

        if (rule.validator) {
            try {
                await rule.validator(rule, value);
            } catch (error) {
                errors.push(error instanceof Error ? error.message : String(error));
            }
        }
    }
    return errors;
}

function focusElement(el: HTMLElement | null, options?: FocusOptions & { cursor?: "start" | "end" | "all" }) {
    if (!el) return;
    const focusable = el.matches("input, textarea, select, button, [tabindex]")
        ? el
        : el.querySelector<HTMLElement>("input:not([type='hidden']), textarea, select, button, [tabindex]:not([tabindex='-1'])");
    const target = focusable ?? el;
    target.focus({ preventScroll: options?.preventScroll });
    if (options?.cursor && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        const len = target.value.length;
        if (options.cursor === "start") target.setSelectionRange?.(0, 0);
        else if (options.cursor === "end") target.setSelectionRange?.(len, len);
        else if (options.cursor === "all") target.setSelectionRange?.(0, len);
    }
}

export interface FormCallbacks<Values = Record<string, unknown>> {
    onFinish?: (values: Values) => void;
    onFinishFailed?: (errorInfo: ValidateErrorEntity<Values>) => void;
    onValuesChange?: (changedValues: Partial<Values>, allValues: Values) => void;
    scrollToFirstError?: boolean | ScrollToFieldOptions;
}

export class FormStore<Values extends object = Record<string, unknown>> {
    private values: Record<string, unknown> = {};
    private initialValues: Record<string, unknown> = {};
    private initialized = false;
    private errors = new Map<string, string[]>();
    private fields = new Map<string, RegisteredField>();
    private listeners = new Set<() => void>();
    private callbacks: FormCallbacks<Values> = {};
    private version = 0;

    setCallbacks(callbacks: FormCallbacks<Values>) {
        this.callbacks = callbacks;
    }

    initInitialValues(initial?: Partial<Values>) {
        if (initial) {
            this.initialValues = deepClone(initial as Record<string, unknown>);
        }
        if (!this.initialized) {
            this.initialized = true;
            if (initial) {
                this.values = mergeShallowDeep(this.values, initial as Record<string, unknown>);
            }
        }
    }

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    getVersion = (): number => this.version;

    private notify() {
        this.version += 1;
        this.listeners.forEach((listener) => listener());
    }

    registerField(field: RegisteredField): () => void {
        const key = namePathKey(field.path);
        this.fields.set(key, field);
        return () => {
            if (this.fields.get(key) === field) {
                this.fields.delete(key);
            }
        };
    }

    getFieldValue = (name: NamePath): unknown => {
        return getIn(this.values, normalizeNamePath(name));
    };

    getFieldsValue = (nameList?: NamePath[] | true): Values => {
        if (nameList === true || nameList === undefined) {
            return deepClone(this.values) as Values;
        }
        let result: Record<string, unknown> = {};
        for (const name of nameList) {
            const path = normalizeNamePath(name);
            result = setIn(result, path, deepClone(getIn(this.values, path)));
        }
        return result as Values;
    };

    getFieldErrors = (name: NamePath): string[] => {
        return this.errors.get(namePathKey(normalizeNamePath(name))) ?? [];
    };

    setFieldValue = (name: NamePath, value: unknown) => {
        const path = normalizeNamePath(name);
        this.values = setIn(this.values, path, value);
        this.errors.delete(namePathKey(path));
        this.notify();
    };

    updateFromUserInput = (name: NamePath, value: unknown) => {
        const path = normalizeNamePath(name);
        this.values = setIn(this.values, path, value);
        this.errors.delete(namePathKey(path));
        this.notify();
        const changed = setIn({}, path, value) as Partial<Values>;
        this.callbacks.onValuesChange?.(changed, deepClone(this.values) as Values);
    };

    updateListFromUserInput = (
        listPath: NamePath,
        nextItems: unknown[],
        indexMap?: Map<number, number>,
    ) => {
        const path = normalizeNamePath(listPath);
        const prefix = `${namePathKey(path)}.`;
        this.values = setIn(this.values, path, nextItems);
        this.errors.delete(namePathKey(path));
        const remapped = new Map<string, string[]>();
        for (const [key, errs] of this.errors.entries()) {
            if (!key.startsWith(prefix)) {
                remapped.set(key, errs);
                continue;
            }
            if (!indexMap) continue;
            const tail = key.slice(prefix.length);
            const dot = tail.indexOf(".");
            const idxStr = dot === -1 ? tail : tail.slice(0, dot);
            const rest = dot === -1 ? "" : tail.slice(dot);
            const oldIdx = Number(idxStr);
            if (!Number.isInteger(oldIdx) || !indexMap.has(oldIdx)) continue;
            const newIdx = indexMap.get(oldIdx)!;
            remapped.set(`${prefix}${newIdx}${rest}`, errs);
        }
        this.errors = remapped;
        this.notify();
        const changed = setIn({}, path, nextItems) as Partial<Values>;
        this.callbacks.onValuesChange?.(changed, deepClone(this.values) as Values);
    };

    setFieldsValue = (partial: Partial<Values>) => {
        this.values = mergeShallowDeep(this.values, partial as Record<string, unknown>);
        this.notify();
    };

    setFields = (items: FieldData[]) => {
        for (const item of items) {
            const path = normalizeNamePath(item.name);
            const key = namePathKey(path);
            if (Object.prototype.hasOwnProperty.call(item, "value")) {
                this.values = setIn(this.values, path, item.value);
            }
            if (item.errors !== undefined) {
                if (item.errors.length > 0) this.errors.set(key, [...item.errors]);
                else this.errors.delete(key);
            }
        }
        this.notify();
    };

    resetFields = (names?: NamePath[]) => {
        if (!names) {
            this.values = deepClone(this.initialValues);
            this.errors.clear();
        } else {
            for (const name of names) {
                const path = normalizeNamePath(name);
                const key = namePathKey(path);
                this.values = setIn(this.values, path, deepClone(getIn(this.initialValues, path)));
                this.errors.delete(key);
            }
        }
        this.notify();
    };

    validateFields = async (names?: NamePath[]): Promise<Values> => {
        const targets = names
            ? names.map((n) => {
                  const path = normalizeNamePath(n);
                  const key = namePathKey(path);
                  return this.fields.get(key) ?? { path, rules: undefined, getControlId: () => undefined };
              })
            : Array.from(this.fields.values());

        const errorFields: FieldErrorInfo[] = [];
        for (const field of targets) {
            const key = namePathKey(field.path);
            const value = getIn(this.values, field.path);
            const errs = await runRules(field.rules, value);
            if (errs.length > 0) {
                this.errors.set(key, errs);
                errorFields.push({ name: field.path, errors: errs });
            } else {
                this.errors.delete(key);
            }
        }
        this.notify();

        const snapshot = deepClone(this.values) as Values;
        if (errorFields.length > 0) {
            const err: ValidateErrorEntity<Values> = { values: snapshot, errorFields };
            throw err;
        }
        return snapshot;
    };

    submit = () => {
        void this.validateFields().then(
            (values) => {
                this.callbacks.onFinish?.(values);
            },
            (errorInfo: ValidateErrorEntity<Values>) => {
                this.callbacks.onFinishFailed?.(errorInfo);
                const first = errorInfo.errorFields?.[0];
                const scrollOpt = this.callbacks.scrollToFirstError;
                if (first && scrollOpt) {
                    const opts = typeof scrollOpt === "object" ? scrollOpt : { focus: true, block: "center" as const };
                    this.scrollToField(first.name, opts);
                }
            },
        );
    };

    scrollToField = (name: NamePath, options?: ScrollToFieldOptions) => {
        if (typeof document === "undefined") return;
        const path = normalizeNamePath(name);
        const key = namePathKey(path);
        const field = this.fields.get(key);
        const controlId = field?.getControlId();
        const controlEl = controlId ? document.getElementById(controlId) : null;
        const wrapperEl = document.querySelector<HTMLElement>(`[data-field-key="${CSS.escape ? CSS.escape(key) : key}"]`);
        const isHiddenControl = controlEl
            ? controlEl.offsetParent === null && getComputedStyle(controlEl).display === "none"
            : true;
        const el = !isHiddenControl && controlEl ? controlEl : wrapperEl ?? controlEl;
        if (!el) return;
        el.scrollIntoView?.({ block: options?.block ?? "center" });
        if (options?.focus && !isHiddenControl && controlEl) {
            focusElement(controlEl, { preventScroll: true });
        }
    };

    getFieldInstance = (name: NamePath): FieldInstanceHandle | null => {
        if (typeof document === "undefined") return null;
        const key = namePathKey(normalizeNamePath(name));
        const field = this.fields.get(key);
        const controlId = field?.getControlId();
        const el = controlId ? document.getElementById(controlId) : null;
        if (!el) return null;
        return {
            focus: (options) => focusElement(el, options),
        };
    };
}

export type FormInstance<Values extends object = Record<string, unknown>> = Pick<
    FormStore<Values>,
    | "getFieldValue"
    | "getFieldsValue"
    | "setFieldValue"
    | "setFieldsValue"
    | "setFields"
    | "resetFields"
    | "validateFields"
    | "submit"
    | "scrollToField"
    | "getFieldInstance"
    | "getFieldErrors"
    | "subscribe"
    | "getVersion"
    | "registerField"
    | "updateFromUserInput"
    | "updateListFromUserInput"
    | "setCallbacks"
    | "initInitialValues"
>;

export function createFormInstance<Values extends object = Record<string, unknown>>(): FormInstance<Values> {
    return new FormStore<Values>();
}
