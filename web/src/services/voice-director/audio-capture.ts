export const INPUT_SAMPLE_RATE = 16_000;
export const OUTPUT_SAMPLE_RATE = 24_000;

export function downsampleToPcm16(input: Float32Array, fromRate: number, toRate: number): Int16Array {
    if (input.length === 0) return new Int16Array(0);
    if (fromRate === toRate) {
        const out = new Int16Array(input.length);
        for (let i = 0; i < input.length; i += 1) {
            const s = Math.max(-1, Math.min(1, input[i] ?? 0));
            out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
        return out;
    }
    const ratio = fromRate / toRate;
    const outLen = Math.max(1, Math.round(input.length / ratio));
    const out = new Int16Array(outLen);
    for (let i = 0; i < outLen; i += 1) {
        const start = Math.floor(i * ratio);
        const end = Math.min(input.length, Math.floor((i + 1) * ratio));
        let sum = 0;
        let count = 0;
        for (let j = start; j < end; j += 1) {
            sum += input[j] ?? 0;
            count += 1;
        }
        const s = Math.max(-1, Math.min(1, count > 0 ? sum / count : 0));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
}

export function pcm16ToBase64(pcm: Int16Array): string {
    const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    let binary = "";
    const step = 0x4000;
    for (let i = 0; i < bytes.length; i += step) {
        binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + step, bytes.length)));
    }
    return btoa(binary);
}

export function base64ToFloat32Pcm(b64: string): Float32Array<ArrayBuffer> {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const samples = Math.floor(bytes.byteLength / 2);
    const out = new Float32Array(new ArrayBuffer(samples * 4));
    for (let i = 0; i < samples; i += 1) {
        out[i] = view.getInt16(i * 2, true) / 0x8000;
    }
    return out;
}

export function createSilencePcm16Base64(durationMs: number, sampleRate = INPUT_SAMPLE_RATE): string {
    const sampleCount = Math.max(1, Math.round((sampleRate * Math.max(1, durationMs)) / 1000));
    return pcm16ToBase64(new Int16Array(sampleCount));
}

export function computeNormalizedRms(samples: Float32Array): number {
    if (samples.length === 0) return 0;
    let sumSq = 0;
    for (let i = 0; i < samples.length; i += 1) {
        const s = samples[i] ?? 0;
        sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / samples.length);
    return Math.min(1, Math.max(0, rms * 3.8));
}

const WORKLET_PROCESSOR_NAME = "voice-director-capture-processor";
const WORKLET_CHUNK_SAMPLES = 2048;
const LEVEL_THROTTLE_MS = 60;

const WORKLET_SOURCE = `
class VoiceDirectorCaptureProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this._buffer = new Float32Array(${WORKLET_CHUNK_SAMPLES});
        this._offset = 0;
    }
    process(inputs) {
        const channel = inputs[0]?.[0];
        if (!channel || channel.length === 0) return true;
        let idx = 0;
        while (idx < channel.length) {
            const copyCount = Math.min(this._buffer.length - this._offset, channel.length - idx);
            this._buffer.set(channel.subarray(idx, idx + copyCount), this._offset);
            this._offset += copyCount;
            idx += copyCount;
            if (this._offset >= this._buffer.length) {
                const chunk = this._buffer.slice(0);
                this.port.postMessage(chunk, [chunk.buffer]);
                this._offset = 0;
            }
        }
        return true;
    }
}
registerProcessor("${WORKLET_PROCESSOR_NAME}", VoiceDirectorCaptureProcessor);
`;

export type VoiceAudioCaptureHandlers = {
    onPcm16Base64: (audioBase64: string) => void;
    onLevel?: (level: number) => void;
};

/**
 * Captures mono microphone audio as 16kHz PCM16 base64 chunks.
 * Prefers AudioWorkletNode off the main thread and falls back to ScriptProcessorNode
 * only when AudioWorklet is unavailable or blocked by WebView policy.
 */
export class VoiceAudioCapturer {
    private sourceNode: MediaStreamAudioSourceNode | null = null;
    private workletNode: AudioWorkletNode | null = null;
    private scriptNode: ScriptProcessorNode | null = null;
    private silentGain: GainNode | null = null;
    private workletUrl: string | null = null;
    private lastLevelAt = 0;
    private stopped = false;

    async start(stream: MediaStream, inputCtx: AudioContext, handlers: VoiceAudioCaptureHandlers): Promise<"worklet" | "script"> {
        this.stopped = false;
        const fromRate = inputCtx.sampleRate;
        const handleSamples = (samples: Float32Array) => {
            if (this.stopped) return;
            const now = Date.now();
            if (handlers.onLevel && now - this.lastLevelAt >= LEVEL_THROTTLE_MS) {
                this.lastLevelAt = now;
                handlers.onLevel(computeNormalizedRms(samples));
            }
            const pcm16 = downsampleToPcm16(samples, fromRate, INPUT_SAMPLE_RATE);
            if (pcm16.length > 0) {
                handlers.onPcm16Base64(pcm16ToBase64(pcm16));
            }
        };

        const sourceNode = inputCtx.createMediaStreamSource(stream);
        this.sourceNode = sourceNode;
        const silentGain = inputCtx.createGain();
        silentGain.gain.value = 0;
        this.silentGain = silentGain;

        if (typeof AudioWorkletNode !== "undefined" && inputCtx.audioWorklet && typeof URL.createObjectURL === "function") {
            let blobUrl: string | null = null;
            try {
                const blob = new Blob([WORKLET_SOURCE], { type: "application/javascript" });
                blobUrl = URL.createObjectURL(blob);
                this.workletUrl = blobUrl;
                await inputCtx.audioWorklet.addModule(blobUrl);
                if (this.stopped) {
                    this.revokeWorkletUrl();
                    return "worklet";
                }
                const node = new AudioWorkletNode(inputCtx, WORKLET_PROCESSOR_NAME, {
                    numberOfInputs: 1,
                    numberOfOutputs: 1,
                    channelCount: 1,
                });
                node.port.onmessage = (event: MessageEvent<Float32Array>) => {
                    if (event.data instanceof Float32Array) handleSamples(event.data);
                };
                sourceNode.connect(node);
                node.connect(silentGain);
                silentGain.connect(inputCtx.destination);
                this.workletNode = node;
                this.revokeWorkletUrl();
                return "worklet";
            } catch {
                this.revokeWorkletUrl();
                if (this.stopped) return "worklet";
                // Fall through to ScriptProcessorNode below when AudioWorklet cannot initialize.
            }
        }

        const processor = inputCtx.createScriptProcessor(4096, 1, 1);
        processor.onaudioprocess = (event) => {
            handleSamples(event.inputBuffer.getChannelData(0));
        };
        sourceNode.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(inputCtx.destination);
        this.scriptNode = processor;
        return "script";
    }

    private revokeWorkletUrl() {
        if (!this.workletUrl) return;
        try { URL.revokeObjectURL(this.workletUrl); } catch { /* ignore */ }
        this.workletUrl = null;
    }

    stop() {
        this.stopped = true;
        this.revokeWorkletUrl();
        if (this.workletNode) {
            this.workletNode.port.onmessage = null;
            try { this.workletNode.disconnect(); } catch { /* ignore */ }
            this.workletNode = null;
        }
        if (this.scriptNode) {
            this.scriptNode.onaudioprocess = null;
            try { this.scriptNode.disconnect(); } catch { /* ignore */ }
            this.scriptNode = null;
        }
        if (this.silentGain) {
            try { this.silentGain.disconnect(); } catch { /* ignore */ }
            this.silentGain = null;
        }
        if (this.sourceNode) {
            try { this.sourceNode.disconnect(); } catch { /* ignore */ }
            this.sourceNode = null;
        }
    }
}
