# Katalog Komponen Tinkercad Circuits (`data-did`)

Diambil langsung dari DOM panel komponen: `document.querySelectorAll('[data-did]')`.
Gunakan ID ini dengan `circuit_editor.data.addDevice(...)` atau `addCircuitFromJSON`.

---

## Dasar

| Komponen | did | Catatan |
|---|---|---|
| Resistor | 53184 | properti `259 resistance`, unit `ohm` |
| Capacitor | 57752 | non-polar |
| Polarized Capacitor | 57950 | elektrolit |
| Inductor | 58208 | |
| Diode | 58320 | 1N4007 dsb. |
| Zener Diode | 116655 | |
| LED | 58422 | |
| LED RGB | 58456 | |
| Slideswitch | 58458 | SPDT geser |
| Pushbutton | 144786 | |
| Potentiometer | 45547 | |
| Photoresistor | 116691 | LDR |
| Photodiode | 116732 | |
| Temperature Sensor [TMP36] | 112324 | 10 mV/°C, output analog |
| Tilt Sensor | 132486 | |
| PIR Sensor | 234203 | |
| Gas Sensor | 239306 | |
| Ultrasonic Distance Sensor | 219294 | |
| Soil Moisture Sensor | `sensorSoilMoisture` | id string |
| Flex Sensor | `sensorFlex` | id string |
| Force Sensor | `sensorForce` | id string |

> **Tidak ada NTC / thermistor.** Ini yang memaksa desain ThermalGuard pindah ke TMP36.

---

## Transistor

| Komponen | did |
|---|---|
| NPN Transistor (BJT) — 2N3904 | 58468 |
| PNP Transistor (BJT) — 2N3906 | 58571 |
| TIP120 (Darlington) | 138714 |
| nMOS Transistor | 58627 |
| pMOS Transistor | 59076 |
| Small Signal nMOS | 116838 |
| Small Signal pMOS | 116839 |

---

## Saklar & aktuator

| Komponen | did |
|---|---|
| Relay SPDT (5V) | 122167 |
| Relay DPDT | 122164 |
| DC Motor | 114158 |
| DC Motor with encoder | 153670 |
| Hobby Gearmotor | 330000 |
| Micro Servo | 142073 |
| Vibration Motor | 311892 |
| Piezo (buzzer) | 114067 |
| Light bulb | 116693 |

---

## Catu daya & instrumen

| Komponen | did |
|---|---|
| 9V Battery | 116841 |
| 1.5V Battery | 241925 |
| Coin Cell 3V Battery | 165360 |
| Power Supply | 111724 |
| Function Generator | 209278 |
| Multimeter | 116662 |
| Oscilloscope | 58630 |
| 5V Regulator [LM7805] | 212155 |
| 3.3V Regulator [LD1117V33] | 212156 |

---

## Breadboard

| Komponen | did |
|---|---|
| Breadboard (full) | 116648 |
| Breadboard Small (half) | 111211 |
| Breadboard Mini (quarter) | 116842 |

---

## IC logika & analog

| Komponen | did |
|---|---|
| 741 Operational Amplifier | 116692 |
| Dual comparator (LM393) | 286515 |
| Quad comparator (LM339) | 248005 |
| Timer 555 | 116689 |
| Dual Timer 556 | 202580 |
| Quad NAND (7400) | 116696 |
| Quad NOR (7402) | 116698 |
| Hex Inverter (7404) | 116701 |
| Quad AND (7408) | 116702 |
| Quad OR (7432) | 116721 |
| Quad XOR (7486) | 116727 |
| Dual J-K Flip-Flop (7473) | 116723 |
| Dual D Flip-Flop (7474) | 116725 |
| Inverting Schmitt Trigger (7414) | 116709 |
| 8-Bit Shift Register (74HC595) | 116695 |
| 4-Bit Adder (74HC283) | `ic74hc283` |
| 4-Bit Latch (74HC75) | `ic74hc75` |
| 8-port I2C expander (PCF8574) | `icPCF8574` |

---

## Display

| Komponen | did |
|---|---|
| LCD 16×2 | 113878 |
| 7 Segment Display | 129710 |
| 7-Segment Decoder (CD4511) | 121827 |
| NeoPixel | 215842 |
| NeoPixel Ring 12 / 16 / 24 | 202163 / 215830 / 215824 |

---

## Mikrokontroler

| Komponen | did |
|---|---|
| Arduino Uno R3 | 132521 |
| ATtiny | 116840 |
| micro:bit | `microbit` |
| micro:bit with Breakout | `microbitBreakout` |

---

## Catatan teknis

### Membaca properti device

```js
const m = window.circuit_editor.data.devices;
const arr = [];
m.forEach(d => arr.push(d));

arr.map(d => ({
  local_id: d.local_id,
  did: d.did(),                       // <- method
  props: Object.keys(d.properties),   // <- member map, bukan objek biasa
}));
```

`devices` adalah custom member-map. API yang ada: `forEach`, `keys`, `values`, `get`, `size()`.
**Tidak ada** `entries`, `toArray`, `toList`, `length`.

### Membaca posisi di breadboard

```js
const bb = dev.breadboard();   // <- method
bb.pos();                      // Coord (x, y)
bb.angle();
bb.flip();
```

### Membuat device baru

```js
const lib = circuit_editor.data.root.deviceLib;
const desc = lib.getPackagedDeviceDescription(112324);   // TMP36
const dev = circuit_editor.data.addDevice(desc, {});
```

`getPackagedDeviceDescription` melakukan lazy-load; memanggilnya untuk 60 device sekaligus
akan **timeout**. Ambil beberapa saja per pemanggilan.

### Mengatur properti

Schema properti bergantung device, contoh:

| Device | Properti |
|---|---|
| Resistor | `259: { name:'resistance', unit:'ohm', value, prefix }` |
| Function Generator | `2104` Frequency, `2105` Amplitude, `2106` DC Offset, `2107` Function |
| Oscilloscope | `285` Volt/div, `286` Time/div |
