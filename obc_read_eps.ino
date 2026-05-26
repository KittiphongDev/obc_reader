// ==============================================================================
// FILE: eps_sensors.cpp
// DESCRIPTION: EPS Sensor Driver — INA226, TMP102, ADM1177 over I2C
// ==============================================================================

#include <Wire.h>
#include <stdint.h>

// ==============================================================================
// SECTION 1: BASE CLASS — Generic I2C Device
// ==============================================================================

class I2CDevice {
protected:
    TwoWire& wire;
    uint8_t  address;

public:
    I2CDevice(TwoWire& wireInstance, uint8_t addr)
        : wire(wireInstance), address(addr) {}

    // ---- Write ---------------------------------------------------------------

    void writeRegister16(uint8_t reg, uint16_t value) {
        wire.beginTransmission(address);
        wire.write(reg);
        wire.write((value >> 8) & 0xFF); // MSB
        wire.write( value       & 0xFF); // LSB
        wire.endTransmission();
    }

    void writeRegister8(uint8_t reg, uint8_t value) {
        wire.beginTransmission(address);
        wire.write(reg);
        wire.write(value);
        wire.endTransmission();
    }

    void writePointer(uint8_t reg) {
        wire.beginTransmission(address);
        wire.write(reg);
        wire.endTransmission();
    }

    // ---- Read ----------------------------------------------------------------

    uint16_t readRegister16(uint8_t reg) {
        wire.beginTransmission(address);
        wire.write(reg);
        wire.endTransmission(false);        // Repeated START
        wire.requestFrom(address, (uint8_t)2);
        if (wire.available() >= 2) {
            uint16_t value = (uint16_t)wire.read() << 8; // MSB
            value |= wire.read();                        // LSB
            return value;
        }
        return 0;
    }

    uint16_t readRegister16LE(uint8_t reg) {
        wire.beginTransmission(address);
        wire.write(reg);
        wire.endTransmission(false);
        wire.requestFrom(address, (uint8_t)2);
        if (wire.available() >= 2) {
            uint16_t value =  wire.read();               // LSB
            value |= (uint16_t)wire.read() << 8;        // MSB
            return value;
        }
        return 0;
    }

    uint8_t readRegister8(uint8_t reg) {
        wire.beginTransmission(address);
        wire.write(reg);
        wire.endTransmission(false);
        wire.requestFrom(address, (uint8_t)1);
        if (wire.available() >= 1) {
            return wire.read();
        }
        return 0;
    }

    uint8_t readBytes(uint8_t* buf, uint8_t len) {
        wire.requestFrom(address, len);
        uint8_t i = 0;
        while (wire.available() && i < len) {
            buf[i++] = wire.read();
        }
        return i;
    }
};

// ==============================================================================
// SECTION 2: DRIVERS — Per-device sensor logic
// ==============================================================================

// ------------------------------------------------------------------------------
// INA226 — Voltage / Current / Power Monitor
// ------------------------------------------------------------------------------
class INA226 : public I2CDevice {
public:
    INA226(TwoWire& wireInstance, uint8_t addr = 0x40)
        : I2CDevice(wireInstance, addr) {}

    bool begin() {
        // Default power-on config register value is 0x4127
        uint16_t config = readRegister16(REG_CONFIG);
        return (config != 0x0000 && config != 0xFFFF);
    }

    void calibrate(float rShunt_Ohms, float maxExpectedCurrent_Amps) {
        currentLSB = maxExpectedCurrent_Amps / 32768.0f;
        uint16_t calValue = (uint16_t)(0.00512f / (currentLSB * rShunt_Ohms));
        writeRegister16(REG_CALIBRATION, calValue);
    }

    // ---- Raw register reads (for binary protocol) ----------------------------
    uint16_t readBusVoltageRaw()   { return readRegister16(REG_BUS_VOLTAGE);   }
    int16_t  readShuntVoltageRaw() { return (int16_t)readRegister16(REG_SHUNT_VOLTAGE); }
    int16_t  readCurrentRaw()      { return (int16_t)readRegister16(REG_CURRENT); }

    // ---- Converted reads (for text/debug) ------------------------------------
    float getBusVoltage_V()    { return readBusVoltageRaw()   * 0.00125f;  }
    float getShuntVoltage_mV() { return readShuntVoltageRaw() * 0.0025f;   }
    float getCurrent_A()       { return (currentLSB == 0.0f) ? 0.0f : readCurrentRaw() * currentLSB; }

private:
    float currentLSB = 0.0f;

    const uint8_t REG_CONFIG        = 0x00;
    const uint8_t REG_SHUNT_VOLTAGE = 0x01;
    const uint8_t REG_BUS_VOLTAGE   = 0x02;
    const uint8_t REG_POWER         = 0x03;
    const uint8_t REG_CURRENT       = 0x04;
    const uint8_t REG_CALIBRATION   = 0x05;
};

// ------------------------------------------------------------------------------
// TMP102 — Digital Temperature Sensor
// ------------------------------------------------------------------------------
class TMP102 : public I2CDevice {
public:
    TMP102(TwoWire& wireInstance, uint8_t addr = 0x48)
        : I2CDevice(wireInstance, addr) {}

    // Raw register read (for binary protocol)
    uint16_t readTemperatureRaw() { return readRegister16(REG_TEMPERATURE); }

    // Converted read (for text/debug)
    float readTemperatureC() {
        int16_t temp = (int16_t)readTemperatureRaw() >> 4;
        return temp * 0.0625f;
    }

private:
    static const uint8_t REG_TEMPERATURE = 0x00;
};

// ------------------------------------------------------------------------------
// ADM1177 — Hot Swap Controller / Power Monitor
// ------------------------------------------------------------------------------
class ADM1177 : public I2CDevice {
public:
    ADM1177(TwoWire& wireInstance, float rSenseOhms, uint8_t addr = 0x2D)
        : I2CDevice(wireInstance, addr), rSense(rSenseOhms) {}

    void startConversion() {
        writePointer(CMD_V_CONT | CMD_I_CONT | CMD_VRANGE);
    }

    // Raw 3-byte read (for binary protocol — zero float math on MCU)
    bool readRawBytes(uint8_t* buf3) {
        return readBytes(buf3, 3) >= 3;
    }

    // Converted read (for text/debug)
    bool readData(uint16_t &voltage, uint16_t &current) {
        uint8_t buf[3] = {0};
        if (readBytes(buf, 3) < 3) return false;

        uint16_t vRaw = ((uint16_t)(buf[0] << 4)) | (buf[2] >> 4);
        uint16_t iRaw = ((uint16_t)(buf[1] << 4)) | (buf[2] & 0x0F);
        voltage = vRaw * (V_FULLSCALE    /  (ADM_RESOLUTION / 1000.0f));
        current = iRaw * (I_LSB_PER_OHM / ((ADM_RESOLUTION / 1000.0f) * rSense));

        return true;
    }

private:
    float rSense;
    static const uint8_t REG_CMD    = 0x00;
    static const uint8_t CMD_V_CONT = 0b00000001;
    static const uint8_t CMD_I_CONT = 0b00000100;
    static const uint8_t CMD_VRANGE = 0b0010000;

    const float V_FULLSCALE    = 6.65f;
    const float I_LSB_PER_OHM = 0.10584f;
    const float ADM_RESOLUTION = 4096.0f;
};

// ==============================================================================
// SECTION 3: HARDWARE CONFIG — Bus and sensor instantiation
// ==============================================================================

TwoWire EPS_SEN(PF0, PF1); // I2C bus for EPS sensors (SDA, SCL)

INA226 powerMonitors[] = {
    INA226(EPS_SEN, 0x40),
    INA226(EPS_SEN, 0x41),
    INA226(EPS_SEN, 0x42),
    INA226(EPS_SEN, 0x43),
    INA226(EPS_SEN, 0x47),
    INA226(EPS_SEN, 0x48),
};

TMP102 tempSensors[] = {
    TMP102(EPS_SEN, 0x4A),
    TMP102(EPS_SEN, 0x4B),
};

ADM1177 powerControllers[] = {
    ADM1177(EPS_SEN, 0.06f, 0x58),
    ADM1177(EPS_SEN, 0.06f, 0x59),
    ADM1177(EPS_SEN, 0.06f, 0x5A),
    ADM1177(EPS_SEN, 0.06f, 0x5B),
};

// ==============================================================================
// SECTION 4: BINARY PROTOCOL — Frame structure
// ==============================================================================
//
// Frame format (55 bytes total):
// ┌──────┬──────┬──────────────────────────────┬─────────┬────────────────┬─────┐
// │ 0xAA │ 0x55 │ INA226 raw regs (36 bytes)   │ TMP102  │ ADM1177 raw    │ CRC │
// │      │      │ 6×(bus:i16 shunt:i16 cur:i16) │ 2×u16   │ 4×3 bytes      │     │
// └──────┴──────┴──────────────────────────────┴─────────┴────────────────┴─────┘
//
// All multi-byte values are LITTLE-ENDIAN (native STM32).
// CRC = XOR of all payload bytes (offset 2..53).
// Text frame ~600 bytes → Binary 55 bytes (11× reduction).
//
// PC-side conversion formulas:
//   INA226 bus voltage:   raw × 0.00125    → V
//   INA226 shunt voltage: raw × 0.0025     → mV
//   INA226 current:       raw × 0.000125   → A  (currentLSB = 4.096/32768)
//   TMP102 temperature:   (int16(raw)>>4) × 0.0625 → °C
//   ADM1177 voltage:      vRaw × 1.6235... → mV  (6.65 / 4.096)
//   ADM1177 current:      iRaw × 0.4307... → mA  (0.10584 / (4.096 * rSense))
//     where vRaw = (buf[0]<<4)|(buf[2]>>4), iRaw = (buf[1]<<4)|(buf[2]&0x0F)
// ==============================================================================

struct __attribute__((packed)) EpsFrame {
    uint8_t  sync1;            // 0xAA
    uint8_t  sync2;            // 0x55
    int16_t  ina_bus[6];       // INA226 bus voltage raw registers
    int16_t  ina_shunt[6];     // INA226 shunt voltage raw registers
    int16_t  ina_current[6];   // INA226 current raw registers
    uint16_t tmp_raw[2];       // TMP102 temperature raw registers
    uint8_t  adm_raw[4][3];    // ADM1177 raw 3-byte I2C reads
    uint8_t  crc;              // XOR checksum of payload
};

static_assert(sizeof(EpsFrame) == 55, "EpsFrame must be 55 bytes");

// ==============================================================================
// SECTION 5: APPLICATION — Setup and main loop
// ==============================================================================

const float INA226_SHUNT_OHMS   = 0.02f;
const float INA226_MAX_AMPS     = 4.096f;
const int   INA226_COUNT        = 6;
const int   TMP102_COUNT        = 2;
const int   ADM1177_COUNT       = 4;

void setup() {
    Serial.setTx(PD8);
    Serial.setRx(PD9);
    Serial.begin(115200);

    EPS_SEN.begin();

    while (!Serial) { delay(10); }

    for (int i = 0; i < INA226_COUNT; i++) {
        if (!powerMonitors[i].begin()) {
            Serial.print("Failed to find INA226 at index ");
            Serial.println(i);
            while (1) { delay(100); }
        }
        powerMonitors[i].calibrate(INA226_SHUNT_OHMS, INA226_MAX_AMPS);
    }
    powerMonitors[INA226_COUNT - 1].calibrate(0.01, INA226_MAX_AMPS);
    powerMonitors[INA226_COUNT - 2].calibrate(0.01, INA226_MAX_AMPS);
    
    for (int i = 0; i < ADM1177_COUNT; i++) {
        powerControllers[i].startConversion();
    }

    Serial.println("All EPS Sensors initialized and calibrated.");
}

void loop() {
    EpsFrame frame;
    frame.sync1 = 0xAA;
    frame.sync2 = 0x55;

    // ---- INA226: raw register reads (no float math) ----
    for (int i = 0; i < INA226_COUNT; i++) {
        frame.ina_bus[i]     = powerMonitors[i].readBusVoltageRaw();
        frame.ina_shunt[i]   = powerMonitors[i].readShuntVoltageRaw();
        frame.ina_current[i] = powerMonitors[i].readCurrentRaw();
    }

    // ---- TMP102: raw register reads ----
    for (int i = 0; i < TMP102_COUNT; i++) {
        frame.tmp_raw[i] = tempSensors[i].readTemperatureRaw();
    }

    // ---- ADM1177: raw 3-byte I2C reads (no float math) ----
    for (int i = 0; i < ADM1177_COUNT; i++) {
        if (!powerControllers[i].readRawBytes(frame.adm_raw[i])) {
            memset(frame.adm_raw[i], 0, 3);
        }
    }

    // ---- CRC: XOR of payload bytes ----
    uint8_t crc = 0;
    const uint8_t* payload = (const uint8_t*)&frame + 2; // skip sync bytes
    for (int i = 0; i < (int)(sizeof(EpsFrame) - 3); i++) {
        crc ^= payload[i];
    }
    frame.crc = crc;

    // ---- Send binary frame (55 bytes, ~4.8ms at 115200 baud) ----
    Serial.write((const uint8_t*)&frame, sizeof(EpsFrame));

    delay(300);
}