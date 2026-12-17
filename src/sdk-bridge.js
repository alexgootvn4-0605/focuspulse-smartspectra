import { EventEmitter } from 'node:events';
import {
    SmartSpectraSDK,
    CameraSelection,
    FrameTransform,
    PixelFormat,
    ProcessingStatus,
    ValidationCode,
    SmartSpectraErrorCode,
    SmartSpectraLogLevel,
    breathingMetrics,
    cardioMetrics,
    decodeMetrics,
} from '@smartspectra/node-sdk';

const VALID_PIXEL_FORMATS = new Set(Object.values(PixelFormat));
const STATUS_LABELS = Object.fromEntries(
    Object.entries(ProcessingStatus).map(([k, v]) => [v, k]),
);
const VALIDATION_LABELS = Object.fromEntries(
    Object.entries(ValidationCode).map(([k, v]) => [v, k]),
);
const ERROR_LABELS = Object.fromEntries(
    Object.entries(SmartSpectraErrorCode).map(([k, v]) => [v, k]),
);

function lastElement(arr) {
    return Array.isArray(arr) && arr.length > 0 ? arr[arr.length - 1] : null;
}

function finiteOrNull(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Extracts normalized pulse, breathing rate, and HRV telemetry from a decoded
 * `@smartspectra/node-sdk` protobuf Metrics object.
 *
 * @param {object} decoded
 * @param {number} [timestampUs]
 */
export function extractTelemetryFromMetrics(decoded, timestampUs = 0) {
    if (!decoded || typeof decoded !== 'object') {
        return null;
    }

    const pulseMeas =
        lastElement(decoded.cardio?.pulseRate) ??
        lastElement(decoded.pulse?.rate);
    const breathMeas = lastElement(decoded.breathing?.rate);
    const hrvMeas = lastElement(decoded.cardio?.hrv);
    const pressureMeas = lastElement(decoded.cardio?.arterialPressureTrace);
    const chestBreathMeas = lastElement(decoded.breathing?.upperTrace);

    return {
        source: 'presage_smartspectra_sdk',
        timestampUs: Number(timestampUs) || 0,
        pulseBpm: finiteOrNull(pulseMeas?.value),
        pulseConfidence: finiteOrNull(pulseMeas?.confidence),
        pulseStable: typeof pulseMeas?.stable === 'boolean' ? pulseMeas.stable : null,
        breathingRateBpm: finiteOrNull(breathMeas?.value),
        breathingConfidence: finiteOrNull(breathMeas?.confidence),
        breathingStable: typeof breathMeas?.stable === 'boolean' ? breathMeas.stable : null,
        rmssdMs: finiteOrNull(hrvMeas?.rmssd),
        sdnnMs: finiteOrNull(hrvMeas?.sdnn),
        meanNnMs: finiteOrNull(hrvMeas?.meanNn),
        baevskyStress: finiteOrNull(hrvMeas?.baevsky),
        hrvConfidence: finiteOrNull(hrvMeas?.confidence),
        hrvStable: typeof hrvMeas?.stable === 'boolean' ? hrvMeas.stable : null,
        arterialTraceValue: finiteOrNull(pressureMeas?.value),
        chestBreathingTraceValue: finiteOrNull(chestBreathMeas?.value),
    };
}

/**
 * Computes minimum expected byte length for a raw video frame matching
 * SmartSpectra C ABI layout rules.
 */
export function expectedFrameByteLength(width, height, stride, pixelFormat) {
    if (pixelFormat === PixelFormat.kNV12 || pixelFormat === PixelFormat.kNV21) {
        return stride * height + stride * Math.ceil(height / 2);
    }
    return stride * height;
}

export function minStrideForPixelFormat(width, pixelFormat) {
    switch (pixelFormat) {
        case PixelFormat.kRGB:
        case PixelFormat.kBGR:
            return width * 3;
        case PixelFormat.kRGBA:
        case PixelFormat.kBGRA:
            return width * 4;
        case PixelFormat.kYUYV:
            return width * 2;
        case PixelFormat.kNV12:
        case PixelFormat.kNV21:
            return width;
        default:
            return 0;
    }
}

/**
 * Validates custom-input frame parameters before passing buffers across FFI.
 */
export function validateCustomFrame(frame, lastTimestampUs = null) {
    if (!frame || typeof frame !== 'object') {
        return { valid: false, code: 'INVALID_FRAME', message: 'Frame payload must be an object.' };
    }

    const { buffer, width, height, stride, pixelFormat, timestampUs } = frame;
    if (!(buffer instanceof Uint8Array || Buffer.isBuffer(buffer)) || buffer.byteLength === 0) {
        return { valid: false, code: 'INVALID_BUFFER', message: 'Frame buffer must be a non-empty Buffer or Uint8Array.' };
    }
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
        return { valid: false, code: 'INVALID_DIMENSIONS', message: 'width and height must be positive integers.' };
    }
    if (!VALID_PIXEL_FORMATS.has(pixelFormat)) {
        return { valid: false, code: 'INVALID_PIXEL_FORMAT', message: `Unsupported pixelFormat: ${pixelFormat}` };
    }
    const minStride = minStrideForPixelFormat(width, pixelFormat);
    if (!Number.isInteger(stride) || stride < minStride) {
        return {
            valid: false,
            code: 'INVALID_STRIDE',
            message: `stride (${stride}) must be >= ${minStride} for width=${width} and pixelFormat=${pixelFormat}.`,
        };
    }
    const minBytes = expectedFrameByteLength(width, height, stride, pixelFormat);
    if (buffer.byteLength < minBytes) {
        return {
            valid: false,
            code: 'TRUNCATED_BUFFER',
            message: `Buffer byteLength (${buffer.byteLength}) is smaller than required ${minBytes} bytes.`,
        };
    }
    if (typeof timestampUs !== 'number' || !Number.isFinite(timestampUs) || timestampUs < 0) {
        return {
            valid: false,
            code: 'INVALID_TIMESTAMP',
            message: 'timestampUs must be a non-negative finite number in microseconds.',
        };
    }
    if (lastTimestampUs !== null && timestampUs <= lastTimestampUs) {
        return {
            valid: false,
            code: 'NON_MONOTONIC_TIMESTAMP',
            message: `timestampUs (${timestampUs}) must be strictly greater than previous (${lastTimestampUs}).`,
        };
    }
    return { valid: true };
}

/**
 * Verifies `@smartspectra/node-sdk` native library resolution and camera discovery.
 */
export function verifySdkLoad() {
    let cameras = [];
    let cameraDiscoveryError = null;
    try {
        cameras = SmartSpectraSDK.availableCameras();
    } catch (err) {
        cameraDiscoveryError = err?.message || String(err);
    }

    return {
        sdkLoaded: true,
        sdkVersion: SmartSpectraSDK.version,
        platformArch: `${process.platform}-${process.arch}`,
        cameras,
        cameraDiscoveryError,
    };
}

/**
 * Manages live Presage SmartSpectra SDK sessions (`useCamera()` and `useCustomInput()`).
 * Enforces explicit user consent and never fabricates SDK telemetry when API key is missing.
 */
export class SmartSpectraSessionManager extends EventEmitter {
    constructor(options = {}) {
        super();
        this.sdkFactory = options.sdkFactory || ((cfg) => new SmartSpectraSDK(cfg));
        this.apiKeyProvider = options.apiKeyProvider || (() => (process.env.SMARTSPECTRA_API_KEY || '').trim());
        this.consentGranted = false;
        this.consentMetadata = null;
        this.enableSdkTelemetry = options.enableSdkTelemetry ?? false;
        this.sdk = null;
        this.inputMode = null;
        this.processingStatus = ProcessingStatus.kUninitialized;
        this.lastTimestampUs = null;
        this.lastError = null;
        this.lastValidation = null;
    }

    setConsent(granted, metadata = {}) {
        this.consentGranted = Boolean(granted);
        if (this.consentGranted) {
            if (typeof metadata.enableSdkTelemetry === 'boolean') {
                this.enableSdkTelemetry = metadata.enableSdkTelemetry;
            }
            this.consentMetadata = {
                grantedAt: new Date().toISOString(),
                localProcessingOnly: true,
                enableSdkTelemetry: this.enableSdkTelemetry,
            };
        } else {
            this.consentMetadata = null;
        }
        return this.getDiagnostics();
    }

    getDiagnostics() {
        const sdkInfo = verifySdkLoad();
        const apiKey = this.apiKeyProvider();
        const apiKeyConfigured = apiKey.length > 0;

        return {
            ...sdkInfo,
            apiKeyConfigured,
            consentGranted: this.consentGranted,
            consentMetadata: this.consentMetadata,
            enableSdkTelemetry: this.enableSdkTelemetry,
            sessionActive: Boolean(this.sdk),
            inputMode: this.inputMode,
            processingStatus: this.processingStatus,
            processingStatusLabel: STATUS_LABELS[this.processingStatus] || 'unknown',
            lastValidation: this.lastValidation,
            lastError: this.lastError,
            mode: apiKeyConfigured && this.sdk ? 'live_sdk' : 'diagnostics_only',
            missingApiKeyGuidance: apiKeyConfigured
                ? null
                : 'SMARTSPECTRA_API_KEY is not configured. Live Presage SmartSpectra SDK streaming requires a valid API key from https://physiology.presagetech.com/. No live SDK telemetry is fabricated when unconfigured.',
        };
    }

    async start({ inputMode = 'camera', cameraId = null, width = 1280, height = 720, fps = 30 } = {}) {
        if (!this.consentGranted) {
            const err = new Error('Explicit camera/biometric consent is required before starting SmartSpectra.');
            err.code = 'CONSENT_REQUIRED';
            err.statusCode = 403;
            throw err;
        }

        const apiKey = this.apiKeyProvider();
        if (!apiKey) {
            const err = new Error(
                'SMARTSPECTRA_API_KEY is not set. Configure SMARTSPECTRA_API_KEY to start a live Presage SmartSpectra session.',
            );
            err.code = 'API_KEY_MISSING';
            err.statusCode = 412;
            throw err;
        }

        if (this.sdk) {
            await this.stop();
        }

        this.lastError = null;
        this.lastTimestampUs = null;

        const sdk = this.sdkFactory({
            apiKey,
            requestedMetrics: [...breathingMetrics, ...cardioMetrics],
            enableAccumulatedOutput: true,
            logLevel: SmartSpectraLogLevel.kWarning,
            enableTelemetry: this.enableSdkTelemetry,
        });

        sdk.on('processingStatus', (status) => {
            this.processingStatus = status;
            this.emit('status', {
                status,
                label: STATUS_LABELS[status] || 'unknown',
            });
        });

        sdk.on('validationStatus', (code, tsUs, hint) => {
            this.lastValidation = {
                code,
                label: VALIDATION_LABELS[code] || 'unknown',
                timestampUs: Number(tsUs) || 0,
                hint: hint || '',
            };
            this.emit('validation', this.lastValidation);
        });

        sdk.on('metrics', (buf, tsUs) => {
            try {
                const decoded = decodeMetrics(buf);
                const telemetry = extractTelemetryFromMetrics(decoded, tsUs);
                if (telemetry) {
                    this.emit('telemetry', telemetry);
                }
            } catch (err) {
                this.emit('error', {
                    code: SmartSpectraErrorCode.kProcessingFailed,
                    label: 'METRICS_DECODE_FAILED',
                    message: err?.message || String(err),
                    retryable: true,
                });
            }
        });

        sdk.on('accumulatedMetrics', (buf, tsUs) => {
            try {
                const decoded = decodeMetrics(buf);
                const summary = extractTelemetryFromMetrics(decoded, tsUs);
                if (summary) {
                    this.emit('accumulated', summary);
                }
            } catch {
                // Accumulated decode failures are non-fatal on teardown.
            }
        });

        sdk.on('error', (code, message, retryable) => {
            this.lastError = {
                code,
                label: ERROR_LABELS[code] || 'unknown',
                message,
                retryable: Boolean(retryable),
            };
            this.emit('error', this.lastError);
        });

        if (inputMode === 'custom') {
            sdk.useCustomInput(FrameTransform.kNone);
            this.inputMode = 'custom';
        } else {
            const selection = cameraId ? CameraSelection.byId(cameraId) : CameraSelection.default;
            sdk.useCamera(selection, { width, height, fps });
            this.inputMode = 'camera';
        }

        try {
            sdk.start();
            this.sdk = sdk;
            this.processingStatus = sdk.processingStatus;
        } catch (err) {
            await sdk.destroy().catch(() => {});
            this.sdk = null;
            this.inputMode = null;
            throw err;
        }

        return this.getDiagnostics();
    }

    pushFrame(frame) {
        if (!this.consentGranted) {
            const err = new Error('Explicit consent required before pushing frames.');
            err.code = 'CONSENT_REQUIRED';
            err.statusCode = 403;
            throw err;
        }
        if (!this.sdk || this.inputMode !== 'custom') {
            const err = new Error('No active custom-input SmartSpectra session. Start with inputMode="custom" first.');
            err.code = 'SESSION_NOT_CUSTOM';
            err.statusCode = 409;
            throw err;
        }
        const check = validateCustomFrame(frame, this.lastTimestampUs);
        if (!check.valid) {
            const err = new Error(check.message);
            err.code = check.code;
            err.statusCode = 400;
            throw err;
        }
        const accepted = this.sdk.sendFrame(
            frame.buffer,
            frame.width,
            frame.height,
            frame.stride,
            frame.pixelFormat,
            frame.timestampUs,
        );
        if (accepted) {
            this.lastTimestampUs = frame.timestampUs;
        }
        return accepted;
    }

    async stop() {
        const sdk = this.sdk;
        this.sdk = null;
        this.inputMode = null;
        this.lastTimestampUs = null;
        if (sdk) {
            await sdk.stopAsync().catch(() => {});
            await sdk.destroy().catch(() => {});
        }
        this.processingStatus = ProcessingStatus.kIdle;
        return this.getDiagnostics();
    }
}

export {
    PixelFormat,
    ProcessingStatus,
    ValidationCode,
    SmartSpectraErrorCode,
    FrameTransform,
};
