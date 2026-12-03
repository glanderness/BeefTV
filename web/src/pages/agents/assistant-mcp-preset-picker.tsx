import { Input, Tag } from "antd";
import { ChevronRight } from "lucide-react";

import {
    ASSISTANT_MCP_PRESETS,
    approvalPolicyShortLabel,
    type AssistantMcpPreset,
} from "./assistant-mcp-presets";

type PresetPickerProps = {
    onSelect: (preset: AssistantMcpPreset) => void;
};

export function AssistantMcpPresetPicker({ onSelect }: PresetPickerProps) {
    return (
        <div className="agent-mcp-preset-list" role="list" aria-label="常用专业工具 MCP 预设">
            {ASSISTANT_MCP_PRESETS.map((preset) => (
                <button
                    key={preset.id}
                    type="button"
                    role="listitem"
                    className="agent-mcp-preset-card"
                    data-mcp-preset={preset.id}
                    onClick={() => onSelect(preset)}
                >
                    <div className="agent-mcp-preset-card-head">
                        <span className="agent-mcp-preset-title">{preset.title}</span>
                        <ChevronRight size={15} className="agent-mcp-preset-arrow" aria-hidden="true" />
                    </div>
                    <p className="agent-mcp-preset-summary">{preset.summary}</p>
                    <div className="agent-mcp-preset-tags">
                        <Tag variant="filled">{preset.category}</Tag>
                        <Tag variant="filled">{preset.transport === "http" ? "HTTP" : "本地命令"}</Tag>
                        <Tag variant="filled">{approvalPolicyShortLabel(preset.approvalPolicy)}</Tag>
                    </div>
                </button>
            ))}
        </div>
    );
}

type PresetGuideProps = {
    preset: AssistantMcpPreset;
    values: Record<string, string>;
    onChangeValue: (key: string, value: string) => void;
};

export function AssistantMcpPresetGuide({ preset, values, onChangeValue }: PresetGuideProps) {
    return (
        <div className="agent-mcp-preset-guide">
            <details className="agent-mcp-checklist">
                <summary>准备清单（{preset.prerequisites.length} 项）</summary>
                <ol>
                    {preset.prerequisites.map((step, index) => (
                        <li key={index}>{step}</li>
                    ))}
                </ol>
            </details>

            {preset.guidedFields.length > 0 && (
                <div className="agent-mcp-guided-fields">
                    {preset.guidedFields.map((field) => (
                        <label key={`${field.target}:${field.key}`} className="agent-mcp-field">
                            <span>
                                {field.label}
                                {field.required ? " *" : ""}
                            </span>
                            {field.secret ? (
                                <Input.Password
                                    value={values[field.key] ?? ""}
                                    placeholder={field.placeholder}
                                    onChange={(e) => onChangeValue(field.key, e.target.value)}
                                />
                            ) : (
                                <Input
                                    value={values[field.key] ?? ""}
                                    placeholder={field.placeholder}
                                    onChange={(e) => onChangeValue(field.key, e.target.value)}
                                />
                            )}
                            {field.hint ? <span className="agent-mcp-field-hint">{field.hint}</span> : null}
                        </label>
                    ))}
                </div>
            )}
        </div>
    );
}
