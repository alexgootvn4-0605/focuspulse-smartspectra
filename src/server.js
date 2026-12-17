import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    SmartSpectraSessionManager,
    PixelFormat,
} from './sdk-bridge.js';
import { SessionStore } from './vitals-analytics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DOCS_DIR = path.resolve(__dirname, '../docs');

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
};

function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
    });
    res.end(body);
}

async function readJsonBody(req, maxBytes = 8 * 1024 * 1024) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
        total += chunk.length;
        if (total > maxBytes) {
            const err = new Error('Request payload exceeds limit.');
            err.statusCode = 413;
            throw err;
        }
        chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) return {};
    try {
        return JSON.parse(raw);
    } catch {
        const err = new Error('Invalid JSON request body.');
        err.statusCode = 400;
        throw err;
    }
}

export function createFocusPulseServer(options = {}) {
    const docsDir = options.docsDir || DEFAULT_DOCS_DIR;
    const sessionManager = options.sessionManager || new SmartSpectraSessionManager(options.sdkOptions);
    const store = options.store || new SessionStore();
    const sseClients = new Set();

    function broadcast(event, data) {
        const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const client of sseClients) {
            if (!client.writableEnded) {
                client.write(payload);
            }
        }
    }

    sessionManager.on('status', (status) => broadcast('status', status));
    sessionManager.on('validation', (validation) => {
        store.recordValidation(validation);
        broadcast('validation', validation);
    });
    sessionManager.on('telemetry', (telemetry) => {
        const enriched = store.recordSample(telemetry);
        broadcast('telemetry', enriched);
    });
    sessionManager.on('accumulated', (summary) => {
        store.setAccumulatedSummary(summary);
        broadcast('accumulated', summary);
    });
    sessionManager.on('error', (error) => broadcast('error', error));

    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
        const pathname = url.pathname;

        try {
            if (req.method === 'GET' && (pathname === '/api/health' || pathname === '/api/status')) {
                return sendJson(res, 200, {
                    ok: true,
                    serverMode: 'local_node_backend',
                    diagnostics: sessionManager.getDiagnostics(),
                    sampleCount: store.samples.length,
                    startedAt: store.startedAt,
                });
            }

            if (req.method === 'GET' && pathname === '/api/events') {
                res.writeHead(200, {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache',
                    Connection: 'keep-alive',
                });
                res.write(`event: connected\ndata: ${JSON.stringify(sessionManager.getDiagnostics())}\n\n`);
                sseClients.add(res);
                req.on('close', () => sseClients.delete(res));
                return;
            }

            if (req.method === 'POST' && pathname === '/api/consent') {
                const body = await readJsonBody(req);
                if (typeof body.granted !== 'boolean') {
                    return sendJson(res, 400, { ok: false, error: 'granted (boolean) is required.' });
                }
                if (!body.granted && sessionManager.sdk) {
                    await sessionManager.stop();
                }
                const diagnostics = sessionManager.setConsent(body.granted, {
                    enableSdkTelemetry: body.enableSdkTelemetry,
                });
                broadcast('status', { consentGranted: diagnostics.consentGranted, diagnostics });
                return sendJson(res, 200, { ok: true, diagnostics });
            }

            if (req.method === 'POST' && pathname === '/api/session/start') {
                const body = await readJsonBody(req);
                const inputMode = body.inputMode === 'custom' ? 'custom' : 'camera';
                const diagnostics = await sessionManager.start({
                    inputMode,
                    cameraId: body.cameraId || null,
                    width: body.width || 1280,
                    height: body.height || 720,
                    fps: body.fps || 30,
                });
                store.startSession(`live_sdk_${inputMode}`);
                broadcast('status', { started: true, diagnostics });
                return sendJson(res, 200, { ok: true, diagnostics });
            }

            if (req.method === 'POST' && pathname === '/api/session/stop') {
                const diagnostics = await sessionManager.stop();
                broadcast('status', { stopped: true, diagnostics });
                return sendJson(res, 200, { ok: true, diagnostics });
            }

            if (req.method === 'POST' && pathname === '/api/frames') {
                const body = await readJsonBody(req);
                const pixelFormat =
                    typeof body.pixelFormat === 'number'
                        ? body.pixelFormat
                        : PixelFormat[body.pixelFormat] ?? PixelFormat.kRGBA;
                const buffer = typeof body.dataBase64 === 'string'
                    ? Buffer.from(body.dataBase64, 'base64')
                    : null;
                const accepted = sessionManager.pushFrame({
                    buffer,
                    width: body.width,
                    height: body.height,
                    stride: body.stride,
                    pixelFormat,
                    timestampUs: body.timestampUs,
                });
                return sendJson(res, 200, { ok: true, accepted });
            }

            if (req.method === 'POST' && pathname === '/api/purge') {
                const body = await readJsonBody(req);
                if (body.stopSession !== false && sessionManager.sdk) {
                    await sessionManager.stop();
                }
                const purgeResult = store.purge();
                broadcast('purged', purgeResult);
                return sendJson(res, 200, {
                    ok: true,
                    ...purgeResult,
                    diagnostics: sessionManager.getDiagnostics(),
                });
            }

            if (req.method === 'GET' && pathname === '/api/session/export') {
                const summary = store.exportSummary();
                res.writeHead(200, {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Content-Disposition': 'attachment; filename="focuspulse-session.json"',
                    'Cache-Control': 'no-store',
                });
                res.end(JSON.stringify(summary, null, 2));
                return;
            }

            // Static file serving from docs/
            if (req.method === 'GET') {
                const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
                const resolved = path.resolve(docsDir, rel);
                if (!resolved.startsWith(docsDir + path.sep) && resolved !== docsDir) {
                    return sendJson(res, 403, { ok: false, error: 'Forbidden' });
                }
                try {
                    const data = await fs.readFile(resolved);
                    const ext = path.extname(resolved).toLowerCase();
                    res.writeHead(200, {
                        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
                        'Cache-Control': 'no-store',
                    });
                    res.end(data);
                    return;
                } catch {
                    return sendJson(res, 404, { ok: false, error: 'Not found' });
                }
            }

            return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        } catch (err) {
            const statusCode = err?.statusCode || 500;
            return sendJson(res, statusCode, {
                ok: false,
                code: err?.code || 'INTERNAL_ERROR',
                error: err?.message || 'Unexpected server error',
            });
        }
    });

    async function close() {
        for (const client of sseClients) {
            client.end();
        }
        sseClients.clear();
        await sessionManager.stop().catch(() => {});
        await new Promise((resolve) => server.close(resolve));
    }

    return { server, sessionManager, store, close };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const port = Number(process.env.PORT || 3456);
    const host = process.env.HOST || '127.0.0.1';
    const app = createFocusPulseServer();
    app.server.listen(port, host, () => {
        const diag = app.sessionManager.getDiagnostics();
        console.log(`FocusPulse listening on http://${host}:${port}`);
        console.log(
            `SmartSpectra Node SDK v${diag.sdkVersion} (${diag.platformArch}) | ` +
            `Cameras: ${diag.cameras.length} | API Key Configured: ${diag.apiKeyConfigured}`,
        );
        if (!diag.apiKeyConfigured) {
            console.log(`Diagnostics: ${diag.missingApiKeyGuidance}`);
        }
    });

    const shutdown = async () => {
        await app.close();
        process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}
