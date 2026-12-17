/**
 * Pure deterministic physiological analytics for FocusPulse.
 * Shared across Node backend and browser UI (zero Node-only imports).
 *
 * Non-medical wellness heuristic: estimates autonomic coherence and developer
 * cognitive strain / fatigue from pulse rate, breathing rate, and HRV signals.
 */

export function clamp(value, min, max) {
    if (!Number.isFinite(value)) return min;
    return Math.min(max, Math.max(min, value));
}

function round1(value) {
    return Math.round(value * 10) / 10;
}

/**
 * Computes autonomic coherence (0-100, higher = calmer/coherent) and
 * developer fatigue/strain index (0-100, higher = greater strain).
 *
 * @param {object} sample
 * @param {number|null} [sample.pulseBpm]
 * @param {number|null} [sample.breathingRateBpm]
 * @param {number|null} [sample.rmssdMs]
 * @param {number|null} [sample.sdnnMs]
 * @param {number|null} [sample.baevskyStress]
 * @param {number|null} [sample.pulseConfidence]
 * @param {number|null} [sample.breathingConfidence]
 * @param {number|null} [sample.hrvConfidence]
 */
export function computeAutonomicCoherence(sample = {}) {
    const pulse = Number.isFinite(sample.pulseBpm) ? sample.pulseBpm : null;
    const breath = Number.isFinite(sample.breathingRateBpm) ? sample.breathingRateBpm : null;
    const rmssd = Number.isFinite(sample.rmssdMs) ? sample.rmssdMs : null;
    const sdnn = Number.isFinite(sample.sdnnMs) ? sample.sdnnMs : null;
    const baevsky = Number.isFinite(sample.baevskyStress) ? sample.baevskyStress : null;

    const components = [];

    // Breathing resonance near 5.5 - 12 breaths/min raises coherence; tachypnea (>18) raises strain.
    if (breath !== null) {
        const resonanceScore = clamp(100 - Math.abs(breath - 7.5) * 6.5, 10, 100);
        components.push({ weight: 0.3, score: resonanceScore });
    }

    // RMSSD higher parasympathetic tone -> higher coherence (typical seated range 18-75 ms).
    if (rmssd !== null) {
        const rmssdScore = clamp(((rmssd - 12) / 58) * 100, 5, 100);
        components.push({ weight: 0.35, score: rmssdScore });
    } else if (sdnn !== null) {
        const sdnnScore = clamp(((sdnn - 18) / 70) * 100, 5, 100);
        components.push({ weight: 0.3, score: sdnnScore });
    }

    // Baevsky Stress Index (typical relaxed 50-150, strained > 200).
    if (baevsky !== null) {
        const baevskyScore = clamp(100 - ((baevsky - 60) / 260) * 100, 5, 100);
        components.push({ weight: 0.2, score: baevskyScore });
    }

    // Resting-desk pulse score (optimal focus ~58-78 bpm; elevated >92 bpm adds strain).
    if (pulse !== null) {
        const pulsePenalty = pulse > 78 ? (pulse - 78) * 2.2 : Math.max(0, (54 - pulse) * 1.5);
        const pulseScore = clamp(95 - pulsePenalty, 10, 100);
        components.push({ weight: 0.15, score: pulseScore });
    }

    if (components.length === 0) {
        return {
            coherenceIndex: null,
            fatigueIndex: null,
            band: 'waiting',
            signalCoverage: 0,
        };
    }

    const totalWeight = components.reduce((acc, c) => acc + c.weight, 0);
    const coherence = round1(
        components.reduce((acc, c) => acc + c.score * (c.weight / totalWeight), 0),
    );
    const fatigue = round1(clamp(100 - coherence, 0, 100));

    let band = 'balanced';
    if (coherence >= 72) band = 'coherent';
    else if (coherence < 45) band = 'strained';

    const confidences = [
        sample.pulseConfidence,
        sample.breathingConfidence,
        sample.hrvConfidence,
    ].filter((c) => Number.isFinite(c));
    const avgConfidence = confidences.length
        ? round1(confidences.reduce((a, b) => a + b, 0) / confidences.length)
        : null;

    return {
        coherenceIndex: coherence,
        fatigueIndex: fatigue,
        band,
        signalCoverage: round1((components.length / 4) * 100),
        avgConfidence,
    };
}

/**
 * Computes an adaptive guided-breathing cadence based on live breathing rate
 * and HRV stress/strain thresholds.
 *
 * @param {object} sample
 */
export function computeAdaptivePacer(sample = {}) {
    const breath = Number.isFinite(sample.breathingRateBpm) ? sample.breathingRateBpm : 14;
    const rmssd = Number.isFinite(sample.rmssdMs) ? sample.rmssdMs : null;
    const baevsky = Number.isFinite(sample.baevskyStress) ? sample.baevskyStress : null;
    const coherence = Number.isFinite(sample.coherenceIndex)
        ? sample.coherenceIndex
        : computeAutonomicCoherence(sample).coherenceIndex;

    const hrvStressed = (rmssd !== null && rmssd < 26) || (baevsky !== null && baevsky >= 175);
    const elevatedBreathing = breath >= 16.5;

    if (hrvStressed || elevatedBreathing || (coherence !== null && coherence < 45)) {
        // Gentle step-down: never drop straight from 20 br/min to 5 br/min (causes air hunger).
        const stepTargetBpm = clamp(Math.min(breath - 2.5, 9.5), 6.5, 11.5);
        const cycleSec = round1(60 / stepTargetBpm);
        const inhaleSec = round1(clamp(cycleSec * 0.36, 3.2, 4.5));
        const holdSec = 0.5;
        const exhaleSec = round1(clamp(cycleSec - inhaleSec - holdSec, 4.5, 7.5));
        const pauseSec = 0.5;
        const actualCycle = inhaleSec + holdSec + exhaleSec + pauseSec;

        return {
            mode: 'downregulate',
            label: 'Extended Exhale Down-Regulation',
            inhaleSec,
            holdSec,
            exhaleSec,
            pauseSec,
            targetBreathsPerMin: round1(60 / actualCycle),
            rationale: hrvStressed
                ? 'HRV strain threshold crossed — lengthening exhale to engage vagal recovery.'
                : 'Elevated breathing rate detected — stepping cadence down gradually without air hunger.',
        };
    }

    if (coherence !== null && coherence >= 72 && breath <= 12) {
        return {
            mode: 'resonance',
            label: 'Coherent Resonance (6 br/min)',
            inhaleSec: 4.5,
            holdSec: 0.5,
            exhaleSec: 5.0,
            pauseSec: 0.0,
            targetBreathsPerMin: 6.0,
            rationale: 'Autonomic coherence is strong — holding 0.1 Hz respiratory sinus arrhythmia cadence.',
        };
    }

    // Default steady pacing that gently anchors toward ~7.5 br/min.
    return {
        mode: 'steady',
        label: 'Balanced Focus Pacing',
        inhaleSec: 4.0,
        holdSec: 0.5,
        exhaleSec: 4.5,
        pauseSec: 0.5,
        targetBreathsPerMin: round1(60 / 9.5),
        rationale: 'Steady seated pacing to stabilize respiratory rhythm during deep work.',
    };
}

/**
 * Evaluates whether an ergonomic micro-break prompt should fire based on
 * sustained strain or continuous session duration.
 *
 * @param {Array<object>} history
 * @param {object} [options]
 */
export function evaluateMicroBreak(history = [], options = {}) {
    const fatigueThreshold = options.fatigueThreshold ?? 65;
    const minStrainedSamples = options.minStrainedSamples ?? 3;
    const maxContinuousFocusMs = options.maxContinuousFocusMs ?? 45 * 60 * 1000;
    const sessionElapsedMs = options.sessionElapsedMs ?? 0;

    const recent = history.slice(-Math.max(minStrainedSamples, 5));
    const strainedCount = recent.filter(
        (item) => Number.isFinite(item.fatigueIndex) && item.fatigueIndex >= fatigueThreshold,
    ).length;

    if (strainedCount >= minStrainedSamples) {
        return {
            shouldTrigger: true,
            reason: 'sustained_strain',
            suggestedBreakSec: 90,
            title: '90-Second Autonomic & Eye Reset',
            stretchPrompt:
                'Look 20 ft away for 20 seconds, drop your shoulders, and follow 6 extended-exhale cycles.',
        };
    }

    if (sessionElapsedMs >= maxContinuousFocusMs) {
        return {
            shouldTrigger: true,
            reason: 'continuous_desk_interval',
            suggestedBreakSec: 120,
            title: 'Ergonomic Posture & Vision Break',
            stretchPrompt:
                '45+ minutes of continuous focus — stand up, unclench jaw, roll neck gently, and hydrate.',
        };
    }

    return {
        shouldTrigger: false,
        reason: null,
        suggestedBreakSec: 0,
        title: null,
        stretchPrompt: null,
    };
}
