// =============================================================================
// EPS Sensor Dashboard — Application Logic
// Web Serial API + Parser + UI Renderer + Charts
// =============================================================================

(() => {
    'use strict';

    // ---- Constants -----------------------------------------------------------
    const MAX_CHART_POINTS = 100;  // Keep last 100 data points on charts
    const CHART_COLORS = [
        '#4f8cff', '#38d9f5', '#34d399', '#fbbf24', '#fb923c', '#a78bfa'
    ];

    // ---- State ---------------------------------------------------------------
    const state = {
        port: null,
        reader: null,
        connected: false,
        demoMode: false,
        demoInterval: null,
        buffer: '',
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

    // ---- Demo Mode -----------------------------------------------------------
    // Baseline values from real board output (PuTTY screenshot)
    const MOCK_BASELINE = {
        ina226: [
            { bus: 2.050, shunt: 0.000, current: 0.000 },
            { bus: 2.037, shunt: 0.000, current: 0.000 },
            { bus: 2.082, shunt: 0.000, current: 0.000 },
            { bus: 2.044, shunt: 0.000, current: 0.000 },
            { bus: 3.009, shunt: 4.358, current: 0.436 },
            { bus: 3.061, shunt: -4.385, current: -0.438 },
        ],
        tmp102: [26.50, 26.12],
        adm1177: [
            { voltage: 5088, current: 311 },
            { voltage: 5052, current: 7 },
            { voltage: 5093, current: 15 },
            { voltage: 5067, current: 4 },
        ]
    };

    function jitter(val, range) {
        return val + (Math.random() - 0.5) * 2 * range;
    }

    function generateMockFrame() {
        let frame = '\x1Bc';
        for (let i = 0; i < 6; i++) {
            const b = MOCK_BASELINE.ina226[i];
            const bus = jitter(b.bus, 0.008).toFixed(3);
            const shunt = jitter(b.shunt, 0.05).toFixed(3);
            const current = jitter(b.current, 0.005).toFixed(3);
            frame += `INA226[${i}]:\n`;
            frame += `  Bus Voltage   (V):  ${bus}\n`;
            frame += `  Shunt Voltage (mV): ${shunt}\n`;
            frame += `  Current       (A):  ${current}\n`;
            frame += '-----------------------------------\n';
        }
        for (let i = 0; i < 2; i++) {
            const temp = jitter(MOCK_BASELINE.tmp102[i], 0.2).toFixed(2);
            frame += `TMP102[${i}]: ${temp} °C\n`;
        }
        for (let i = 0; i < 4; i++) {
            const a = MOCK_BASELINE.adm1177[i];
            const v = String(Math.round(jitter(a.voltage, 5))).padStart(4, '0');
            const c = String(Math.round(jitter(a.current, 2))).padStart(4, '0');
            frame += `ADM1177[${i}]:\n`;
            frame += `  Voltage (mV): ${v}\n`;
            frame += `  Current (mA): ${c}\n`;
            frame += '-----------------------------------\n';
        }
        return frame;
    }

    function startDemo() {
        state.connected = true;
        state.demoMode = true;
        state.startTime = Date.now();
        state.packetCount = 0;
        updateConnectionUI(true);
        initCharts();

        // Send a mock frame immediately, then every 300ms (matching Arduino delay)
        processIncoming(generateMockFrame());
        state.demoInterval = setInterval(() => {
            processIncoming(generateMockFrame());
        }, 300);
    }

    async function readLoop() {
        const decoder = new TextDecoderStream();
        const inputDone = state.port.readable.pipeTo(decoder.writable);
        const inputStream = decoder.readable;
        state.reader = inputStream.getReader();

        try {
            while (state.connected) {
                const { value, done } = await state.reader.read();
                if (done) break;
                if (value) {
                    processIncoming(value);
                }
            }
        } catch (err) {
            if (state.connected) {
                console.error('Read error:', err);
            }
        } finally {
            state.reader.releaseLock();
        }
    }

    // ---- Data Parsing --------------------------------------------------------
    function processIncoming(text) {
        // Append raw output
        if (state.rawVisible) {
            appendRaw(text);
        }

        state.buffer += text;

        // Parse INA226 blocks
        const inaRegex = /INA226\[(\d+)\]:\s*\n\s*Bus Voltage\s*\(V\):\s*([\d.\-]+)\s*\n\s*Shunt Voltage\s*\(mV\):\s*([\d.\-]+)\s*\n\s*Current\s*\(A\):\s*([\d.\-]+)/g;
        let match;
        while ((match = inaRegex.exec(state.buffer)) !== null) {
            const idx = parseInt(match[1]);
            if (idx >= 0 && idx < 6) {
                state.data.ina226[idx].busVoltage = parseFloat(match[2]);
                state.data.ina226[idx].shuntVoltage = parseFloat(match[3]);
                state.data.ina226[idx].current = parseFloat(match[4]);
                updateINA226Card(idx);
            }
        }

        // Parse TMP102
        const tmpRegex = /TMP102\[(\d+)\]:\s*([\d.\-]+)\s*°C/g;
        while ((match = tmpRegex.exec(state.buffer)) !== null) {
            const idx = parseInt(match[1]);
            if (idx >= 0 && idx < 2) {
                state.data.tmp102[idx].temperature = parseFloat(match[2]);
                updateTMP102Card(idx);
            }
        }

        // Parse ADM1177
        const admRegex = /ADM1177\[(\d+)\]:\s*\n\s*Voltage\s*\(mV\):\s*(\d+)\s*\n\s*Current\s*\(mA\):\s*(\d+)/g;
        while ((match = admRegex.exec(state.buffer)) !== null) {
            const idx = parseInt(match[1]);
            if (idx >= 0 && idx < 4) {
                state.data.adm1177[idx].voltage = parseInt(match[2]);
                state.data.adm1177[idx].current = parseInt(match[3]);
                updateADM1177Card(idx);
            }
        }

        // Detect full frame (when we see the screen clear escape)
        if (state.buffer.includes('\x1Bc')) {
            const parts = state.buffer.split('\x1Bc');
            // Keep only the last incomplete part
            state.buffer = parts[parts.length - 1];
            
            // Track update rate
            const now = Date.now();
            state.updateTimestamps.push(now);
            // Keep last 10 timestamps
            if (state.updateTimestamps.length > 10) {
                state.updateTimestamps.shift();
            }
            state.packetCount++;
            updateStats();
            pushChartData();
        }

        // Prevent buffer from growing too large
        if (state.buffer.length > 10000) {
            state.buffer = state.buffer.slice(-5000);
        }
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

    function appendRaw(text) {
        // Remove ANSI escape codes for display
        const clean = text.replace(/\x1B\[[0-9;]*[a-zA-Z]|\x1Bc/g, '');
        dom.rawOutput.textContent += clean;
        // Limit raw output size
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
