import { expect, test } from "bun:test";
import { isExternalGuardrailUnguarded } from "@/pages/agents/external-guardrail-section";

test("isExternalGuardrailUnguarded flags allow mode with both caps at 0", () => {
    expect(isExternalGuardrailUnguarded("allow", 0, 0)).toBeTrue();
    expect(isExternalGuardrailUnguarded("allow", 20, 0)).toBeFalse();
    expect(isExternalGuardrailUnguarded("allow", 0, 100)).toBeFalse();
    expect(isExternalGuardrailUnguarded("allow", 20, 100)).toBeFalse();
    expect(isExternalGuardrailUnguarded("propose_only", 0, 0)).toBeFalse();
});
