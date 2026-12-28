import type { CanvasGroupTemplate } from "@/lib/canvas/canvas-group-template";
import { http } from "@/services/api/request";

export const CANVAS_GROUP_TEMPLATES_QUERY_KEY = ["canvas-group-templates"] as const;

const LOCAL_FALLBACK_STORAGE_KEY = "beeftv:canvas-group-templates:v1";

function readLocalFallback(): CanvasGroupTemplate[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = window.localStorage.getItem(LOCAL_FALLBACK_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as CanvasGroupTemplate[]) : [];
    } catch {
        return [];
    }
}

function writeLocalFallback(items: CanvasGroupTemplate[]) {
    if (typeof window === "undefined") return;
    try {
        window.localStorage.setItem(LOCAL_FALLBACK_STORAGE_KEY, JSON.stringify(items));
    } catch {
        // ignore quota errors
    }
}

function shouldUseLocalFallback(error: unknown): boolean {
    const status = (error as { response?: { status?: number } })?.response?.status;
    return status === 401 || status === 403 || status === 404;
}

export type CanvasGroupTemplateBundle = {
    templates: CanvasGroupTemplate[];
    builtinTemplates: CanvasGroupTemplate[];
};

export async function listCanvasGroupTemplateBundle(signal?: AbortSignal): Promise<CanvasGroupTemplateBundle> {
    try {
        const data = await http.get<{ templates?: CanvasGroupTemplate[]; builtinTemplates?: CanvasGroupTemplate[] }>("/canvas-group-templates", { signal });
        const list = Array.isArray(data?.templates) ? data.templates : [];
        const builtinTemplates = Array.isArray(data?.builtinTemplates) ? data.builtinTemplates : [];
        writeLocalFallback(list);
        return { templates: list, builtinTemplates };
    } catch (error) {
        if (shouldUseLocalFallback(error)) {
            return { templates: readLocalFallback(), builtinTemplates: [] };
        }
        throw error;
    }
}

export async function listCanvasGroupTemplates(signal?: AbortSignal): Promise<CanvasGroupTemplate[]> {
    const bundle = await listCanvasGroupTemplateBundle(signal);
    return bundle.templates;
}

export async function saveCanvasGroupTemplate(template: CanvasGroupTemplate): Promise<CanvasGroupTemplate> {
    try {
        const data = await http.post<{ template: CanvasGroupTemplate }>("/canvas-group-templates", template);
        const saved = data.template;
        const local = readLocalFallback().filter((item) => item.id !== saved.id);
        writeLocalFallback([saved, ...local]);
        return saved;
    } catch (error) {
        if (shouldUseLocalFallback(error)) {
            const now = new Date().toISOString();
            const saved = { ...template, updatedAt: now, createdAt: template.createdAt || now };
            const local = readLocalFallback().filter((item) => item.id !== saved.id);
            writeLocalFallback([saved, ...local]);
            return saved;
        }
        throw error;
    }
}

export async function updateCanvasGroupTemplateMeta(
    id: string,
    patch: { title: string; description?: string; tags?: string[] },
): Promise<CanvasGroupTemplate> {
    try {
        const data = await http.patch<{ template: CanvasGroupTemplate }>(`/canvas-group-templates/${encodeURIComponent(id)}`, patch);
        const updated = data.template;
        const local = readLocalFallback().map((item) => (item.id === updated.id ? updated : item));
        writeLocalFallback(local);
        return updated;
    } catch (error) {
        if (shouldUseLocalFallback(error)) {
            const local = readLocalFallback();
            const target = local.find((item) => item.id === id);
            if (!target) throw error;
            const updated: CanvasGroupTemplate = {
                ...target,
                title: patch.title.trim() || target.title,
                description: patch.description !== undefined ? (patch.description.trim() || undefined) : target.description,
                tags: patch.tags !== undefined ? patch.tags : target.tags,
                updatedAt: new Date().toISOString(),
            };
            writeLocalFallback(local.map((item) => (item.id === id ? updated : item)));
            return updated;
        }
        throw error;
    }
}

export async function deleteCanvasGroupTemplate(id: string): Promise<void> {
    try {
        await http.delete(`/canvas-group-templates/${encodeURIComponent(id)}`);
        writeLocalFallback(readLocalFallback().filter((item) => item.id !== id));
    } catch (error) {
        if (shouldUseLocalFallback(error)) {
            writeLocalFallback(readLocalFallback().filter((item) => item.id !== id));
            return;
        }
        throw error;
    }
}
