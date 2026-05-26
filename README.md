# EPS Sensor Dashboard — OBC Reader

A real-time, low-overhead space tech monitoring dashboard for EPS (Electrical Power System) sensors using an STM32 Nucleo-144 F429ZI. This project consists of two parts:
1. **STM32 Firmware (`obc_read_eps.ino`)**: Reads sensor data over I2C and transmits it via a highly optimized binary protocol over Serial.
2. **Web Dashboard (`dashboard/`)**: A modern, browser-based UI using the Web Serial API to parse, display, and chart the telemetry data in real-time.

![EPS Dashboard](https://github.com/user-attachments/assets/dashboard-preview.png) *(Note: Replace with actual screenshot)*

## 🚀 Features

- **High-Performance Binary Protocol**: Transmits all sensor data in a compact 55-byte binary frame, reducing serial bandwidth by 11x compared to text output. Zero float math is performed on the MCU.
- **Zero-Install Web UI**: Runs entirely in the browser using the Web Serial API (Chrome/Edge/Opera). No Python, Node.js, or local servers required (except for local development).
- **Real-Time Visualization**: 
  - Live data cards for INA226 (6 channels), TMP102 (2 channels), and ADM1177 (4 channels).
  - Time-series charts (Chart.js) keeping the last 100 data points.
- **Monitor Mode**: A dense, single-viewport layout to see all data and charts simultaneously without scrolling.
- **Demo Mode**: Built-in mock data generator for testing the UI without hardware attached.

## 📡 Hardware & Sensors

- **MCU**: STM32 Nucleo-144 F429ZI (Configured for Serial on PD8/PD9 at 115200 baud)
- **I2C Bus**: PF0 (SDA), PF1 (SCL)
- **Sensors**:
  - **6× INA226**: Power monitors (Bus Voltage, Shunt Voltage, Current)
  - **2× TMP102**: Digital temperature sensors
  - **4× ADM1177**: Hot Swap Controllers / Power Monitors

## 📦 Binary Protocol Specification

To save MCU cycles and UART bandwidth (crucial for space applications), the board sends raw I2C register values. All conversions to engineering units (Volts, Amps, Celsius) are offloaded to the PC/Browser.

**Frame Format (55 Bytes Total)**
- **Header**: `[0xAA] [0x55]` (2 bytes)
- **INA226**: 6 channels × (Bus: int16, Shunt: int16, Current: int16) (36 bytes, Little Endian)
- **TMP102**: 2 channels × (Temp: uint16) (4 bytes, Little Endian)
- **ADM1177**: 4 channels × 3 raw bytes (12 bytes)
- **Footer/CRC**: `[CRC-8]` (1 byte, XOR of the 52 payload bytes)

*Update Rate*: ~3.3 Hz (300ms loop delay).

## 🛠️ Usage Instructions

### 1. Flashing the STM32
1. Open `obc_read_eps.ino` in the Arduino IDE (with STM32 core installed).
2. Select your Nucleo F429ZI board.
3. Compile and upload. The board will immediately start broadcasting binary frames on `Serial` (PD8/PD9) at 115200 baud.

### 2. Running the Dashboard
Because the Web Serial API requires a secure context (or localhost), you must serve the files using a local web server.

1. Navigate to the `dashboard` directory:
   ```bash
   cd dashboard
   ```
2. Start a local server (e.g., using `npx serve` or Python):
   ```bash
   npx serve . -l 3000
   # OR
   python -m http.server 3000
   ```
3. Open a supported browser (Chrome, Edge) and navigate to `http://localhost:3000`.
4. Click **Connect Serial** and select your Nucleo's COM port.
5. *(Optional)* Click **Demo Mode** to test the UI with simulated binary data.

## 💻 Dashboard Controls
- **Blink ON/OFF**: Toggles the CSS flash animation when values update.
- **Monitor**: Toggles a compact 2-column layout to fit everything on one screen.
- **Raw Toggle (`>_`)**: Opens a bottom drawer showing the raw hex dump of the incoming binary frames for debugging.

## 🏗️ Project Structure
```text
obc_read_eps/
├── obc_read_eps.ino      # STM32 Firmware (C++)
└── dashboard/            # Web UI
    ├── index.html        # Main layout structure
    ├── style.css         # Styling, themes, monitor mode
    └── app.js            # Web Serial, binary parser, Chart.js logic
```
