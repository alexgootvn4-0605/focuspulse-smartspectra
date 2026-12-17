import test from 'node:test';
import assert from 'node:assert/strict';
import {
    computeAutonomicCoherence,
    computeAdaptivePacer,
    evaluateMicroBreak,
    SessionStore,
} from '../src/vitals-analytics.js';

test('computeAutonomicCoherence scores relaxed vs strained physiology accurately', () => {
    const relaxed = computeAutonomicCoherence({
        pulseBpm: 66,
        breathingRateBpm: 8.5,
        rmssdMs: 52,
        baevskyStress: 85,
        pulseConfidence: 90,
        breathingConfidence: 85,
        hrvConfidence: 80,
    });
    assert.ok(relaxed.coherenceIndex >= 72);
    assert.ok(relaxed.fatigueIndex <= 28);
    assert.equal(relaxed.band, 'coherent');

    const strained = computeAutonomicCoherence({
        pulseBpm: 96,
        breathingRateBpm: 20.5,
        rmssdMs: 16,
        baevskyStress: 270,
    });
    assert.ok(strained.coherenceIndex < 45);
    assert.ok(strained.fatigueIndex > 55);
    assert.equal(strained.band, 'strained');
});

test('computeAdaptivePacer switches dynamically to downregulate on HRV stress or elevated breathing', () => {
    const stressedPacer = computeAdaptivePacer({
        breathingRateBpm: 18.5,
        rmssdMs: 19,
        baevskyStress: 215,
    });
    assert.equal(stressedPacer.mode, 'downregulate');
    assert.ok(stressedPacer.exhaleSec > stressedPacer.inhaleSec);

    const coherentPacer = computeAdaptivePacer({
        breathingRateBpm: 8.0,
        rmssdMs: 55,
        baevskyStress: 80,
        coherenceIndex: 82,
    });
    assert.equal(coherentPacer.mode, 'resonance');
    assert.equal(coherentPacer.targetBreathsPerMin, 6.0);
});

test('evaluateMicroBreak triggers on sustained strain and SessionStore purges cleanly', () => {
    const store = new SessionStore();
    store.startSession('live_sdk_camera');

    for (let i = 0; i < 3; i++) {
        store.recordSample({
            pulseBpm: 95,
            breathingRateBpm: 20,
            rmssdMs: 15,
            baevskyStress: 280,
        });
    }
    const last = store.recordSample({
        pulseBpm: 96,
        breathingRateBpm: 21,
        rmssdMs: 14,
        baevskyStress: 290,
    });

    assert.equal(last.microBreak.shouldTrigger, true);
    assert.equal(last.microBreak.reason, 'sustained_strain');

    const exported = store.exportSummary();
    assert.equal(exported.sampleCount, 4);
    assert.ok(exported.averages.pulseBpm > 90);

    const purged = store.purge();
    assert.equal(purged.sampleCount, 0);
    assert.equal(store.exportSummary().sampleCount, 0);
});
