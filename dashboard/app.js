// =============================================================================
// EPS Sensor Dashboard — Application Logic
// Web Serial API + Parser + UI Renderer + Charts
// =============================================================================

(() => {
    'use strict';

    // ---- Constants -----------------------------------------------------------
    const MAX_CHART_POINTS = 100;
    const CHART_COLORS = [
        '#4f8cff', '#38d9f5', '#34d399', '#fbbf24', '#fb923c', '#a78bfa'
    ];

    // ---- Binary Protocol Constants -------------------------------------------
    const SYNC1 = 0xAA;
    const SYNC2 = 0x55;
    const FRAME_SIZE = 55; // 2 sync + 52 payload + 1 CRC

    // PC-side conversion factors (from datasheet values)
    const INA_BUS_LSB     = 0.00125;   // V per bit
    const INA_SHUNT_LSB   = 0.0025;    // mV per bit
    const INA_CURRENT_LSB = 0.000125;  // A per bit (4.096/32768)
    const TMP_LSB         = 0.0625;    // °C per bit (after >>4)
    const ADM_V_SCALE     = 6.65 / 4.096;       // ~1.6235 mV per bit
    const ADM_I_SCALE     = 0.10584 / (4.096 * 0.06); // ~0.4307 mA per bit

    // ---- State ---------------------------------------------------------------
    const state = {
        port: null,
        reader: null,
        connected: false,
        demoMode: false,
        demoInterval: null,
        binBuffer: new Uint8Array(0), // binary byte buffer
        packetCount: 0,
        startTime: null,
        lastUpdateTime: null,
        updateTimestamps: [],
        rawVisible: false,
        blinkEnabled: true,
        monitorMode: false,
        data: {
            ina226: Array.from({ length: 6 }, () => ({
                busVoltage: null,
                shuntVoltage: null,
                current: null
            })),
            tmp102: Array.from({ length: 2 }, () => ({
                temperature: null
            })),
            adm1177: Array.from({ length: 4 }, () => ({
                voltage: null,
                current: null
            }))
        }
    };

    // ---- Chart Instances -----------------------------------------------------
    let chartINA226Voltage = null;
    let chartINA226Current = null;
    let chartTMP102 = null;
    let chartADM1177Voltage = null;

    // ---- DOM Refs ------------------------------------------------------------
    const $ = id => document.getElementById(id);

    const dom = {
        connectBtn: $('connectBtn'),
        connectBtn2: $('connectBtn2'),
        demoBtn: $('demoBtn'),
        blinkToggle: $('blinkToggle'),
        monitorToggle: $('monitorToggle'),
        statusBadge: $('statusBadge'),
        welcomeScreen: $('welcomeScreen'),
        dashboard: $('dashboard'),
        rawPanel: $('rawPanel'),
        rawOutput: $('rawOutput'),
        rawToggle: $('rawToggle'),
        clearRaw: $('clearRaw'),
        updateRate: $('updateRate'),
        packetCount: $('packetCount'),
        uptime: $('uptime'),
        ina226Grid: $('ina226Grid'),
        tmp102Grid: $('tmp102Grid'),
        adm1177Grid: $('adm1177Grid')
    };

    // ---- Initialization ------------------------------------------------------
    function init() {
        buildCards();
        bindEvents();
        startUptimeTimer();

        // Check Web Serial support
        if (!('serial' in navigator)) {
            dom.connectBtn.disabled = true;
            dom.connectBtn2.disabled = true;
            dom.connectBtn.textContent = 'Not Supported';
        }
    }

    // ---- Build Sensor Cards --------------------------------------------------
    function buildCards() {
        // INA226 cards
        for (let i = 0; i < 6; i++) {
            dom.ina226Grid.innerHTML += `
                <div class="sensor-card" id="ina226-card-${i}">
                    <div class="card-title">
                        <h3>INA226</h3>
                        <span class="card-index">CH ${i}</span>
                    </div>
                    <div class="card-readings">
                        <div class="reading-row" id="ina226-${i}-bus">
                            <span class="reading-label">Bus Voltage <span class="unit">(V)</span></span>
                            <span class="reading-value voltage" id="ina226-${i}-bus-val">—</span>
                        </div>
                        <div class="reading-row" id="ina226-${i}-shunt">
                            <span class="reading-label">Shunt Voltage <span class="unit">(mV)</span></span>
                            <span class="reading-value shunt" id="ina226-${i}-shunt-val">—</span>
                        </div>
                        <div class="reading-row" id="ina226-${i}-current">
                            <span class="reading-label">Current <span class="unit">(A)</span></span>
                            <span class="reading-value current" id="ina226-${i}-current-val">—</span>
                        </div>
                    </div>
                </div>
            `;
        }

        // TMP102 cards
        for (let i = 0; i < 2; i++) {
            dom.tmp102Grid.innerHTML += `
                <div class="sensor-card temp-card" id="tmp102-card-${i}">
                    <div class="card-title">
                        <h3>TMP102</h3>
                        <span class="card-index">CH ${i}</span>
                    </div>
                    <div class="card-readings">
                        <div class="reading-row" id="tmp102-${i}-temp">
                            <span class="reading-label">Temperature</span>
                            <div class="temp-value-wrapper">
                                <span class="reading-value temp-normal" id="tmp102-${i}-temp-val">—</span>
                                <span class="temp-unit">°C</span>
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }

        // ADM1177 cards
        for (let i = 0; i < 4; i++) {
            dom.adm1177Grid.innerHTML += `
                <div class="sensor-card adm-card" id="adm1177-card-${i}">
                    <div class="card-title">
                        <h3>ADM1177</h3>
                        <span class="card-index">CH ${i}</span>
                    </div>
                    <div class="card-readings">
                        <div class="reading-row" id="adm1177-${i}-voltage">
                            <span class="reading-label">Voltage <span class="unit">(mV)</span></span>
                            <span class="reading-value voltage" id="adm1177-${i}-voltage-val">—</span>
                        </div>
                        <div class="reading-row" id="adm1177-${i}-current">
                            <span class="reading-label">Current <span class="unit">(mA)</span></span>
                            <span class="reading-value current" id="adm1177-${i}-current-val">—</span>
                        </div>
                    </div>
                </div>
            `;
        }
    }

    // ---- Event Bindings ------------------------------------------------------
    function bindEvents() {
        dom.connectBtn.addEventListener('click', toggleConnection);
        dom.connectBtn2.addEventListener('click', toggleConnection);
        dom.demoBtn.addEventListener('click', startDemo);
        dom.blinkToggle.addEventListener('click', toggleBlink);
        dom.monitorToggle.addEventListener('click', toggleMonitor);
        dom.rawToggle.addEventListener('click', toggleRawPanel);
        dom.clearRaw.addEventListener('click', () => { dom.rawOutput.textContent = ''; });
    }

    // ---- Blink Toggle --------------------------------------------------------
    function toggleBlink() {
        state.blinkEnabled = !state.blinkEnabled;
        document.body.classList.toggle('no-blink', !state.blinkEnabled);
        const label = dom.blinkToggle.querySelector('.btn-label');
        label.textContent = state.blinkEnabled ? 'Blink ON' : 'Blink OFF';
        dom.blinkToggle.classList.toggle('active', !state.blinkEnabled);
    }

    // ---- Monitor Mode Toggle -------------------------------------------------
    function toggleMonitor() {
        state.monitorMode = !state.monitorMode;
        document.body.classList.toggle('monitor-mode', state.monitorMode);
        dom.monitorToggle.classList.toggle('active', state.monitorMode);

        // Resize charts after layout change
        setTimeout(() => {
            [chartINA226Voltage, chartINA226Current, chartTMP102, chartADM1177Voltage].forEach(c => {
                if (c) c.resize();
            });
        }, 100);
    }

    // ---- Serial Connection ---------------------------------------------------
    async function toggleConnection() {
        if (state.connected) {
            await disconnect();
        } else {
            await connect();
        }
    }

    async function connect() {
        try {
            state.port = await navigator.serial.requestPort();
            await state.port.open({ baudRate: 115200 });
            
            state.connected = true;
            state.startTime = Date.now();
            state.packetCount = 0;
            
            updateConnectionUI(true);
            initCharts();
            readLoop();
        } catch (err) {
            console.error('Connection failed:', err);
            if (err.name !== 'NotFoundError') {
                alert('Failed to connect: ' + err.message);
            }
        }
    }

    async function disconnect() {
        state.connected = false;
        // Stop demo if running
        if (state.demoInterval) {
            clearInterval(state.demoInterval);
            state.demoInterval = null;
            state.demoMode = false;
        }
        try {
            if (state.reader) {
                await state.reader.cancel();
                state.reader.releaseLock();
                state.reader = null;
            }
            if (state.port) {
                await state.port.close();
                state.port = null;
            }
        } catch (err) {
            console.error('Disconnect error:', err);
        }
        destroyCharts();
        updateConnectionUI(false);
    }

    // ---- Demo Mode (generates mock binary frames) -----------------------------
    const MOCK_BASELINE = {
        ina226: [
            { bus: 1640, shunt: 0, current: 0 },
            { bus: 1630, shunt: 0, current: 0 },
            { bus: 1666, shunt: 0, current: 0 },
            { bus: 1635, shunt: 0, current: 0 },
            { bus: 2407, shunt: 1743, current: 3488 },
            { bus: 2449, shunt: -1754, current: -3504 },
        ],
        tmp102: [0x01A80, 0x01A10],
        adm1177: [
            [0xC3, 0x4C, 0x7F], [0xC2, 0x01, 0x10],
            [0xC3, 0x02, 0xF0], [0xC2, 0x00, 0x40],
        ]
    };

    function jitterI16(val, range) {
        return Math.round(val + (Math.random() - 0.5) * 2 * range);
    }

    function generateMockBinaryFrame() {
        const buf = new ArrayBuffer(FRAME_SIZE);
        const view = new DataView(buf);
        const bytes = new Uint8Array(buf);

        bytes[0] = SYNC1;
        bytes[1] = SYNC2;

        let offset = 2;
        // INA226 bus voltage raw (6 × int16 LE)
        for (let i = 0; i < 6; i++) {
            view.setInt16(offset, jitterI16(MOCK_BASELINE.ina226[i].bus, 6), true);
            offset += 2;
        }
        // INA226 shunt voltage raw (6 × int16 LE)
        for (let i = 0; i < 6; i++) {
            view.setInt16(offset, jitterI16(MOCK_BASELINE.ina226[i].shunt, 20), true);
            offset += 2;
        }
        // INA226 current raw (6 × int16 LE)
        for (let i = 0; i < 6; i++) {
            view.setInt16(offset, jitterI16(MOCK_BASELINE.ina226[i].current, 40), true);
            offset += 2;
        }
        // TMP102 raw (2 × uint16 LE)
        for (let i = 0; i < 2; i++) {
            view.setUint16(offset, jitterI16(MOCK_BASELINE.tmp102[i], 5), true);
            offset += 2;
        }
        // ADM1177 raw bytes (4 × 3 bytes)
        for (let i = 0; i < 4; i++) {
            const base = MOCK_BASELINE.adm1177[i];
            bytes[offset]     = base[0];
            bytes[offset + 1] = base[1];
            bytes[offset + 2] = base[2];
            offset += 3;
        }
        // CRC: XOR of payload bytes (offset 2..53)
        let crc = 0;
        for (let i = 2; i < FRAME_SIZE - 1; i++) crc ^= bytes[i];
        bytes[FRAME_SIZE - 1] = crc;

        return new Uint8Array(buf);
    }

    function startDemo() {
        state.connected = true;
        state.demoMode = true;
        state.startTime = Date.now();
        state.packetCount = 0;
        updateConnectionUI(true);
        initCharts();

        processBinaryChunk(generateMockBinaryFrame());
        state.demoInterval = setInterval(() => {
            processBinaryChunk(generateMockBinaryFrame());
        }, 300);
    }

    // ---- Serial Read Loop (raw binary) ---------------------------------------
    async function readLoop() {
        const reader = state.port.readable.getReader();
        state.reader = reader;

        try {
            while (state.connected) {
                const { value, done } = await reader.read();
                if (done) break;
                if (value) processBinaryChunk(value);
            }
        } catch (err) {
            if (state.connected) console.error('Read error:', err);
        } finally {
            reader.releaseLock();
        }
    }

    // ---- Binary Frame Parser -------------------------------------------------
    function processBinaryChunk(chunk) {
        // Append chunk to buffer
        const merged = new Uint8Array(state.binBuffer.length + chunk.length);
        merged.set(state.binBuffer);
        merged.set(chunk, state.binBuffer.length);
        state.binBuffer = merged;

        // Raw hex display
        if (state.rawVisible) {
            appendRawHex(chunk);
        }

        // Scan for complete frames
        while (state.binBuffer.length >= FRAME_SIZE) {
            // Find sync pattern
            let syncIdx = -1;
            for (let i = 0; i <= state.binBuffer.length - FRAME_SIZE; i++) {
                if (state.binBuffer[i] === SYNC1 && state.binBuffer[i + 1] === SYNC2) {
                    syncIdx = i;
                    break;
                }
            }

            if (syncIdx < 0) {
                // No sync found, keep last byte (could be start of sync)
                state.binBuffer = state.binBuffer.slice(Math.max(0, state.binBuffer.length - 1));
                break;
            }

            // Discard bytes before sync
            if (syncIdx > 0) {
                state.binBuffer = state.binBuffer.slice(syncIdx);
            }

            // Check if we have a full frame
            if (state.binBuffer.length < FRAME_SIZE) break;

            // Verify CRC
            const frame = state.binBuffer.slice(0, FRAME_SIZE);
            let crc = 0;
            for (let i = 2; i < FRAME_SIZE - 1; i++) crc ^= frame[i];

            if (crc !== frame[FRAME_SIZE - 1]) {
                // CRC mismatch — skip this sync and try next
                state.binBuffer = state.binBuffer.slice(1);
                continue;
            }

            // Valid frame — decode it
            decodeBinaryFrame(frame);

            // Advance past this frame
            state.binBuffer = state.binBuffer.slice(FRAME_SIZE);

            // Track stats
            const now = Date.now();
            state.updateTimestamps.push(now);
            if (state.updateTimestamps.length > 10) state.updateTimestamps.shift();
            state.packetCount++;
            updateStats();
            pushChartData();
        }

        // Prevent buffer from growing too large
        if (state.binBuffer.length > 500) {
            state.binBuffer = state.binBuffer.slice(-FRAME_SIZE);
        }
    }

    function decodeBinaryFrame(frame) {
        const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
        let offset = 2; // skip sync bytes

        // INA226 bus voltage (6 × int16 LE)
        for (let i = 0; i < 6; i++) {
            const raw = view.getInt16(offset, true);
            state.data.ina226[i].busVoltage = raw * INA_BUS_LSB;
            offset += 2;
        }
        // INA226 shunt voltage (6 × int16 LE)
        for (let i = 0; i < 6; i++) {
            const raw = view.getInt16(offset, true);
            state.data.ina226[i].shuntVoltage = raw * INA_SHUNT_LSB;
            offset += 2;
        }
        // INA226 current (6 × int16 LE)
        for (let i = 0; i < 6; i++) {
            const raw = view.getInt16(offset, true);
            state.data.ina226[i].current = raw * INA_CURRENT_LSB;
            offset += 2;
        }
        // TMP102 temperature (2 × uint16 LE)
        for (let i = 0; i < 2; i++) {
            const raw = view.getUint16(offset, true);
            state.data.tmp102[i].temperature = ((raw << 16) >> 20) * TMP_LSB;
            offset += 2;
        }
        // ADM1177 raw bytes (4 × 3 bytes)
        for (let i = 0; i < 4; i++) {
            const b0 = frame[offset], b1 = frame[offset + 1], b2 = frame[offset + 2];
            const vRaw = (b0 << 4) | (b2 >> 4);
            const iRaw = (b1 << 4) | (b2 & 0x0F);
            state.data.adm1177[i].voltage = Math.round(vRaw * ADM_V_SCALE);
            state.data.adm1177[i].current = Math.round(iRaw * ADM_I_SCALE);
            offset += 3;
        }

        // Update all cards
        for (let i = 0; i < 6; i++) updateINA226Card(i);
        for (let i = 0; i < 2; i++) updateTMP102Card(i);
        for (let i = 0; i < 4; i++) updateADM1177Card(i);
    }

    // ---- UI Updates ----------------------------------------------------------
    function updateINA226Card(idx) {
        const d = state.data.ina226[idx];
        const busEl = $(`ina226-${idx}-bus-val`);
        const shuntEl = $(`ina226-${idx}-shunt-val`);
        const currentEl = $(`ina226-${idx}-current-val`);

        if (d.busVoltage !== null) {
            busEl.textContent = d.busVoltage.toFixed(3);
            flashRow(`ina226-${idx}-bus`);
        }
        if (d.shuntVoltage !== null) {
            shuntEl.textContent = d.shuntVoltage.toFixed(3);
            flashRow(`ina226-${idx}-shunt`);
        }
        if (d.current !== null) {
            currentEl.textContent = d.current.toFixed(3);
            flashRow(`ina226-${idx}-current`);
        }
    }

    function updateTMP102Card(idx) {
        const d = state.data.tmp102[idx];
        const tempEl = $(`tmp102-${idx}-temp-val`);

        if (d.temperature !== null) {
            tempEl.textContent = d.temperature.toFixed(2);
            flashRow(`tmp102-${idx}-temp`);

            // Color code temperature
            tempEl.className = 'reading-value';
            if (d.temperature < 15) tempEl.classList.add('temp-cool');
            else if (d.temperature < 35) tempEl.classList.add('temp-normal');
            else if (d.temperature < 50) tempEl.classList.add('temp-warm');
            else tempEl.classList.add('temp-hot');
        }
    }

    function updateADM1177Card(idx) {
        const d = state.data.adm1177[idx];
        const voltEl = $(`adm1177-${idx}-voltage-val`);
        const currEl = $(`adm1177-${idx}-current-val`);

        if (d.voltage !== null) {
            voltEl.textContent = d.voltage;
            flashRow(`adm1177-${idx}-voltage`);
        }
        if (d.current !== null) {
            currEl.textContent = d.current;
            flashRow(`adm1177-${idx}-current`);
        }
    }

    function flashRow(id) {
        if (!state.blinkEnabled) return;
        const el = $(id);
        if (el) {
            el.classList.remove('updated');
            // Force reflow
            void el.offsetWidth;
            el.classList.add('updated');
        }
    }

    function updateStats() {
        dom.packetCount.textContent = state.packetCount;

        // Calculate update rate
        if (state.updateTimestamps.length >= 2) {
            const ts = state.updateTimestamps;
            const elapsed = (ts[ts.length - 1] - ts[0]) / 1000;
            const rate = (ts.length - 1) / elapsed;
            dom.updateRate.textContent = rate.toFixed(1) + ' Hz';
        }
    }

    function updateConnectionUI(connected) {
        const badge = dom.statusBadge;
        const statusText = badge.querySelector('.status-text');
        const btn = dom.connectBtn;

        if (connected) {
            badge.classList.add('connected');
            statusText.textContent = state.demoMode ? 'Demo Mode' : 'Connected';
            btn.innerHTML = `
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
                Disconnect
            `;
            dom.welcomeScreen.classList.add('hidden');
            dom.dashboard.classList.remove('hidden');
        } else {
            badge.classList.remove('connected');
            statusText.textContent = 'Disconnected';
            btn.innerHTML = `
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M6 3v7a6 6 0 0 0 6 6 6 6 0 0 0 6-6V3"/>
                    <line x1="4" y1="21" x2="20" y2="21"/>
                </svg>
                Connect Serial
            `;
            dom.welcomeScreen.classList.remove('hidden');
            dom.dashboard.classList.add('hidden');
        }
    }

    function toggleRawPanel() {
        state.rawVisible = !state.rawVisible;
        dom.rawPanel.classList.toggle('hidden', !state.rawVisible);
        dom.rawToggle.classList.toggle('active', state.rawVisible);
    }

    function appendRawHex(bytes) {
        // Show hex dump of binary data
        const hex = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(' ');
        dom.rawOutput.textContent += hex + '\n';
        if (dom.rawOutput.textContent.length > 20000) {
            dom.rawOutput.textContent = dom.rawOutput.textContent.slice(-10000);
        }
        dom.rawOutput.scrollTop = dom.rawOutput.scrollHeight;
    }

    // ---- Charts --------------------------------------------------------------
    const chartBaseOptions = {
        responsive: true,
        maintainAspectRatio: true,
        aspectRatio: 3,
        animation: { duration: 0 },
        interaction: {
            mode: 'index',
            intersect: false
        },
        plugins: {
            legend: {
                position: 'top',
                labels: {
                    color: '#8892a8',
                    font: { family: "'Inter', sans-serif", size: 11 },
                    boxWidth: 12,
                    padding: 12,
                    usePointStyle: true,
                    pointStyle: 'circle'
                }
            },
            tooltip: {
                backgroundColor: 'rgba(26, 32, 53, 0.95)',
                titleColor: '#e8ecf4',
                bodyColor: '#8892a8',
                borderColor: 'rgba(99, 128, 255, 0.2)',
                borderWidth: 1,
                padding: 10,
                bodyFont: { family: "'JetBrains Mono', monospace", size: 11 },
                titleFont: { family: "'Inter', sans-serif", size: 12, weight: 600 }
            }
        },
        scales: {
            x: {
                display: true,
                grid: { color: 'rgba(99, 128, 255, 0.06)' },
                ticks: {
                    color: '#5a6478',
                    font: { family: "'JetBrains Mono', monospace", size: 9 },
                    maxTicksLimit: 8
                }
            },
            y: {
                display: true,
                grid: { color: 'rgba(99, 128, 255, 0.06)' },
                ticks: {
                    color: '#5a6478',
                    font: { family: "'JetBrains Mono', monospace", size: 10 }
                }
            }
        }
    };

    function makeDataset(label, colorIdx) {
        const color = CHART_COLORS[colorIdx % CHART_COLORS.length];
        return {
            label,
            data: [],
            borderColor: color,
            backgroundColor: color + '18',
            borderWidth: 1.5,
            pointRadius: 0,
            tension: 0.3,
            fill: false
        };
    }

    function initCharts() {
        // INA226 Bus Voltage chart
        chartINA226Voltage = new Chart($('chartINA226Voltage'), {
            type: 'line',
            data: {
                labels: [],
                datasets: Array.from({ length: 6 }, (_, i) => makeDataset(`CH ${i}`, i))
            },
            options: {
                ...chartBaseOptions,
                scales: {
                    ...chartBaseOptions.scales,
                    y: {
                        ...chartBaseOptions.scales.y,
                        title: { display: true, text: 'Volts (V)', color: '#5a6478', font: { size: 10 } }
                    }
                }
            }
        });

        // INA226 Current chart
        chartINA226Current = new Chart($('chartINA226Current'), {
            type: 'line',
            data: {
                labels: [],
                datasets: Array.from({ length: 6 }, (_, i) => makeDataset(`CH ${i}`, i))
            },
            options: {
                ...chartBaseOptions,
                scales: {
                    ...chartBaseOptions.scales,
                    y: {
                        ...chartBaseOptions.scales.y,
                        title: { display: true, text: 'Amps (A)', color: '#5a6478', font: { size: 10 } }
                    }
                }
            }
        });

        // TMP102 Temperature chart
        chartTMP102 = new Chart($('chartTMP102'), {
            type: 'line',
            data: {
                labels: [],
                datasets: [
                    makeDataset('CH 0', 0),
                    makeDataset('CH 1', 3)
                ]
            },
            options: {
                ...chartBaseOptions,
                scales: {
                    ...chartBaseOptions.scales,
                    y: {
                        ...chartBaseOptions.scales.y,
                        title: { display: true, text: '°C', color: '#5a6478', font: { size: 10 } }
                    }
                }
            }
        });

        // ADM1177 Voltage chart
        chartADM1177Voltage = new Chart($('chartADM1177Voltage'), {
            type: 'line',
            data: {
                labels: [],
                datasets: Array.from({ length: 4 }, (_, i) => makeDataset(`CH ${i}`, i))
            },
            options: {
                ...chartBaseOptions,
                scales: {
                    ...chartBaseOptions.scales,
                    y: {
                        ...chartBaseOptions.scales.y,
                        title: { display: true, text: 'mV', color: '#5a6478', font: { size: 10 } }
                    }
                }
            }
        });
    }

    function destroyCharts() {
        [chartINA226Voltage, chartINA226Current, chartTMP102, chartADM1177Voltage].forEach(c => {
            if (c) c.destroy();
        });
        chartINA226Voltage = null;
        chartINA226Current = null;
        chartTMP102 = null;
        chartADM1177Voltage = null;
    }

    function pushChartData() {
        const timeLabel = new Date().toLocaleTimeString('en-GB', {
            hour: '2-digit', minute: '2-digit', second: '2-digit'
        });

        // Helper: push and trim
        function push(chart, values) {
            if (!chart) return;
            chart.data.labels.push(timeLabel);
            if (chart.data.labels.length > MAX_CHART_POINTS) {
                chart.data.labels.shift();
            }
            values.forEach((val, i) => {
                chart.data.datasets[i].data.push(val);
                if (chart.data.datasets[i].data.length > MAX_CHART_POINTS) {
                    chart.data.datasets[i].data.shift();
                }
            });
            chart.update('none'); // no animation for performance
        }

        // INA226 Voltage
        push(chartINA226Voltage, state.data.ina226.map(d => d.busVoltage));

        // INA226 Current
        push(chartINA226Current, state.data.ina226.map(d => d.current));

        // TMP102
        push(chartTMP102, state.data.tmp102.map(d => d.temperature));

        // ADM1177 Voltage
        push(chartADM1177Voltage, state.data.adm1177.map(d => d.voltage));
    }

    // ---- Uptime Timer --------------------------------------------------------
    function startUptimeTimer() {
        setInterval(() => {
            if (state.startTime && state.connected) {
                const elapsed = Math.floor((Date.now() - state.startTime) / 1000);
                const h = String(Math.floor(elapsed / 3600)).padStart(2, '0');
                const m = String(Math.floor((elapsed % 3600) / 60)).padStart(2, '0');
                const s = String(elapsed % 60).padStart(2, '0');
                dom.uptime.textContent = `${h}:${m}:${s}`;
            }
        }, 1000);
    }

    // ---- Boot ----------------------------------------------------------------
    init();
})();
