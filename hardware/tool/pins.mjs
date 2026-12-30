import { writeFileSync } from "node:fs";

export const clocks = {
  xosc: 12000000,
  sys: 108000000,
  peri: 108000000,
  usb: 48000000,
  seedHse: 16000000,
  seedPll2M: 1,
  seedPll2Rge: 3,
  seedPll2N: 12,
  seedPll2Fracn: 4096,
  seedPll2P: 2,
  seedPll2Q: 2,
  seedPll2R: 1,
  seedSpiKernel: 100000000,
  spiDiv: 4,
  spiWord: 16,
  spiMode: 0,
  csLeadNs: 100,
  csHoldNs: 100,
  exchangeBytes: 1024,
  frames: 16,
  sample: 48000,
  pairCycles: [281, 281, 281, 282],
  adcDiv: 8,
  adcBits: 16,
  adcLines: 2,
  adcReadDelayNs: 700,
  adcFullResetUs: 2,
  adcStartMs: 16,
  hubDiv: 12,
  midi: 31250,
  uartDiv: 216,
};
export const dma = {
  ADC_RX: [0, "PIO0_RX0", 4],
  ADC_TX: [1, "PIO0_TX0", 0],
  PANEL_RGB: [2, "PIO1_TX0", 8],
  PANEL_ROW: [3, "PIO1_TX1", 9],
  BRIDGE_RX: [4, "SPI0_RX", 25],
  BRIDGE_TX: [5, "SPI0_TX", 24],
  STORE_RX: [6, "SPI1_RX", 27],
  STORE_TX: [7, "SPI1_TX", 26],
};
const links = ["BRIDGE_MISO", "BRIDGE_CS_N", "BRIDGE_SCK", "BRIDGE_MOSI"];
const acquisition = [
  "ADC_SDOA",
  "ADC_SDOB",
  "ADC_SCLK",
  "ADC_CS_N",
  "ADC_CONVST",
  "ADC_BUSY",
  "ADC_SDI",
  "ADC_RESET_N",
];
const rgb = "R1 B1 G1 R2 B2 G2 A B C D CLK LAT OE_N".split(" ");
const controls = ["I_A", "I_B", "I_PUSH", "II_A", "II_B", "II_PUSH"];
const store = ["STORE_MISO", "STORE_CS_N", "STORE_SCK", "STORE_MOSI"];
const digital = "IO3V3",
  ref = "AGND",
  gnd = "DGND";
export const pins = [];
function put(refdes, part, source, mcu) {
  return (
    pin,
    name,
    role,
    net,
    domain = digital,
    af = "-",
    clock = "-",
    timer = "-",
    dma = "-",
    firmware = "-",
  ) => {
    pins.push({
      refdes,
      part,
      pin: String(pin),
      name,
      role,
      net: net ?? "-",
      domain,
      mcu,
      af,
      clock,
      timer,
      dma,
      firmware,
      source,
    });
  };
}
const rp = put("U1", "RP2350B", "rp", "RP2350B");
const gpioPads = [
  77, 78, 79, 80, 1, 2, 3, 4, 6, 7, 8, 9, 11, 12, 13, 14, 16, 17, 18, 19, 20,
  21, 22, 23, 25, 26, 27, 28, 36, 37, 38, 39, 40, 42, 43, 44, 45, 46, 47, 48,
  49, 52, 53, 54, 55, 56, 57, 58,
];
gpioPads.forEach((pin, i) => {
  const name = "GPIO" + i;
  function assign(label, role, af, clock, timer, dma) {
    rp(pin, name, role, label, digital, af, clock, timer, dma, label);
  }
  if (i < 4)
    assign(
      links[i],
      i === 0 ? "in" : "out",
      ["SPI0_RX", "SIO", "SPI0_SCK", "SPI0_TX"][i],
      "spi",
      "slice",
      ["BRIDGE_RX", "-", "-", "BRIDGE_TX"][i],
    );
  else if (i < 12)
    assign(
      acquisition[i - 4],
      [4, 5, 9].includes(i) ? "in" : "out",
      i === 11 ? "SIO" : "PIO0_SM0",
      "adc",
      "pair",
      i < 6 ? "ADC_RX" : i === 10 ? "ADC_TX" : "-",
    );
  else if (i < 25)
    assign(
      "LED_" + rgb[i - 12],
      "out",
      i < 18 || i === 22 ? "PIO1_SM0" : "PIO1_SM1",
      "hub",
      "scan",
      i < 18 || i === 22 ? "PANEL_RGB" : "PANEL_ROW",
    );
  else if (i === 25) assign("DATA_VBUS_SENSE", "in", "SIO", "sys", "-");
  else if (i < 32)
    assign("ENC_" + controls[i - 26], "in", "SIO", "sys", "TIMER0_ALARM1");
  else if (i < 34)
    assign(
      i === 32 ? "MIDI_TX" : "MIDI_RX",
      i === 32 ? "out" : "in",
      i === 32 ? "UART0_TX" : "UART0_RX",
      "midi",
      "UART0",
    );
  else if (i === 34) assign("LED_ENABLE", "out", "SIO", "sys", "-");
  else if (i >= 40 && i <= 43)
    assign(
      store[i - 40],
      i === 40 ? "in" : "out",
      ["SPI1_RX", "SIO", "SPI1_SCK", "SPI1_TX"][i - 40],
      "peri",
      "-",
      i === 40 ? "STORE_RX" : i === 43 ? "STORE_TX" : "-",
    );
  else rp(pin, name, "NC", null, digital, i >= 44 ? "ADC" + (i - 40) : "SIO");
});
for (const [name, nums, net, domain] of [
  ["IOVDD", [5, 15, 24, 29, 41, 50, 60, 76], digital],
  ["DVDD", [10, 32, 51], "CORE1V1"],
  ["ADC_AVDD", [59], "RP_ADC3V3"],
  ["VREG_AVDD", [61], "REG3V3"],
  ["VREG_PGND", [62], gnd],
  ["VREG_LX", [63], "REG_SW"],
  ["VREG_VIN", [64], digital],
  ["VREG_FB", [65], "CORE1V1"],
  ["USB_OTP_VDD", [68], "USB3V3"],
  ["QSPI_IOVDD", [69], digital],
  ["GND", ["EP"], gnd],
])
  for (const n of nums) rp(n, name, "rail", net, domain ?? net);
for (const [n, name, role, clock] of [
  [30, "XIN", "in", "xosc"],
  [31, "XOUT", "out", "xosc"],
  [33, "SWCLK", "in", "debug"],
  [34, "SWDIO", "io", "debug"],
  [35, "RUN", "in", "-"],
  [66, "USB_DM", "io", "usb"],
  [67, "USB_DP", "io", "usb"],
  ...["SD3", "SCLK", "SD0", "SD2", "SD1", "SS"].map((s, i) => [
    70 + i,
    "QSPI_" + s,
    s === "SS" || s === "SCLK" ? "out" : "io",
    "boot",
  ]),
])
  rp(
    n,
    name,
    role,
    "RP_" + name,
    clock === "usb" ? "USB3V3" : digital,
    "dedicated",
    clock,
  );

const adc = put("U2", "ADS8686SIPZA", "ti", "RP2350B");
export const lanes = [];
const a = [28, 26, 24, 22, 19, 17, 14, 12],
  b = [73, 75, 77, 79, 2, 4, 7, 9];
for (let i = 0; i < 16; i++) {
  const bank = i % 2 ? "B" : "A",
    pair = i >> 1,
    channel = String.fromCharCode(65 + i),
    pin = (i % 2 ? b : a)[pair];
  const minus = pin + ([2, 4, 12, 14, 22, 24, 26, 28].includes(pin) ? -1 : 1);
  const name = "AIN_" + pair + bank,
    net = "CV_" + channel;
  const header = 1 + Math.floor(i / 4),
    contact = (i % 4) * 2 + 1;
  lanes.push({
    channel,
    pair,
    bank,
    pin,
    minus,
    header,
    contact,
    returnPin: contact + 1,
  });
  adc(
    pin,
    name,
    "analog-in",
    net,
    "BIPOLAR10",
    bank,
    "sample",
    "pair",
    "ADC_RX",
    net,
  );
  adc(minus, name + "GND", "analog-return", ref, ref);
  const jack = put("J" + channel, "PJ301M-12", "jack", "-");
  jack(1, "sleeve", "return", ref, ref);
  jack(2, "normal", "NC", null, "BIPOLAR10");
  jack(3, "tip", "contact", "IN_" + channel, "BIPOLAR10");
  const tvs = put("D" + channel, "SMAJ12CA-HR", "tvs", "-");
  tvs(1, "line", "passive", "IN_" + channel, "BIPOLAR10");
  tvs(2, "return", "passive", ref, ref);
  const r = put("R" + channel, "RC0805FR-071KL", "res", "-");
  r(1, "input", "passive", "IN_" + channel, "BIPOLAR10");
  r(2, "limited", "passive", "PANEL_" + net, "BIPOLAR10");
  for (const [prefix, part, key, signal] of [
    ["P", "TSW-108-07-G-S", "header", "PANEL_" + net],
    ["X", "SSW-108-01-G-S", "socket", net],
  ]) {
    const port = put(prefix + header, part, key, "-");
    port(contact, net, "contact", signal, "BIPOLAR10");
    port(contact + 1, net + "_RETURN", "return", ref, ref);
  }
}
for (const [name, nums, net] of [
  ["AGND", [5, 16, 29, 72], ref],
  ["AVDD", [6, 15, 30, 71], "ADC5V"],
  ["REFCAP", [31], "REFCAP"],
  ["REFGND", [32], ref],
  ["REFIO", [33], "REFIO"],
  ["REFIO_GND", [34], ref],
  ["DVDD", [49], digital],
  ["DGND", [50], gnd],
  ["REGGNDD", [51], gnd],
  ["REGCAPD", [52], "REGCAPD"],
  ["REGGND", [69], ref],
  ["REGCAP", [70], "REGCAP"],
])
  for (const n of nums) adc(n, name, "rail", net, net);
for (const [n, name] of [
  [35, "REFSEL"],
  [37, "SEQEN"],
  [38, "HW_RNGSEL1"],
  [39, "HW_RNGSEL0"],
  [40, "SER_BYTE_PAR"],
  [61, "WR_BURST"],
  [64, "CHSEL0"],
  [65, "CHSEL1"],
  [66, "CHSEL2"],
])
  adc(n, name, "strap", [35, 40].includes(n) ? digital : gnd);
for (let i = 0; i <= 15; i++) {
  if ([10, 11, 12].includes(i)) continue;
  adc(
    i < 8 ? 41 + i : 45 + i,
    "DB" + i,
    "strap",
    i === 4 ? digital : gnd,
    digital,
    { 4: "SER1W", 5: "CRCEN", 9: "BYTESEL", 13: "OS0", 14: "OS1", 15: "OS2" }[
      i
    ],
  );
}
[57, 56, 62, 63, 68, 67, 55, 36].forEach((pin, i) =>
  adc(
    pin,
    ["DB12", "DB11", "SCLK_RD", "CS_N", "CONVST", "BUSY", "DB10", "RESET_N"][i],
    [0, 1, 5].includes(i) ? "out" : "in",
    acquisition[i],
    digital,
    acquisition[i].slice(4),
    "adc",
    "pair",
  ),
);

const seed = put("U3", "Daisy-Seed3", "seed", "STM32H750");
const ports =
  "PB12 PC11 PC10 PC9 PC8 PD2 PC12 PG10 PG11 PB4 PB5 PB8 PB9 PB6 PB7 PC0 PA3 PB1 PA7 PA6 PC1 PC4 PA5 PA4 PA1 PA0 PD11 PG9 PA2 PB14 PB15".split(
    " ",
  );
const alt =
  "USB_ID SDMMC1_D3 SDMMC1_D2 SDMMC1_D1 SDMMC1_D0 SDMMC1_CMD SDMMC1_CK SPI1_NSS SPI1_SCK SPI1_MISO SPI1_MOSI I2C1_SCL I2C1_SDA USART1_TX USART1_RX ADC0 ADC1 ADC2 ADC3 ADC4 ADC5 ADC6 DAC2 DAC1 SAI2_MCLK_B SAI2_SD_B SAI2_SD_A SAI2_FS_B SAI2_SCK_B USB_HS_DM USB_HS_DP".split(
    " ",
  );
ports.forEach((port, i) => {
  const n = i + 1 + (i >= 15 ? 6 : 0);
  const label = {
    7: links[1],
    8: links[2],
    9: links[0],
    10: links[3],
    11: "HOST_ENABLE",
    12: "HOST_FAULT_N",
    13: "RELAY_ACTIVE",
    14: "HOST_VBUS_SENSE",
    29: "HOST_DM",
    30: "HOST_DP",
  }[i];
  const role = !label
    ? "NC"
    : i >= 29
      ? "io"
      : [9, 11, 13].includes(i)
        ? "out"
        : "in";
  const af = !label
    ? alt[i]
    : i >= 29
      ? "AF12_" + alt[i]
      : i <= 10
        ? "AF5_" + alt[i]
        : "GPIO";
  seed(
    n,
    port,
    role,
    label,
    i >= 29 ? "SEED_USB" : "SEED3V3D",
    af,
    !label ? "-" : i >= 29 ? "usb" : i <= 10 ? "spi" : "sysSeed",
    i >= 7 && i <= 10 ? "slice" : "-",
    i === 9 ? "DMA2_Stream3" : i === 10 ? "DMA2_Stream2" : "-",
    label ?? "-",
  );
});
["AC_IN_L", "AC_IN_R", "DAC_L", "DAC_R", "AGND", "3V3A"].forEach((name, i) =>
  seed(
    16 + i,
    name,
    i < 2 ? "analog-in" : i < 4 ? "analog-out" : i === 4 ? "return" : "NC",
    i === 5 ? null : name,
    i === 5 ? "SEED3V3A" : i === 4 ? ref : "LINE",
    i < 4 ? "TAC5242" : "-",
    i < 4 ? "sample" : "-",
  ),
);
seed(38, "3V3D", "NC", null, "SEED3V3D");
seed(39, "VIN", "rail", "SEED5V", "SEED5V");
seed(40, "DGND", "rail", gnd, gnd);
const host = put("JHOST", "KUSBX-AS1N", "host", "STM32H750");
["VBUS_HOST", "HOST_DM", "HOST_DP", gnd].forEach((net, i) =>
  host(
    i + 1,
    net,
    "contact",
    net,
    i === 0 ? "SWITCHED5V" : i === 3 ? gnd : "SEED_USB",
  ),
);
for (const id of ["I", "II"]) {
  const enc = put("SW" + id, "EC11E15244G1", "encoder", "RP2350B");
  for (const [name, net] of Object.entries({
    A: "A",
    B: "B",
    C: null,
    D: "PUSH",
    E: null,
  }))
    enc(
      name,
      name,
      "contact",
      net ? "ENC_" + id + "_" + net : gnd,
      net ? digital : gnd,
    );
}
for (let k = 0; k < 2; k++) {
  const buffer = put("U" + (4 + k), "SN74AHCT245PW", "ahct", "RP2350B");
  buffer(1, "DIR", "strap", "PANEL5V", "PANEL5V");
  buffer(10, "GND", "rail", gnd, gnd);
  buffer(19, "OE_N", "in", "BUFFER_OE_N", "PANEL5V");
  buffer(20, "VCC", "rail", "PANEL5V", "PANEL5V");
  for (let i = 0; i < 8; i++) {
    const s = rgb[k * 8 + i];
    buffer(i + 2, "A" + (i + 1), "in", s ? "LED_" + s : gnd);
    buffer(
      18 - i,
      "B" + (i + 1),
      s ? "out" : "NC",
      s ? "HUB_" + s : null,
      "PANEL5V",
    );
  }
}
const panel = put("JLED", "Adafruit-5036", "panel", "RP2350B");
"R1 B1 G1 - R2 B2 G2 - A B C D CLK LAT OE_N -"
  .split(" ")
  .forEach((s, i) =>
    panel(
      i + 1,
      s === "-" ? "GND" : s,
      "contact",
      s === "-" ? gnd : "HUB_" + s,
      s === "-" ? gnd : "PANEL5V",
    ),
  );
for (const side of ["L", "R"]) {
  const out = put("JOUT_" + side, "PJ301M-12", "jack", "-");
  out(1, "sleeve", "return", ref, ref);
  out(2, "normal", "NC", null, "AUDIO_OUT");
  out(3, "tip", "contact", "OUT_" + side, "AUDIO_OUT");
}
for (const direction of ["IN", "OUT"]) {
  const jack = put("JMIDI_" + direction, "STX-3100-3C", "trs", "RP2350B");
  const domain = direction === "IN" ? "MIDI_ISOLATED" : "MIDI_DRIVE";
  for (const [contact, name, pin] of [
    [2, "tip", 5],
    [5, "ring", 4],
    [1, "sleeve", 2],
  ]) {
    const nc = pin === 2 && direction === "IN";
    jack(
      contact,
      name + "_DIN" + pin,
      nc ? "NC" : "contact",
      nc ? null : "MIDI_" + direction + "_" + pin,
      domain,
    );
  }
}
for (const port of ["PD", "DATA"]) {
  const c = put(
    "J" + port,
    "USB4105",
    "typec",
    port === "DATA" ? "RP2350B" : "-",
  );
  for (const side of ["A", "B"])
    for (const [pin, name] of Object.entries({
      1: "GND",
      4: "VBUS",
      5: side === "A" ? "CC1" : "CC2",
      6: "DP",
      7: "DM",
      8: "SBU",
      9: "VBUS",
      12: "GND",
    })) {
      const nc =
        name === "SBU" || (port === "PD" && ["DP", "DM"].includes(name));
      const net = name === "GND" ? gnd : port + "_" + name;
      c(
        side + pin,
        name,
        nc ? "NC" : "contact",
        nc ? null : net,
        name === "GND" ? gnd : name === "VBUS" ? port + "_VBUS" : port + "_USB",
      );
    }
}
const pd = put("U6", "TPS25730DREFR", "pd", "-");
"LDO_3V3 ADCIN1 ADCIN2 LDO_1V5 ADCIN3 CAP_MIS ADCIN4 I2Ct_SDA I2Ct_SCL DBG_ACC GND GND PLUG_FLIP GND DRAIN GND GND FAULT_IN SINK_EN PPHV PPHV PPHV VBUS_IN VBUS_IN VBUS_IN RESERVED RESERVED CC1 CC2 DRAIN GND VBUS VBUS GND GND RESERVED PLUG_EVENT VIN_3V3 GND DRAIN"
  .split(" ")
  .forEach((name, i) => {
    const n = i + 1;
    const unused = [10, 13, 37].includes(n);
    const ground = ["GND", "RESERVED", "I2Ct_SDA", "I2Ct_SCL"].includes(name);
    const net = ground
      ? gnd
      : name.startsWith("VBUS")
        ? "PD_VBUS"
        : "PD_" + name;
    const role = unused
      ? "NC"
      : name === "GND"
        ? "rail"
        : ground
          ? "strap"
          : name.startsWith("CC")
            ? "io"
            : [6, 19].includes(n)
              ? "open-drain"
              : name.startsWith("ADC") || n === 18
                ? "in"
                : "rail";
    pd(
      n,
      name,
      role,
      unused ? null : net,
      ground ? gnd : /VBUS|PPHV|DRAIN/.test(name) ? net : "PD_LOCAL",
    );
  });
for (const [index, s] of ["DP", "DM"].entries()) {
  const r = put("RUSB" + index, "RC0805FR-0727RL", "usbR", "RP2350B");
  r(1, "device", "passive", "RP_USB_" + s, "USB3V3");
  r(2, "connector", "passive", "DATA_" + s, "DATA_USB");
}
pins.sort(
  (x, y) =>
    x.refdes.localeCompare(y.refdes, "en") ||
    x.pin.localeCompare(y.pin, "en", { numeric: true }),
);
export function outputs() {
  const defines = ["#define MADO_IO_VERSION 1"];
  for (const p of pins) {
    if (p.firmware === "-") continue;
    const value =
      p.refdes === "U1"
        ? p.name.slice(4)
        : p.refdes === "U3"
          ? Number(p.pin) - (Number(p.pin) > 21 ? 7 : 1)
          : p.pin;
    const prefix = { U1: "RP_GPIO", U2: "ADC_PIN", U3: "SEED_D" }[p.refdes];
    defines.push("#define MADO_" + prefix + "_" + p.firmware + " " + value);
  }
  for (const [key, [channel]] of Object.entries(dma))
    defines.push("#define MADO_DMA_" + key + " " + channel);
  for (const [key, n] of Object.entries(clocks))
    if (Number.isInteger(n))
      defines.push(
        "#define MADO_" +
          key.replace(/[A-Z]/g, (s) => "_" + s).toUpperCase() +
          " " +
          n,
      );
  // A repeated label is still only intent. Flag known single-ended work for B.
  const groups = Map.groupBy(pins.filter((p) => p.role !== "NC"), (p) => p.net);
  const openTerminals = Object.fromEntries(
    [...groups].filter(([, group]) => group.length === 1)
      .map(([net, [p]]) => [net, p.refdes + "." + p.pin]),
  );
  return {
    "pins.tsv":
      [
        Object.keys(pins[0]).join("\t"),
        ...pins.map((p) => Object.values(p).join("\t")),
      ].join("\n") + "\n",
    "io.json":
      JSON.stringify({ version: 1, clocks, dma, lanes, openTerminals }, null, 2) + "\n",
    "pins.h": ["#pragma once", ...defines, ""].join("\n"),
  };
}
if (import.meta.main)
  for (const [name, text] of Object.entries(outputs()))
    writeFileSync("hardware/contracts/" + name, text);
