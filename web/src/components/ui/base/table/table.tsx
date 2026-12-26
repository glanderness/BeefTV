import type { CSSProperties, Key, ReactNode } from "react";
import { cn } from "@/lib/utils";
import "./table.css";

export interface TableColumnType<T> {
    title?: ReactNode;
    key?: Key;
    dataIndex?: keyof T | string;
    width?: number | string;
    fixed?: "left" | "right" | boolean;
    align?: "left" | "center" | "right";
    className?: string;
    render?: (value: unknown, record: T, index: number) => ReactNode;
}

export type ColumnsType<T> = Array<TableColumnType<T>>;

export interface TableRowSelection<T> {
    selectedRowKeys?: Key[];
    onChange?: (selectedRowKeys: Key[], selectedRows: T[]) => void;
    columnWidth?: number;
}

export interface TableProps<T extends object> {
    rowKey: keyof T | ((record: T) => Key);
    dataSource?: T[];
    columns: ColumnsType<T>;
    size?: "small" | "middle" | "large";
    bordered?: boolean;
    sticky?: boolean;
    pagination?: false;
    scroll?: { x?: number | string; y?: number | string };
    rowSelection?: TableRowSelection<T>;
    locale?: { emptyText?: ReactNode };
    className?: string;
    style?: CSSProperties;
}

function getRowKey<T extends object>(record: T, rowKey: keyof T | ((record: T) => Key)): Key {
    if (typeof rowKey === "function") return rowKey(record);
    return record[rowKey] as unknown as Key;
}

function normalizeWidth(width: number | string | undefined): number {
    if (typeof width === "number") return width;
    if (typeof width === "string") {
        const parsed = Number.parseFloat(width);
        if (Number.isFinite(parsed)) return parsed;
    }
    return 120;
}

function resolveFixedSide(fixed: "left" | "right" | boolean | undefined): "left" | "right" | undefined {
    if (fixed === true || fixed === "left") return "left";
    if (fixed === "right") return "right";
    return undefined;
}

export function Table<T extends object>({
    rowKey,
    dataSource = [],
    columns,
    size = "middle",
    bordered = false,
    sticky = false,
    scroll,
    rowSelection,
    locale,
    className,
    style,
}: TableProps<T>) {
    const selectionWidth = rowSelection?.columnWidth ?? 40;
    const selectedKeys = new Set<Key>(rowSelection?.selectedRowKeys ?? []);
    const allKeys = dataSource.map((record) => getRowKey(record, rowKey));
    const allSelected = allKeys.length > 0 && allKeys.every((key) => selectedKeys.has(key));
    const someSelected = !allSelected && allKeys.some((key) => selectedKeys.has(key));

    const leftOffsets: Array<number | undefined> = [];
    let runningLeft = rowSelection ? selectionWidth : 0;
    for (let i = 0; i < columns.length; i += 1) {
        if (resolveFixedSide(columns[i]?.fixed) === "left") {
            leftOffsets[i] = runningLeft;
            runningLeft += normalizeWidth(columns[i]?.width);
        }
    }

    const rightOffsets: Array<number | undefined> = [];
    let runningRight = 0;
    for (let i = columns.length - 1; i >= 0; i -= 1) {
        if (resolveFixedSide(columns[i]?.fixed) === "right") {
            rightOffsets[i] = runningRight;
            runningRight += normalizeWidth(columns[i]?.width);
        }
    }

    const toggleRow = (record: T, checked: boolean) => {
        if (!rowSelection?.onChange) return;
        const key = getRowKey(record, rowKey);
        const nextSet = new Set<Key>(selectedKeys);
        if (checked) nextSet.add(key);
        else nextSet.delete(key);
        const nextKeys = Array.from(nextSet);
        const nextRows = dataSource.filter((item) => nextSet.has(getRowKey(item, rowKey)));
        rowSelection.onChange(nextKeys, nextRows);
    };

    const toggleAll = (checked: boolean) => {
        if (!rowSelection?.onChange) return;
        if (checked) {
            rowSelection.onChange(allKeys, [...dataSource]);
        } else {
            rowSelection.onChange([], []);
        }
    };

    const bodyStyle: CSSProperties = {
        maxHeight: scroll?.y,
    };
    const tableStyle: CSSProperties = {
        width: scroll?.x !== undefined ? (typeof scroll.x === "number" ? `${scroll.x}px` : scroll.x) : "100%",
    };

    const colSpan = columns.length + (rowSelection ? 1 : 0);

    return (
        <div
            data-slot="table-wrapper"
            data-size={size}
            data-bordered={bordered ? "true" : undefined}
            data-sticky={sticky ? "true" : undefined}
            className={cn(className)}
            style={style}
        >
            <div data-slot="table-body" style={bodyStyle}>
                <table data-slot="table" style={tableStyle}>
                    <colgroup>
                        {rowSelection ? <col style={{ width: selectionWidth }} /> : null}
                        {columns.map((col, idx) => (
                            <col
                                key={String(col.key ?? col.dataIndex ?? idx)}
                                style={col.width !== undefined ? { width: col.width } : undefined}
                            />
                        ))}
                    </colgroup>
                    <thead data-slot="table-head">
                        <tr>
                            {rowSelection ? (
                                <th
                                    data-slot="table-selection-cell"
                                    data-fixed="left"
                                    style={{ left: 0, width: selectionWidth }}
                                >
                                    <input
                                        type="checkbox"
                                        aria-label="全选"
                                        checked={allSelected}
                                        ref={(el) => {
                                            if (el) el.indeterminate = someSelected;
                                        }}
                                        onChange={(event) => toggleAll(event.target.checked)}
                                    />
                                </th>
                            ) : null}
                            {columns.map((col, idx) => {
                                const side = resolveFixedSide(col.fixed);
                                const cellStyle: CSSProperties = {
                                    textAlign: col.align,
                                    left: side === "left" ? leftOffsets[idx] : undefined,
                                    right: side === "right" ? rightOffsets[idx] : undefined,
                                };
                                return (
                                    <th
                                        key={String(col.key ?? col.dataIndex ?? idx)}
                                        data-fixed={side}
                                        className={col.className}
                                        style={cellStyle}
                                    >
                                        {col.title}
                                    </th>
                                );
                            })}
                        </tr>
                    </thead>
                    <tbody data-slot="table-tbody">
                        {dataSource.length === 0 ? (
                            <tr>
                                <td data-slot="table-empty" colSpan={colSpan}>
                                    {locale?.emptyText ?? "暂无数据"}
                                </td>
                            </tr>
                        ) : (
                            dataSource.map((record, rowIndex) => {
                                const key = getRowKey(record, rowKey);
                                const isSelected = selectedKeys.has(key);
                                return (
                                    <tr
                                        key={String(key)}
                                        data-slot="table-row"
                                        data-selected={isSelected ? "true" : undefined}
                                    >
                                        {rowSelection ? (
                                            <td
                                                data-slot="table-selection-cell"
                                                data-fixed="left"
                                                style={{ left: 0, width: selectionWidth }}
                                            >
                                                <input
                                                    type="checkbox"
                                                    aria-label={`选择第 ${rowIndex + 1} 行`}
                                                    checked={isSelected}
                                                    onChange={(event) => toggleRow(record, event.target.checked)}
                                                />
                                            </td>
                                        ) : null}
                                        {columns.map((col, colIndex) => {
                                            const side = resolveFixedSide(col.fixed);
                                            const rawValue = col.dataIndex !== undefined
                                                ? (record as Record<string, unknown>)[String(col.dataIndex)]
                                                : undefined;
                                            const cellStyle: CSSProperties = {
                                                textAlign: col.align,
                                                left: side === "left" ? leftOffsets[colIndex] : undefined,
                                                right: side === "right" ? rightOffsets[colIndex] : undefined,
                                            };
                                            return (
                                                <td
                                                    key={String(col.key ?? col.dataIndex ?? colIndex)}
                                                    data-fixed={side}
                                                    className={col.className}
                                                    style={cellStyle}
                                                >
                                                    {col.render ? col.render(rawValue, record, rowIndex) : (rawValue as ReactNode)}
                                                </td>
                                            );
                                        })}
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
