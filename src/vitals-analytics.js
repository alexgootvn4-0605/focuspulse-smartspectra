import {
    computeAutonomicCoherence,
    computeAdaptivePacer,
    evaluateMicroBreak,
} from '../docs/analytics.js';

export { computeAutonomicCoherence, computeAdaptivePacer, evaluateMicroBreak };

/**
 * Local-only in-memory session store.
 * Zero cloud upload; zero disk persistence unless the user explicitly exports JSON.
 */
export class SessionStore {
    constructor(maxSamples = 360) {
        this.maxSamples = maxSamples;
        this.startedAt = null;
        this.samples = [];
        this.validationEvents = [];
        this.accumulatedSummary = null;
    }

    startSession(mode) {
        this.startedAt = new Date().toISOString();
        this.mode = mode;
    }

    recordSample(telemetry) {
        const enriched = {
            ...telemetry,
            recordedAt: telemetry.recordedAt || new Date().toISOString(),
        };
        const metrics = computeAutonomicCoherence(enriched);
        const pacer = computeAdaptivePacer({
            ...enriched,
            coherenceIndex: metrics.coherenceIndex,
        });
        const entry = {
            ...enriched,
            ...metrics,
            pacer,
        };
        this.samples.push(entry);
        if (this.samples.length > this.maxSamples) {
            this.samples.shift();
        }
        const elapsedMs = this.startedAt
            ? Math.max(0, Date.now() - Date.parse(this.startedAt))
            : 0;
        const microBreak = evaluateMicroBreak(this.samples, {
            sessionElapsedMs: elapsedMs,
        });
        return {
            ...entry,
            microBreak,
        };
    }

    recordValidation(event) {
        this.validationEvents.push({
            ...event,
            recordedAt: new Date().toISOString(),
        });
        if (this.validationEvents.length > 100) {
            this.validationEvents.shift();
        }
    }

    setAccumulatedSummary(summary) {
        this.accumulatedSummary = summary;
    }

    exportSummary() {
        const pulses = this.samples.map((s) => s.pulseBpm).filter(Number.isFinite);
        const breaths = this.samples.map((s) => s.breathingRateBpm).filter(Number.isFinite);
        const rmssds = this.samples.map((s) => s.rmssdMs).filter(Number.isFinite);
        const coherences = this.samples.map((s) => s.coherenceIndex).filter(Number.isFinite);
        const fatigues = this.samples.map((s) => s.fatigueIndex).filter(Number.isFinite);

        const avg = (arr) =>
            arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null;

        return {
            exportedAt: new Date().toISOString(),
            disclaimer:
                'Non-medical wellness & accessibility summary generated locally. Not intended for clinical diagnosis.',
            startedAt: this.startedAt,
            mode: this.mode || 'idle',
            sampleCount: this.samples.length,
            averages: {
                pulseBpm: avg(pulses),
                breathingRateBpm: avg(breaths),
                rmssdMs: avg(rmssds),
                coherenceIndex: avg(coherences),
                fatigueIndex: avg(fatigues),
            },
            accumulatedSummary: this.accumulatedSummary,
            samples: this.samples,
        };
    }

    purge() {
        this.samples.length = 0;
        this.validationEvents.length = 0;
        this.accumulatedSummary = null;
        this.startedAt = null;
        this.mode = null;
        return { purgedAt: new Date().toISOString(), sampleCount: 0 };
    }
}
