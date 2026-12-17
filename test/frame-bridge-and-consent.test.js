import test from 'node:test';
import assert from 'node:assert/strict';
import { PixelFormat } from '@smartspectra/node-sdk';
import { Metrics } from '@smartspectra/node-sdk/messages';
import {
    SmartSpectraSessionManager,
    validateCustomFrame,
} from '../src/sdk-bridge.js';
import { createFocusPulseServer } from '../src/server.js';

function createMockSdkFactory(sentFramesLog) {
    return () => {
        const listeners = new Map();
        let mode = null;
        return {
            processingStatus: 1,
            on(evt, cb) {
                listeners.set(evt, cb);
                return this;
            },
            useCamera() {
                mode = 'camera';
                return this;
            },
            useCustomInput() {
                mode = 'custom';
                return this;
            },
            start() {
                this.processingStatus = 3;
                listeners.get('processingStatus')?.(3);
            },
            sendFrame(buf, w, h, stride, fmt, tsUs) {
                if (mode !== 'custom') throw new Error('Not in custom mode');
                sentFramesLog.push({ byteLength: buf.byteLength, w, h, stride, fmt, tsUs });
                const payload = Metrics.encode(Metrics.create({
                    cardio: {
                        pulseRate: [{ value: 69, confidence: 86, stable: true }],
                        hrv: [{ rmssd: 44, baevsky: 98, confidence: 82, stable: true }],
                    },
                    breathing: {
                        rate: [{ value: 10.5, confidence: 84, stable: true }],
                    },
                })).finish();
                listeners.get('metrics')?.(Buffer.from(payload), tsUs);
                return true;
            },
            async stopAsync() {
                this.processingStatus = 1;
            },
            async destroy() {
                this.processingStatus = 0;
            },
        };
    };
}

test('validateCustomFrame enforces buffer, stride, pixelFormat, and strictly monotonic timestamps', () => {
    const validBuf = Buffer.alloc(320 * 240 * 4);
    assert.equal(
        validateCustomFrame({
            buffer: validBuf,
            width: 320,
            height: 240,
            stride: 320 * 4,
            pixelFormat: PixelFormat.kRGBA,
            timestampUs: 1000,
        }).valid,
        true,
    );

    const badStride = validateCustomFrame({
        buffer: validBuf,
        width: 320,
        height: 240,
        stride: 100,
        pixelFormat: PixelFormat.kRGBA,
        timestampUs: 1000,
    });
    assert.equal(badStride.valid, false);
    assert.equal(badStride.code, 'INVALID_STRIDE');

    const nonMono = validateCustomFrame(
        {
            buffer: validBuf,
            width: 320,
            height: 240,
            stride: 320 * 4,
            pixelFormat: PixelFormat.kRGBA,
            timestampUs: 1000,
        },
        1000,
    );
    assert.equal(nonMono.valid, false);
    assert.equal(nonMono.code, 'NON_MONOTONIC_TIMESTAMP');
});

test('SessionManager enforces consent and missing SMARTSPECTRA_API_KEY diagnostics without faking telemetry', async () => {
    const sent = [];
    const manager = new SmartSpectraSessionManager({
        sdkFactory: createMockSdkFactory(sent),
        apiKeyProvider: () => '',
    });

    const diag = manager.getDiagnostics();
    assert.equal(diag.apiKeyConfigured, false);
    assert.equal(diag.mode, 'diagnostics_only');
    assert.ok(diag.missingApiKeyGuidance.includes('SMARTSPECTRA_API_KEY'));

    await assert.rejects(() => manager.start({ inputMode: 'camera' }), { code: 'CONSENT_REQUIRED' });

    manager.setConsent(true, { enableSdkTelemetry: false });
    await assert.rejects(() => manager.start({ inputMode: 'camera' }), { code: 'API_KEY_MISSING' });
});

test('HTTP server enforces consent, accepts custom frames, exports summary, and purges session', async () => {
    const sent = [];
    const app = createFocusPulseServer({
        sdkOptions: {
            sdkFactory: createMockSdkFactory(sent),
            apiKeyProvider: () => 'test-key-present',
        },
    });

    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const { port } = app.server.address();
    const base = `http://127.0.0.1:${port}`;

    try {
        const statusBefore = await fetch(`${base}/api/status`).then((r) => r.json());
        assert.equal(statusBefore.ok, true);
        assert.equal(statusBefore.diagnostics.consentGranted, false);

        const blockedStart = await fetch(`${base}/api/session/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ inputMode: 'custom' }),
        });
        assert.equal(blockedStart.status, 403);

        const consentRes = await fetch(`${base}/api/consent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ granted: true, enableSdkTelemetry: false }),
        }).then((r) => r.json());
        assert.equal(consentRes.diagnostics.consentGranted, true);

        const startRes = await fetch(`${base}/api/session/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ inputMode: 'custom' }),
        });
        assert.equal(startRes.status, 200);

        const frameData = Buffer.alloc(64 * 48 * 4).toString('base64');
        const frameRes = await fetch(`${base}/api/frames`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                width: 64,
                height: 48,
                stride: 64 * 4,
                pixelFormat: 'kRGBA',
                timestampUs: 50000,
                dataBase64: frameData,
            }),
        }).then((r) => r.json());
        assert.equal(frameRes.accepted, true);
        assert.equal(sent.length, 1);

        const exported = await fetch(`${base}/api/session/export`).then((r) => r.json());
        assert.equal(exported.sampleCount, 1);
        assert.equal(exported.averages.pulseBpm, 69);

        const purged = await fetch(`${base}/api/purge`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ stopSession: true }),
        }).then((r) => r.json());
        assert.equal(purged.sampleCount, 0);

        const exportedAfter = await fetch(`${base}/api/session/export`).then((r) => r.json());
        assert.equal(exportedAfter.sampleCount, 0);
    } finally {
        await app.close();
    }
});
