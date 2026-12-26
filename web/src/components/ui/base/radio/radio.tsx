import { createContext, useContext, useId, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import "./radio.css";

export interface RadioChangeEvent<T = unknown> {
    target: { value: T };
}

export interface RadioOption<T = string | number> {
    label: ReactNode;
    value: T;
    disabled?: boolean;
}

export interface RadioGroupProps<T = string | number> extends Omit<HTMLAttributes<HTMLDivElement>, "defaultValue" | "onChange"> {
    value?: T;
    defaultValue?: T;
    onChange?: (event: RadioChangeEvent<T>) => void;
    options?: Array<RadioOption<T> | string | number>;
    optionType?: "default" | "button";
    buttonStyle?: "outline" | "solid";
    block?: boolean;
    disabled?: boolean;
    name?: string;
    className?: string;
    style?: CSSProperties;
    children?: ReactNode;
}

export interface RadioProps<T = string | number> {
    value?: T;
    checked?: boolean;
    disabled?: boolean;
    onChange?: (event: RadioChangeEvent<T>) => void;
    className?: string;
    style?: CSSProperties;
    children?: ReactNode;
}

interface RadioGroupContextValue {
    name: string;
    value: unknown;
    disabled: boolean;
    optionType: "default" | "button";
    select: (value: unknown) => void;
}

const RadioGroupContext = createContext<RadioGroupContextValue | null>(null);

function RadioBase<T = string | number>({
    value,
    checked: controlledChecked,
    disabled = false,
    onChange,
    className,
    style,
    children,
}: RadioProps<T>) {
    const group = useContext(RadioGroupContext);
    const isChecked = group ? Object.is(group.value, value) : Boolean(controlledChecked);
    const isDisabled = disabled || Boolean(group?.disabled);
    const isButton = group?.optionType === "button";

    return (
        <label
            data-slot={isButton ? "radio-button" : "radio"}
            data-checked={isChecked ? "true" : undefined}
            data-disabled={isDisabled ? "true" : undefined}
            className={cn(className)}
            style={style}
        >
            <input
                type="radio"
                data-slot="radio-input"
                name={group?.name}
                checked={isChecked}
                disabled={isDisabled}
                value={value === undefined ? undefined : String(value)}
                onChange={() => {
                    if (isDisabled) return;
                    if (group) {
                        group.select(value);
                    } else if (value !== undefined) {
                        onChange?.({ target: { value } });
                    }
                }}
            />
            {!isButton ? <span data-slot="radio-indicator" aria-hidden="true" /> : null}
            <span>{children}</span>
        </label>
    );
}

export function RadioGroup<T = string | number>(rawProps: RadioGroupProps<T>) {
    const {
        value: controlledValue,
        defaultValue,
        onChange,
        options,
        optionType = "default",
        buttonStyle = "outline",
        block = false,
        disabled = false,
        name,
        className,
        style,
        children,
        ...rest
    } = rawProps;

    const generatedName = useId();
    const isControlled = Object.prototype.hasOwnProperty.call(rawProps, "value");
    const [uncontrolledValue, setUncontrolledValue] = useState<unknown>(defaultValue);
    const currentValue = isControlled ? controlledValue : uncontrolledValue;

    const select = (next: unknown) => {
        if (!isControlled) setUncontrolledValue(next);
        onChange?.({ target: { value: next as T } });
    };

    const content = options
        ? options.map((opt) => {
              const normalized: RadioOption<T> =
                  typeof opt === "string" || typeof opt === "number"
                      ? { label: opt, value: opt as unknown as T }
                      : opt;
              return (
                  <RadioBase<T>
                      key={String(normalized.value)}
                      value={normalized.value}
                      disabled={normalized.disabled}
                  >
                      {normalized.label}
                  </RadioBase>
              );
          })
        : children;

    return (
        <RadioGroupContext.Provider
            value={{
                name: name ?? generatedName,
                value: currentValue,
                disabled,
                optionType,
                select,
            }}
        >
            <div
                {...rest}
                role="radiogroup"
                data-slot="radio-group"
                data-option-type={optionType}
                data-button-style={optionType === "button" ? buttonStyle : undefined}
                data-block={block ? "true" : undefined}
                className={cn(className)}
                style={style}
            >
                {content}
            </div>
        </RadioGroupContext.Provider>
    );
}

export const Radio = Object.assign(RadioBase, { Group: RadioGroup });
