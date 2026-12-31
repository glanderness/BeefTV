import { create } from "zustand";

import {
    resolveInteractiveTour,
    type BuiltinTourId,
    type InteractiveTourDefinition,
    type InteractiveTourStep,
} from "./tour-catalog";

type InteractiveTourState = {
    activeTour: InteractiveTourDefinition | null;
    stepIndex: number;
    source: "user" | "agent";
    startTour: (
        input: BuiltinTourId | { tourId?: string; tourTitle?: string; tourSteps?: InteractiveTourStep[] },
        source?: "user" | "agent",
    ) => boolean;
    stopTour: () => void;
    nextStep: () => void;
    prevStep: () => void;
    goToStep: (index: number) => void;
};

export const useInteractiveTourStore = create<InteractiveTourState>((set, get) => ({
    activeTour: null,
    stepIndex: 0,
    source: "user",

    startTour(input, source = "user") {
        const resolved =
            typeof input === "string"
                ? resolveInteractiveTour({ tourId: input })
                : resolveInteractiveTour(input);
        if (!resolved || resolved.steps.length === 0) return false;
        set({ activeTour: resolved, stepIndex: 0, source });
        return true;
    },

    stopTour() {
        set({ activeTour: null, stepIndex: 0 });
    },

    nextStep() {
        const { activeTour, stepIndex } = get();
        if (!activeTour) return;
        if (stepIndex + 1 >= activeTour.steps.length) {
            set({ activeTour: null, stepIndex: 0 });
            return;
        }
        set({ stepIndex: stepIndex + 1 });
    },

    prevStep() {
        const { stepIndex } = get();
        if (stepIndex <= 0) return;
        set({ stepIndex: stepIndex - 1 });
    },

    goToStep(index) {
        const { activeTour } = get();
        if (!activeTour) return;
        const clamped = Math.max(0, Math.min(activeTour.steps.length - 1, index));
        set({ stepIndex: clamped });
    },
}));
