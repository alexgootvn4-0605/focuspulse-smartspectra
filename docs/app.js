import {
    computeAutonomicCoherence,
    computeAdaptivePacer,
    evaluateMicroBreak,
} from './analytics.js';

const MAX_HISTORY = 90;

const state = {
    backendAvailable: false,
    diagnostics: null,
    consentGranted: false,
    liveActive: false,
    simulationActive: false,
    pacerActive: false,
    samples: [],
    startedAtMs: null,
    simTimer: null,
    simStep: 0,
    frameLoopId: null,
    lastFrameTsUs: 0,
    mediaStream: null,
    eventSource: null,
    currentPacer: computeAdaptivePacer({}),
    pacerPhaseIdx: 0,
    pacerPhaseElapsed: 0,
    pacerLastTick: null,
    breakCountdownTimer: null,
    breakRemainingSec: 0,
};

const el = {
    modeBadge: document.getElementById('mode-badge'),
    diagTitle: document.getElementById('diag-title'),
    diagDetail: document.getElementById('diag-detail'),
    diagSdkVersion: document.getElementById('diag-sdk-version'),
    diagPlatform: document.getElementById('diag-platform'),
    diagApiKey: document.getElementById('diag-apikey'),
    diagConsent: document.getElementById('diag-consent'),
    inputModeSelect: document.getElementById('input-mode-select'),
    btnStartLive: document.getElementById('btn-start-live'),
    btnStopLive: document.getElementById('btn-stop-live'),
    btnToggleSim: document.getElementById('btn-toggle-sim'),
    btnOpenConsent: document.getElementById('btn-open-consent'),
    btnExport: document.getElementById('btn-export-session'),
    btnPurge: document.getElementById('btn-purge-session'),
    btnTestBreak: document.getElementById('btn-test-break'),
    btnDismissBreak: document.getElementById('btn-dismiss-break'),
    microbreakAlert: document.getElementById('microbreak-alert'),
    microbreakTitle: document.getElementById('microbreak-title'),
    microbreakPrompt: document.getElementById('microbreak-prompt'),
    microbreakTimer: document.getElementById('microbreak-timer'),
    validationChip: document.getElementById('validation-chip'),
    valPulse: document.getElementById('val-pulse'),
    valBreath: document.getElementById('val-breath'),
    valHrv: document.getElementById('val-hrv'),
    valCoherence: document.getElementById('val-coherence'),
    valFatigue: document.getElementById('val-fatigue'),
    confPulse: document.getElementById('conf-pulse'),
    confBreath: document.getElementById('conf-breath'),
    confHrv: document.getElementById('conf-hrv'),
    storageSummary: document.getElementById('storage-summary'),
    timelineChart: document.getElementById('timeline-chart'),
    bridgeVideo: document.getElementById('bridge-video'),
    pacerOrb: document.getElementById('pacer-orb'),
    pacerPhaseLabel: document.getElementById('pacer-phase-label'),
    pacerPhaseSec: document.getElementById('pacer-phase-sec'),
    pacerModeBadge: document.getElementById('pacer-mode-badge'),
    pacerRationale: document.getElementById('pacer-rationale'),
    pacerSrCue: document.getElementById('pacer-sr-cue'),
    cadenceInhale: document.getElementById('cadence-inhale'),
    cadenceHold: document.getElementById('cadence-hold'),
    cadenceExhale: document.getElementById('cadence-exhale'),
    cadenceBpm: document.getElementById('cadence-bpm'),
    btnPacerToggle: document.getElementById('btn-pacer-toggle'),
    chkAudioCue: document.getElementById('chk-audio-cue'),
    consentModal: document.getElementById('consent-modal'),
    chkConsentLocal: document.getElementById('chk-consent-local'),
    chkConsentNonMedical: document.getElementById('chk-consent-nonmedical'),
    chkSdkTelemetry: document.getElementById('chk-sdk-telemetry'),
    btnConsentCancel: document.getElementById('btn-consent-cancel'),
    btnConsentGrant: document.getElementById('btn-consent-grant'),
};

function fmt(v, digits = 1) {
    return Number.isFinite(v) ? v.toFixed(digits) : '--';
}

function updateModeUI() {
    const diag = state.diagnostics;

    if (state.liveActive) {
        el.modeBadge.textContent = 'LIVE PRESAGE SMARTSPECTRA SDK';
        el.modeBadge.className = 'mode-badge mode-live';
    } else if (state.simulationActive) {
        el.modeBadge.textContent = 'DEMO PREVIEW SIMULATION (NON-SDK)';
        el.modeBadge.className = 'mode-badge mode-sim';
    } else if (state.backendAvailable) {
        el.modeBadge.textContent = diag?.apiKeyConfigured
            ? 'PRESAGE SDK READY (LOCAL)'
            : 'NODE SDK READY — API KEY REQUIRED';
        el.modeBadge.className = diag?.apiKeyConfigured
            ? 'mode-badge mode-live'
            : 'mode-badge mode-diag';
    } else {
        el.modeBadge.textContent = 'STATIC PREVIEW (GITHUB PAGES)';
        el.modeBadge.className = 'mode-badge mode-sim';
    }

    if (state.backendAvailable && diag) {
        el.diagSdkVersion.textContent = `@smartspectra/node-sdk v${diag.sdkVersion}`;
        el.diagPlatform.textContent = `${diag.platformArch} (${diag.cameras?.length || 0} cam)`;
        el.diagApiKey.textContent = diag.apiKeyConfigured ? 'Configured' : 'Not set';
        el.diagConsent.textContent = state.consentGranted ? 'Granted (Local)' : 'Pending Opt-In';

        if (diag.apiKeyConfigured) {
            el.diagTitle.textContent = `Presage SmartSpectra Node SDK v${diag.sdkVersion} ready on ${diag.platformArch}`;
            el.diagDetail.textContent = state.consentGranted
                ? 'Explicit local consent active. Click Start Live SDK to stream real pulse, breathing rate, and HRV.'
                : 'Explicit opt-in camera consent required before activating SmartSpectra SDK.';
        } else {
            el.diagTitle.textContent = `Node SDK v${diag.sdkVersion} verified (${diag.platformArch}) — SMARTSPECTRA_API_KEY not configured`;
            el.diagDetail.textContent =
                'Live SDK telemetry is disabled until SMARTSPECTRA_API_KEY is set. FocusPulse never fakes live SDK data; use Preview Simulation to test the UI & pacer.';
        }

        el.btnStartLive.disabled = !diag.apiKeyConfigured || state.liveActive;
        el.btnStopLive.disabled = !state.liveActive;
    } else {
        el.diagSdkVersion.textContent = 'Static Web UI (No local Node server)';
        el.diagPlatform.textContent = 'Browser Preview';
        el.diagApiKey.textContent = 'Requires local Node server';
        el.diagConsent.textContent = state.consentGranted ? 'Preview Consent Granted' : 'Pending Opt-In';
        el.diagTitle.textContent = 'GitHub Pages Static Preview Mode (Non-SDK)';
        el.diagDetail.textContent =
            'Run locally with SMARTSPECTRA_API_KEY=... npm start for live Presage SmartSpectra SDK capture, or start Preview Simulation below.';
        el.btnStartLive.disabled = true;
        el.btnStopLive.disabled = true;
    }

    el.btnToggleSim.textContent = state.simulationActive
        ? 'Stop Preview Simulation'
        : 'Start Preview Simulation (Non-SDK)';
    el.storageSummary.textContent = `${state.samples.length} samples in volatile RAM · 0 bytes uploaded`;
}

function renderSample(sample) {
    el.valPulse.textContent = fmt(sample.pulseBpm, 1);
    el.confPulse.textContent = Number.isFinite(sample.pulseConfidence)
        ? `Confidence: ${fmt(sample.pulseConfidence, 0)}% (${sample.pulseStable ? 'stable' : 'settling'})`
        : 'Confidence: --';

    el.valBreath.textContent = fmt(sample.breathingRateBpm, 1);
    el.confBreath.textContent = Number.isFinite(sample.breathingConfidence)
        ? `Confidence: ${fmt(sample.breathingConfidence, 0)}% (${sample.breathingStable ? 'stable' : 'settling'})`
        : 'Confidence: --';

    el.valHrv.textContent = fmt(sample.rmssdMs, 1);
    el.confHrv.textContent = Number.isFinite(sample.baevskyStress)
        ? `Baevsky Stress: ${fmt(sample.baevskyStress, 0)}`
        : 'Baevsky: --';

    el.valCoherence.textContent = fmt(sample.coherenceIndex, 0);
    el.valFatigue.textContent = Number.isFinite(sample.fatigueIndex)
        ? `Fatigue Index: ${fmt(sample.fatigueIndex, 0)} / 100 (${sample.band})`
        : 'Fatigue Index: --';

    if (sample.pacer) {
        state.currentPacer = sample.pacer;
        el.cadenceInhale.textContent = `${sample.pacer.inhaleSec}s`;
        el.cadenceHold.textContent = `${sample.pacer.holdSec}s`;
        el.cadenceExhale.textContent = `${sample.pacer.exhaleSec}s`;
        el.cadenceBpm.textContent = `${sample.pacer.targetBreathsPerMin} br/m`;
        el.pacerRationale.textContent = sample.pacer.rationale;
        el.pacerModeBadge.textContent = sample.pacer.label;
        el.pacerModeBadge.className =
            sample.pacer.mode === 'downregulate' ? 'chip chip-amber' : 'chip chip-teal';
    }

    if (sample.microBreak?.shouldTrigger) {
        showMicroBreak(sample.microBreak);
    }

    drawChart();
    updateModeUI();
}

function pushLocalSample(raw) {
    if (!state.startedAtMs) state.startedAtMs = Date.now();
    const coherence = computeAutonomicCoherence(raw);
    const pacer = computeAdaptivePacer({
        ...raw,
        coherenceIndex: coherence.coherenceIndex,
    });
    const entry = {
        ...raw,
        ...coherence,
        pacer,
        recordedAt: raw.recordedAt || new Date().toISOString(),
    };
    state.samples.push(entry);
    if (state.samples.length > MAX_HISTORY) {
        state.samples.shift();
    }
    const microBreak = evaluateMicroBreak(state.samples, {
        sessionElapsedMs: Date.now() - state.startedAtMs,
    });
    renderSample({ ...entry, microBreak });
}

function drawChart() {
    const canvas = el.timelineChart;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    ctx.strokeStyle = '#1e2d42';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
        const y = (h / 5) * i;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
    }

    if (state.samples.length < 2) {
        ctx.fillStyle = '#98abc4';
        ctx.font = '13px sans-serif';
        ctx.fillText('Waiting for live Presage SDK telemetry or Preview Simulation...', 18, h / 2);
        return;
    }

    const plotSeries = (getter, minVal, maxVal, color) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        let started = false;
        state.samples.forEach((s, idx) => {
            const val = getter(s);
            if (!Number.isFinite(val)) return;
            const x = (idx / Math.max(1, state.samples.length - 1)) * (w - 24) + 12;
            const norm = Math.min(1, Math.max(0, (val - minVal) / (maxVal - minVal)));
            const y = h - 14 - norm * (h - 28);
            if (!started) {
                ctx.moveTo(x, y);
                started = true;
            } else {
                ctx.lineTo(x, y);
            }
        });
        ctx.stroke();
    };

    plotSeries((s) => s.pulseBpm, 45, 125, '#fb7185');
    plotSeries((s) => s.breathingRateBpm, 4, 26, '#38bdf8');
    plotSeries((s) => s.coherenceIndex, 0, 100, '#2dd4bf');
}

function showMicroBreak(info) {
    el.microbreakTitle.textContent = info.title || 'Ergonomic Micro-Break Recommended';
    el.microbreakPrompt.textContent = info.stretchPrompt || '';
    el.microbreakAlert.classList.remove('hidden');

    if (state.breakCountdownTimer) return;
    state.breakRemainingSec = info.suggestedBreakSec || 90;
    const renderTimer = () => {
        const m = String(Math.floor(state.breakRemainingSec / 60)).padStart(2, '0');
        const s = String(state.breakRemainingSec % 60).padStart(2, '0');
        el.microbreakTimer.textContent = `${m}:${s}`;
    };
    renderTimer();
    state.breakCountdownTimer = setInterval(() => {
        state.breakRemainingSec -= 1;
        if (state.breakRemainingSec <= 0) {
            clearInterval(state.breakCountdownTimer);
            state.breakCountdownTimer = null;
            el.microbreakAlert.classList.add('hidden');
            return;
        }
        renderTimer();
    }, 1000);
}

function playGentleChime(phase) {
    if (!el.chkAudioCue.checked) return;
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = phase === 'Inhale' ? 396 : phase === 'Exhale' ? 288 : 340;
        gain.gain.setValueAtTime(0.03, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.36);
        setTimeout(() => ctx.close().catch(() => {}), 420);
    } catch {
        // Audio cue is optional.
    }
}

function tickPacer(now) {
    if (!state.pacerActive) return;
    if (!state.pacerLastTick) state.pacerLastTick = now;
    const dt = (now - state.pacerLastTick) / 1000;
    state.pacerLastTick = now;

    const p = state.currentPacer;
    const phases = [
        { name: 'Inhale', dur: p.inhaleSec, fromScale: 0.72, toScale: 1.08, color: '#2dd4bf' },
        { name: 'Hold', dur: p.holdSec, fromScale: 1.08, toScale: 1.08, color: '#38bdf8' },
        { name: 'Exhale', dur: p.exhaleSec, fromScale: 1.08, toScale: 0.72, color: '#818cf8' },
        { name: 'Rest', dur: p.pauseSec, fromScale: 0.72, toScale: 0.72, color: '#64748b' },
    ].filter((ph) => ph.dur > 0.05);

    let phase = phases[state.pacerPhaseIdx % phases.length];
    state.pacerPhaseElapsed += dt;
    if (state.pacerPhaseElapsed >= phase.dur) {
        state.pacerPhaseElapsed = 0;
        state.pacerPhaseIdx = (state.pacerPhaseIdx + 1) % phases.length;
        phase = phases[state.pacerPhaseIdx];
        el.pacerSrCue.textContent = `${phase.name} for ${phase.dur} seconds`;
        playGentleChime(phase.name);
    }

    const progress = Math.min(1, state.pacerPhaseElapsed / phase.dur);
    const scale = phase.fromScale + (phase.toScale - phase.fromScale) * progress;
    const remaining = Math.max(0, phase.dur - state.pacerPhaseElapsed);

    el.pacerOrb.style.transform = `scale(${scale.toFixed(3)})`;
    el.pacerOrb.style.borderColor = phase.color;
    el.pacerPhaseLabel.textContent = phase.name;
    el.pacerPhaseSec.textContent = `${remaining.toFixed(1)}s`;

    requestAnimationFrame(tickPacer);
}

function togglePacer() {
    state.pacerActive = !state.pacerActive;
    el.btnPacerToggle.textContent = state.pacerActive ? 'Pause Pacer' : 'Start Pacer';
    if (state.pacerActive) {
        state.pacerLastTick = null;
        state.pacerPhaseIdx = 0;
        state.pacerPhaseElapsed = 0;
        requestAnimationFrame(tickPacer);
    } else {
        el.pacerPhaseLabel.textContent = 'Paused';
    }
}

function openConsentModal() {
    el.consentModal.classList.remove('hidden');
}

function closeConsentModal() {
    el.consentModal.classList.add('hidden');
}

function syncConsentGrantButton() {
    el.btnConsentGrant.disabled = !(el.chkConsentLocal.checked && el.chkConsentNonMedical.checked);
}

async function grantConsent() {
    state.consentGranted = true;
    const enableSdkTelemetry = Boolean(el.chkSdkTelemetry.checked);
    if (state.backendAvailable) {
        const resp = await fetch('/api/consent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ granted: true, enableSdkTelemetry }),
        });
        const data = await resp.json();
        state.diagnostics = data.diagnostics;
    }
    closeConsentModal();
    updateModeUI();
}

function stopBrowserFrameBridge() {
    if (state.frameLoopId) {
        cancelAnimationFrame(state.frameLoopId);
        state.frameLoopId = null;
    }
    if (state.mediaStream) {
        state.mediaStream.getTracks().forEach((t) => t.stop());
        state.mediaStream = null;
    }
    el.bridgeVideo.srcObject = null;
    el.bridgeVideo.classList.add('hidden');
}

async function startBrowserFrameBridge() {
    const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } },
        audio: false,
    });
    state.mediaStream = stream;
    el.bridgeVideo.srcObject = stream;
    el.bridgeVideo.classList.remove('hidden');
    await el.bridgeVideo.play();

    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let lastSentMs = 0;

    const pump = async (now) => {
        if (!state.liveActive) return;
        if (now - lastSentMs >= 66) {
            lastSentMs = now;
            ctx.drawImage(el.bridgeVideo, 0, 0, canvas.width, canvas.height);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const bytes = new Uint8Array(img.data.buffer);
            let binary = '';
            for (let i = 0; i < bytes.length; i += 8192) {
                binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
            }
            const tsUs = Math.max(state.lastFrameTsUs + 1, Math.round(performance.now() * 1000));
            state.lastFrameTsUs = tsUs;
            await fetch('/api/frames', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    width: canvas.width,
                    height: canvas.height,
                    stride: canvas.width * 4,
                    pixelFormat: 'kRGBA',
                    timestampUs: tsUs,
                    dataBase64: btoa(binary),
                }),
            }).catch(() => {});
        }
        state.frameLoopId = requestAnimationFrame(pump);
    };
    state.frameLoopId = requestAnimationFrame(pump);
}

async function startLiveSdk() {
    if (!state.consentGranted) {
        openConsentModal();
        return;
    }
    if (state.simulationActive) toggleSimulation();

    const inputMode = el.inputModeSelect.value;
    const resp = await fetch('/api/session/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inputMode }),
    });
    const data = await resp.json();
    if (!resp.ok) {
        el.diagTitle.textContent = data.error || 'Could not start SmartSpectra session';
        return;
    }
    state.diagnostics = data.diagnostics;
    state.liveActive = true;
    state.startedAtMs = Date.now();
    if (inputMode === 'custom') {
        await startBrowserFrameBridge();
    }
    updateModeUI();
}

async function stopLiveSdk() {
    state.liveActive = false;
    stopBrowserFrameBridge();
    if (state.backendAvailable) {
        const resp = await fetch('/api/session/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const data = await resp.json();
        state.diagnostics = data.diagnostics;
    }
    updateModeUI();
}

function toggleSimulation() {
    if (state.simulationActive) {
        clearInterval(state.simTimer);
        state.simTimer = null;
        state.simulationActive = false;
        el.validationChip.textContent = 'Validation: Idle';
        updateModeUI();
        return;
    }

    if (state.liveActive) {
        stopLiveSdk();
    }

    state.simulationActive = true;
    state.simStep = 0;
    el.validationChip.textContent = 'Preview Simulation (Non-SDK)';
    el.validationChip.className = 'chip chip-neutral';

    const emitSimTick = () => {
        state.simStep += 1;
        // Cycle smoothly between relaxed coherence and mild developer strain to showcase adaptive pacer.
        const strainedPhase = state.simStep % 14 >= 6 && state.simStep % 14 <= 10;
        const pulseBpm = strainedPhase
            ? 84 + Math.sin(state.simStep * 0.6) * 4
            : 66 + Math.sin(state.simStep * 0.4) * 3;
        const breathingRateBpm = strainedPhase
            ? 17.4 + Math.cos(state.simStep * 0.5) * 1.1
            : 8.8 + Math.cos(state.simStep * 0.3) * 1.0;
        const rmssdMs = strainedPhase ? 21.5 : 48.0;
        const baevskyStress = strainedPhase ? 205 : 92;

        pushLocalSample({
            source: 'preview_simulation_non_sdk',
            pulseBpm: Math.round(pulseBpm * 10) / 10,
            pulseConfidence: 88,
            pulseStable: true,
            breathingRateBpm: Math.round(breathingRateBpm * 10) / 10,
            breathingConfidence: 86,
            breathingStable: true,
            rmssdMs,
            baevskyStress,
            hrvConfidence: 82,
            hrvStable: true,
        });
    };

    emitSimTick();
    state.simTimer = setInterval(emitSimTick, 1500);
    if (!state.pacerActive) togglePacer();
    updateModeUI();
}

async function purgeLocalSession() {
    if (state.simulationActive) toggleSimulation();
    if (state.liveActive) await stopLiveSdk();
    state.samples.length = 0;
    state.startedAtMs = null;

    if (state.backendAvailable) {
        const resp = await fetch('/api/purge', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ stopSession: true }),
        });
        const data = await resp.json();
        state.diagnostics = data.diagnostics;
    }

    el.valPulse.textContent = '--';
    el.valBreath.textContent = '--';
    el.valHrv.textContent = '--';
    el.valCoherence.textContent = '--';
    el.valFatigue.textContent = 'Fatigue Index: --';
    el.confPulse.textContent = 'Confidence: --';
    el.confBreath.textContent = 'Confidence: --';
    el.confHrv.textContent = 'Baevsky: --';
    el.validationChip.textContent = 'Session Purged';
    el.microbreakAlert.classList.add('hidden');
    drawChart();
    updateModeUI();
}

function exportSessionJson() {
    if (state.backendAvailable && state.samples.length === 0) {
        window.location.href = '/api/session/export';
        return;
    }
    const payload = {
        exportedAt: new Date().toISOString(),
        disclaimer: 'Non-medical wellness summary exported locally. Zero cloud upload.',
        mode: state.liveActive ? 'live_sdk' : state.simulationActive ? 'preview_simulation_non_sdk' : 'idle',
        sampleCount: state.samples.length,
        samples: state.samples,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `focuspulse-session-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
}

async function initBackendConnection() {
    try {
        const resp = await fetch('/api/status', { cache: 'no-store' });
        if (!resp.ok) throw new Error('No local backend');
        const data = await resp.json();
        state.backendAvailable = true;
        state.diagnostics = data.diagnostics;
        state.consentGranted = Boolean(data.diagnostics?.consentGranted);

        const es = new EventSource('/api/events');
        state.eventSource = es;
        es.addEventListener('telemetry', (evt) => {
            const sample = JSON.parse(evt.data);
            state.samples.push(sample);
            if (state.samples.length > MAX_HISTORY) state.samples.shift();
            renderSample(sample);
        });
        es.addEventListener('validation', (evt) => {
            const v = JSON.parse(evt.data);
            el.validationChip.textContent = v.hint ? `${v.label}: ${v.hint}` : v.label;
            el.validationChip.className = v.code === 0 ? 'chip chip-teal' : 'chip chip-amber';
        });
        es.addEventListener('error', (evt) => {
            if (!evt.data) return;
            const err = JSON.parse(evt.data);
            el.diagTitle.textContent = `SDK Notice (${err.label}): ${err.message}`;
        });
        if (!state.consentGranted) {
            openConsentModal();
        }
    } catch {
        state.backendAvailable = false;
    }
    drawChart();
    updateModeUI();
}

// Event bindings
el.btnOpenConsent.addEventListener('click', openConsentModal);
el.btnConsentCancel.addEventListener('click', closeConsentModal);
el.chkConsentLocal.addEventListener('change', syncConsentGrantButton);
el.chkConsentNonMedical.addEventListener('change', syncConsentGrantButton);
el.btnConsentGrant.addEventListener('click', grantConsent);
el.btnStartLive.addEventListener('click', startLiveSdk);
el.btnStopLive.addEventListener('click', stopLiveSdk);
el.btnToggleSim.addEventListener('click', toggleSimulation);
el.btnPacerToggle.addEventListener('click', togglePacer);
el.btnPurge.addEventListener('click', purgeLocalSession);
el.btnExport.addEventListener('click', exportSessionJson);
el.btnDismissBreak.addEventListener('click', () => el.microbreakAlert.classList.add('hidden'));
el.btnTestBreak.addEventListener('click', () => {
    showMicroBreak({
        shouldTrigger: true,
        suggestedBreakSec: 90,
        title: '90-Second Autonomic & Eye Reset',
        stretchPrompt: 'Look 20 ft away for 20 seconds, relax shoulders, and follow the extended-exhale orb.',
    });
});

document.addEventListener('keydown', (evt) => {
    if (evt.target.tagName === 'INPUT' || evt.target.tagName === 'SELECT') return;
    if (evt.code === 'Space') {
        evt.preventDefault();
        togglePacer();
    } else if (evt.key.toLowerCase() === 'p') {
        purgeLocalSession();
    }
});

initBackendConnection();
