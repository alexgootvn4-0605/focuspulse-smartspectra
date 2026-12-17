import test from 'node:test';
import assert from 'node:assert/strict';
import {
    SmartSpectraSDK,
    PixelFormat,
    ValidationCode,
    ProcessingStatus,
    cardioMetrics,
    breathingMetrics,
    decodeMetrics,
} from '@smartspectra/node-sdk';
import { Metrics } from '@smartspectra/node-sdk/messages';
import { verifySdkLoad, extractTelemetryFromMetrics } from '../src/sdk-bridge.js';

test('SmartSpectra Node SDK loads native runtime cleanly on host platform', () => {
    const diag = verifySdkLoad();
    assert.equal(diag.sdkLoaded, true);
    assert.equal(typeof diag.sdkVersion, 'string');
    assert.ok(diag.sdkVersion.length > 0);
    assert.equal(diag.platformArch, `${process.platform}-${process.arch}`);
    assert.ok(Array.isArray(diag.cameras));
    assert.equal(SmartSpectraSDK.version, diag.sdkVersion);
    assert.deepEqual([...cardioMetrics], [15, 16, 17]);
    assert.deepEqual([...breathingMetrics], [0, 1, 2]);
    assert.equal(PixelFormat.kRGBA, 2);
    assert.equal(ValidationCode.kOk, 0);
    assert.equal(ProcessingStatus.kRunning, 3);
});

test('decodeMetrics + extractTelemetryFromMetrics decodes real SmartSpectra protobuf payload', () => {
    const payload = Metrics.create({
        cardio: {
            pulseRate: [{ value: 71.5, confidence: 88.2, stable: true, timestamp: 1000000 }],
            hrv: [{ rmssd: 42.3, sdnn: 51.4, meanNn: 840, baevsky: 95, confidence: 81, stable: true }],
            arterialPressureTrace: [{ value: 0.42, confidence: 80, stable: true }],
        },
        breathing: {
            rate: [{ value: 11.2, confidence: 79.5, stable: true, timestamp: 1000000 }],
            upperTrace: [{ value: 0.15, stable: true }],
        },
    });

    const bytes = Metrics.encode(payload).finish();
    const decoded = decodeMetrics(Buffer.from(bytes));
    const telemetry = extractTelemetryFromMetrics(decoded, 1234567);

    assert.equal(telemetry.source, 'presage_smartspectra_sdk');
    assert.equal(telemetry.timestampUs, 1234567);
    assert.ok(Math.abs(telemetry.pulseBpm - 71.5) < 0.01);
    assert.ok(Math.abs(telemetry.pulseConfidence - 88.2) < 0.01);
    assert.equal(telemetry.pulseStable, true);
    assert.ok(Math.abs(telemetry.breathingRateBpm - 11.2) < 0.01);
    assert.ok(Math.abs(telemetry.rmssdMs - 42.3) < 0.01);
    assert.ok(Math.abs(telemetry.baevskyStress - 95) < 0.01);
});
