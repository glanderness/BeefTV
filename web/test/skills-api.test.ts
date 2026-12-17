import { expect, test } from "bun:test";

import { apiClient } from "@/services/api/request";
import { invalidateAddedSkillsCache, listAddedSkills } from "@/services/api/skills";

test("added Skills retries a transient backend proxy failure", async () => {
    const original = apiClient.request;
    let attempts = 0;
    apiClient.request = (async () => {
        attempts += 1;
        if (attempts === 1) {
            throw {
                isAxiosError: true,
                message: "Request failed with status code 502",
                response: { status: 502, data: "Bad Gateway", headers: {} },
            };
        }
        return { data: { code: 0, data: { skills: [] }, msg: "ok" }, status: 200, headers: {} };
    }) as typeof apiClient.request;

    try {
        await expect(listAddedSkills()).resolves.toEqual({ skills: [] });
        expect(attempts).toBe(2);
    } finally {
        apiClient.request = original;
    }
});

test("a change to enabled skills supersedes an in-flight list and its cache", async () => {
    const original = apiClient.request;
    invalidateAddedSkillsCache();
    let attempts = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    apiClient.request = (async () => {
        const first = ++attempts === 1;
        if (first) await gate;
        return { data: { code: 0, data: { skills: first ? [{ skillId: "removed" }] : [] } }, status: 200, headers: {} };
    }) as typeof apiClient.request;
    try {
        const previous = listAddedSkills();
        invalidateAddedSkillsCache();
        const current = listAddedSkills();
        expect(attempts).toBe(2);
        await expect(current).resolves.toEqual({ skills: [] });
        release();
        await expect(previous).resolves.toEqual({ skills: [] });
        await expect(listAddedSkills()).resolves.toEqual({ skills: [] });
        expect(attempts).toBe(2);
    } finally {
        release();
        apiClient.request = original;
        invalidateAddedSkillsCache();
    }
});
