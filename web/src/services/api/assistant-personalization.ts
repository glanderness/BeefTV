import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { assistantMutationConfig, assistantReadConfig } from "./agent-assistant-session";
import { http } from "./request";
import type { WebPreferencesView, WebSafePreferencesPayload } from "./web-edition";
import { loadWebPreferences, patchWebPreferences } from "./web-preferences-sync";

export type AssistantPromptTemplate = {
    name: string;
    description: string;
    content: string;
    truncated?: boolean;
    updatedAt?: string;
};

export type AssistantPersonalizationSnapshot = {
    directory: string;
    agentsFile: string;
    promptsDir: string;
    instructions: string;
    instructionsTruncated?: boolean;
    instructionsError?: string;
    instructionsMaxBytes: number;
    prompts: AssistantPromptTemplate[];
    maxPrompts: number;
    promptMaxBytes: number;
};

const WEB_INSTRUCTIONS_MAX_BYTES = 16 * 1024;
const WEB_MAX_PROMPTS = 64;
const WEB_PROMPT_MAX_BYTES = 32 * 1024;

function mapWebPrefsToSnapshot(view: WebPreferencesView): AssistantPersonalizationSnapshot {
    const assistant = view?.preferences?.assistant;
    const rawPrompts = Array.isArray(assistant?.prompts) ? assistant.prompts : [];
    return {
        directory: "云空间偏好配置",
        agentsFile: "cloud://assistant/AGENTS.md",
        promptsDir: "cloud://assistant/prompts",
        instructions: typeof assistant?.instructions === "string" ? assistant.instructions : "",
        instructionsMaxBytes: WEB_INSTRUCTIONS_MAX_BYTES,
        prompts: rawPrompts.map((p) => ({
            name: String(p?.name || ""),
            description: String(p?.description || ""),
            content: String(p?.content || ""),
        })),
        maxPrompts: WEB_MAX_PROMPTS,
        promptMaxBytes: WEB_PROMPT_MAX_BYTES,
    };
}

async function mutateWebAssistantPreferences(
    updater: (current: NonNullable<WebSafePreferencesPayload["assistant"]>) => NonNullable<WebSafePreferencesPayload["assistant"]>,
): Promise<AssistantPersonalizationSnapshot> {
    const updated = await patchWebPreferences((current) => ({
        ...current,
        assistant: updater({
            instructions: current.assistant?.instructions || "",
            prompts: Array.isArray(current.assistant?.prompts) ? [...current.assistant.prompts] : [],
        }),
    }));
    return mapWebPrefsToSnapshot(updated);
}

export async function getAssistantPersonalization(): Promise<AssistantPersonalizationSnapshot> {
    if (isWebWorkspaceMode()) {
        const view = await loadWebPreferences(undefined, { force: true });
        return mapWebPrefsToSnapshot(view);
    }
    const data = await http.get<AssistantPersonalizationSnapshot>(
        "/assistant/personalization",
        await assistantReadConfig(),
    );
    return {
        directory: data?.directory || "",
        agentsFile: data?.agentsFile || "",
        promptsDir: data?.promptsDir || "",
        instructions: data?.instructions || "",
        ...(data?.instructionsTruncated ? { instructionsTruncated: true } : {}),
        ...(data?.instructionsError ? { instructionsError: data.instructionsError } : {}),
        instructionsMaxBytes: data?.instructionsMaxBytes || WEB_INSTRUCTIONS_MAX_BYTES,
        prompts: Array.isArray(data?.prompts) ? data.prompts : [],
        maxPrompts: data?.maxPrompts || WEB_MAX_PROMPTS,
        promptMaxBytes: data?.promptMaxBytes || WEB_PROMPT_MAX_BYTES,
    };
}

export async function saveAssistantInstructions(instructions: string): Promise<AssistantPersonalizationSnapshot> {
    if (isWebWorkspaceMode()) {
        return mutateWebAssistantPreferences((current) => ({
            ...current,
            instructions,
        }));
    }
    return http.put<AssistantPersonalizationSnapshot>(
        "/assistant/personalization/instructions",
        { instructions },
        await assistantMutationConfig(),
    );
}

export async function saveAssistantPromptTemplate(
    name: string,
    payload: { description: string; content: string; overwrite?: boolean },
): Promise<AssistantPersonalizationSnapshot> {
    if (isWebWorkspaceMode()) {
        return mutateWebAssistantPreferences((current) => {
            const existing = Array.isArray(current.prompts) ? [...current.prompts] : [];
            const idx = existing.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
            if (idx >= 0 && payload.overwrite === false) {
                throw new Error(`快捷指令 /${name} 已存在`);
            }
            const nextEntry = { name, description: payload.description, content: payload.content };
            if (idx >= 0) existing[idx] = nextEntry;
            else existing.push(nextEntry);
            return { ...current, prompts: existing };
        });
    }
    return http.put<AssistantPersonalizationSnapshot>(
        `/assistant/personalization/prompts/${encodeURIComponent(name)}`,
        payload,
        await assistantMutationConfig(),
    );
}

export async function deleteAssistantPromptTemplate(name: string): Promise<AssistantPersonalizationSnapshot> {
    if (isWebWorkspaceMode()) {
        return mutateWebAssistantPreferences((current) => ({
            ...current,
            prompts: (current.prompts || []).filter((p) => p.name.toLowerCase() !== name.toLowerCase()),
        }));
    }
    return http.delete<AssistantPersonalizationSnapshot>(
        `/assistant/personalization/prompts/${encodeURIComponent(name)}`,
        await assistantMutationConfig(),
    );
}
