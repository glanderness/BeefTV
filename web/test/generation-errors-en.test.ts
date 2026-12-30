import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { GenerationFailureNotice } from "@/components/generation/generation-failure-notice";
import { useLocaleStore } from "@/i18n/store";
import { explainGenerationError, formatGenerationDiagnostics } from "@/lib/generation-error";
import { CATEGORY_COPY_EN } from "@/lib/generation-error-copy-en";
import { GENERATION_ERROR_CATEGORIES } from "@/lib/generation-error-classifiers";
import { matchUpstreamProviderConstraint } from "@/lib/generation-error-provider-constraints";
import {
    buildUnchangedModerationConfirmDialog,
    resolveFailureBillingBadge,
    resolveFailureChannelLabel,
    resolveFailureDisplayCopy,
    resolveModerationStageHint,
} from "@/lib/generation-failure-ux";
import { moderationErrorCopy } from "@/lib/moderation-error";

const HAN_RE = /[\u4e00-\u9fff]/;

afterEach(() => {
    useLocaleStore.getState().setPreference("zh-CN");
});

describe("generation error English localization", () => {
    test("every category copy in English contains no Chinese characters", () => {
        for (const cat of GENERATION_ERROR_CATEGORIES) {
            const copy = CATEGORY_COPY_EN[cat];
            expect(copy.reason.length).toBeGreaterThan(0);
            expect(HAN_RE.test(copy.reason)).toBe(false);
            expect(HAN_RE.test(copy.action)).toBe(false);
        }
    });

    test("explainGenerationError returns English for core failures and Chinese backend strings when locale is en", () => {
        useLocaleStore.getState().setPreference("en");
        const quotaErr = explainGenerationError({
            code: "insufficient_user_quota",
            message: "账户余额不足，请充值后重试。",
        });
        expect(quotaErr.category).toBe("quota_user");
        expect(HAN_RE.test(quotaErr.message)).toBe(false);
        expect(quotaErr.message).toContain("Insufficient account balance");

        const authErr = explainGenerationError({ status: 401, message: "invalid api key" });
        expect(authErr.category).toBe("auth");
        expect(HAN_RE.test(authErr.message)).toBe(false);
        expect(authErr.message).toContain("Authentication failed");

        const backendWithDebug = explainGenerationError({
            code: "provider_unavailable",
            message: "模型服务暂时不可用。请稍后重试。排查编号：任务 task_123456 · 请求 req_654321",
        });
        expect(HAN_RE.test(backendWithDebug.message)).toBe(false);
        expect(backendWithDebug.message).toContain("Diagnostic ID: Task task_123456 · Request req_654321");

        const deliveryErr = explainGenerationError({ code: "video_delivery_failed", message: "delivery failed" });
        expect(deliveryErr.category).toBe("delivery_failed");
        expect(HAN_RE.test(deliveryErr.message)).toBe(false);
    });

    test("explainGenerationError preserves Chinese output when locale is zh-CN", () => {
        useLocaleStore.getState().setPreference("zh-CN");
        const quotaErr = explainGenerationError({ code: "insufficient_user_quota", message: "insufficient" });
        expect(quotaErr.reason).toContain("当前账号可用额度不足");
        expect(quotaErr.message).toContain("。");
    });

    test("moderationErrorCopy and matchUpstreamProviderConstraint localize to English cleanly", () => {
        const copyright = moderationErrorCopy("OutputAudioSensitiveContentDetected.PolicyViolation", "", "en");
        expect(copyright).toBeDefined();
        expect(HAN_RE.test(copyright!.reason)).toBe(false);
        expect(HAN_RE.test(copyright!.action)).toBe(false);
        expect(copyright!.reason).toContain("copyright review");

        const likeness = moderationErrorCopy("InputImageSensitiveContentDetected.PrivacyInformation", "", "en");
        expect(likeness?.reason).toContain("real person");
        expect(HAN_RE.test(likeness!.reason)).toBe(false);

        const dur = matchUpstreamProviderConstraint("duration must be at most 15s, got 22.4s", "en");
        expect(dur?.reason).toContain("max 15s");
        expect(HAN_RE.test(dur!.reason)).toBe(false);

        const size = matchUpstreamProviderConstraint("size of the input image (12MB) exceeds the limit (10MB)", "en");
        expect(size?.reason).toContain("12MB");
        expect(HAN_RE.test(size!.reason)).toBe(false);

        const voice = matchUpstreamProviderConstraint("voice id not exist", "en");
        expect(voice?.reason).toContain("voice");
        expect(HAN_RE.test(voice!.reason)).toBe(false);
    });

    test("failure UX dialogs, billing badges, stage hints, and GenerationFailureNotice render in English", () => {
        useLocaleStore.getState().setPreference("en");
        const dialog = buildUnchangedModerationConfirmDialog({ onEditInput: () => {} });
        expect(HAN_RE.test(dialog.title)).toBe(false);
        expect(HAN_RE.test(dialog.content)).toBe(false);
        expect(dialog.okText).toBe("Retry anyway");
        expect(dialog.cancelText).toBe("Edit input");

        const explained = explainGenerationError({ code: "moderation_output", message: "output safety" });
        const stageHint = resolveModerationStageHint(explained);
        expect(stageHint).toBeDefined();
        expect(HAN_RE.test(stageHint!)).toBe(false);

        const badge = resolveFailureBillingBadge({
            explanation: explained,
            outcome: { phase: "failed", regenerate: "allowed", reason: "refunded" },
            taskId: "task_abc",
        });
        expect(badge?.label).toBe("No charge · Refunded");

        const html = renderToStaticMarkup(
            createElement(GenerationFailureNotice, {
                explanation: explained,
                onRetry: () => {},
                onOpenDetails: () => {},
                billingBadge: badge,
                stageHint,
            }),
        );
        expect(HAN_RE.test(html)).toBe(false);
        expect(html).toContain("No charge · Refunded");
        expect(html).toContain("Your prompt was accepted");
        expect(html).toContain("View details");
        expect(html).toContain("Copy diagnostics");

        const retryableExplained = explainGenerationError({ code: "provider_unavailable", message: "service unavailable" });
        const retryHtml = renderToStaticMarkup(
            createElement(GenerationFailureNotice, {
                explanation: retryableExplained,
                onRetry: () => {},
                onOpenDetails: () => {},
            }),
        );
        expect(HAN_RE.test(retryHtml)).toBe(false);
        expect(retryHtml).toContain("Regenerate");
        expect(retryHtml).toContain("View details");
    });

    test("resolveFailureDisplayCopy, formatGenerationDiagnostics, and explicit locale override stay isolated", () => {
        useLocaleStore.getState().setPreference("en");

        const enDisplay = resolveFailureDisplayCopy({
            reason: "Generation failed. Please check the details before trying again.",
            upstreamDetail: "Upstream response: provider_unavailable",
            channelLabel: "Kling",
        });
        expect(enDisplay.detail).toBe("Provider response: provider_unavailable");
        expect(enDisplay.reason).toBe("Kling is temporarily unavailable");
        expect(HAN_RE.test(enDisplay.reason)).toBe(false);
        expect(HAN_RE.test(enDisplay.action)).toBe(false);
        expect(HAN_RE.test(enDisplay.detail)).toBe(false);

        const enDetailsDialog = resolveFailureDisplayCopy({
            reason: "Generation failed. Please check the details before trying again.",
            inDetailsDialog: true,
        });
        expect(enDetailsDialog.reason).toBe("This generation did not finish");

        const label = resolveFailureChannelLabel(
            { channels: [{ id: "kling", name: "Kling · Video", enabled: true }] as never },
            "kling/v4",
            "kling",
        );
        expect(label).toBe("Kling");

        const explainedEn = explainGenerationError({
            code: "provider_unavailable",
            message: "service unavailable",
            requestId: "req_123456",
        });
        const diagEn = formatGenerationDiagnostics(explainedEn, {
            taskId: "task_999999",
            providerRequestId: "srv_111111",
            model: "seedance-2.5",
            locale: "en",
        });
        expect(HAN_RE.test(diagEn)).toBe(false);
        expect(diagEn).toContain("Diagnostics version: 3");
        expect(diagEn).toContain("Support reference ID: srv_111111");

        // Explicit locale override under mismatched active locale
        const zhOverride = explainGenerationError(
            { code: "OutputAudioSensitiveContentDetected.PolicyViolation", message: "policy violation" },
            { locale: "zh-CN" },
        );
        expect(HAN_RE.test(zhOverride.reason)).toBe(true);
        expect(zhOverride.reason).not.toContain("copyright review");

        useLocaleStore.getState().setPreference("zh-CN");
        const enOverride = explainGenerationError(
            { code: "OutputAudioSensitiveContentDetected.PolicyViolation", message: "policy violation" },
            { locale: "en" },
        );
        expect(HAN_RE.test(enOverride.reason)).toBe(false);
        expect(enOverride.reason).toContain("copyright review");

        const zhDisplay = resolveFailureDisplayCopy({
            reason: "生成失败。请查看详情后再决定是否重试。",
            upstreamDetail: "上游返回：provider_unavailable",
            channelLabel: "可灵",
        });
        expect(zhDisplay.detail).toBe("渠道返回：provider_unavailable");
        expect(zhDisplay.reason).toBe("可灵暂不可用");
    });
});
