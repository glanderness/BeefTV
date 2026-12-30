import { afterEach, describe, expect, it } from "bun:test";

import { useLocaleStore } from "@/i18n/store";
import {
    agentAssistantFailureText,
    agentAssistantTurnErrorText,
} from "@/services/api/agent-assistant-types";

describe("agentAssistantFailureText i18n", () => {
    const initialLocale = useLocaleStore.getState().locale;

    afterEach(() => {
        useLocaleStore.setState({ locale: initialLocale, preference: initialLocale });
    });

    it("returns English copy for quota and model errors under en locale", () => {
        useLocaleStore.setState({ locale: "en", preference: "en" });
        expect(agentAssistantFailureText("provider_quota_exhausted")).toContain("Insufficient balance or credit");
        expect(agentAssistantTurnErrorText("model_error", "raw upstream error")).toBe("Reply interrupted");
        expect(agentAssistantFailureText("unknown_reason")).toContain("temporarily unavailable");
    });

    it("returns Chinese copy for quota and model errors under zh-CN locale", () => {
        useLocaleStore.setState({ locale: "zh-CN", preference: "zh-CN" });
        expect(agentAssistantFailureText("provider_quota_exhausted")).toContain("余额不足");
        expect(agentAssistantTurnErrorText("model_error", "raw upstream error")).toBe("回复中途中断");
        expect(agentAssistantFailureText("unknown_reason")).toContain("暂时不可用");
    });
});
