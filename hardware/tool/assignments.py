"""Hand-maintained MADO I/O v1 expectations. No author or export inputs.

Keep project choices here in interface order, cross-referenced to sources.json.
Physical pin identity, GPIO/D index and DMA request are different namespaces.
"""

import json
import re

RP = 'RP2350B'
SEED = 'STM32H750'
DG, AG, IO = 'DGND', 'AGND', 'IO3V3'
CV, LED = 'BIPOLAR10', 'PANEL5V'

# RP2350 release 9, peripheral DREQ table. Channel selection belongs to MADO.
DMA = {
    'ADC_RX': [0, 'PIO0_RX0', 4], 'ADC_TX': [1, 'PIO0_TX0', 0],
    'PANEL_RGB': [2, 'PIO1_TX0', 8], 'PANEL_ROW': [3, 'PIO1_TX1', 9],
    'BRIDGE_RX': [4, 'SPI0_RX', 25], 'BRIDGE_TX': [5, 'SPI0_TX', 24],
    'STORE_RX': [6, 'SPI1_RX', 27], 'STORE_TX': [7, 'SPI1_TX', 26],
}
CLOCKS = dict(
    xosc=12_000_000, sys=108_000_000, peri=108_000_000, usb=48_000_000,
    seedHse=16_000_000, seedPll2M=1, seedPll2Rge=3, seedPll2N=12,
    seedPll2Fracn=4096, seedPll2P=2, seedPll2Q=2, seedPll2R=1, seedSpiKernel=100_000_000,
    spiDiv=4, spiWord=16, spiMode=0, csLeadNs=100, csHoldNs=100, exchangeBytes=1024,
    frames=16, sample=48_000, pairCycles=[281, 281, 281, 282], adcDiv=8, adcBits=16,
    adcLines=2, adcReadDelayNs=700, adcFullResetUs=2, adcStartMs=16, hubDiv=12,
    midi=31_250, uartDiv=216,
)
MACROS = {'MADO_IO_VERSION': 1}
for name, value in CLOCKS.items():
    if isinstance(value, int):
        MACROS['MADO_' + re.sub(r'([A-Z])', r'_\1', name).upper()] = value
for name, (channel, request, dreq) in DMA.items():
    MACROS['MADO_DMA_' + name] = channel

CONTACTS = {}
LANES = []


def device(ref, part, source, mcu='-'):
    def pin(number, name, role, net, domain, af='-', clock='-', timer='-', dma='-', firmware='-'):
        key = (ref, str(number))
        assert key not in CONTACTS, key
        CONTACTS[key] = dict(
            refdes=ref, pin=str(number), part=part, name=name, role=role, net=net,
            domain=domain, mcu=mcu, af=af, clock=clock, timer=timer, dma=dma,
            firmware=firmware, source=source,
        )
    return pin


# RP2350B, physical QFN pin and GP number per release 9, tables 1674–1679.
rp = device('U1', RP, 'rp', RP)


def gpio(pad, gp, net, role, af, clock, timer='-', dma='-'):
    rp(pad, f'GPIO{gp}', role, net, IO, af, clock, timer, dma, net)
    MACROS['MADO_RP_GPIO_' + net] = gp


for pad, gp, bus, port, clock, timer in [
    (77, 0, 'BRIDGE', 'SPI0', 'spi', 'slice'),
    (49, 40, 'STORE', 'SPI1', 'peri', '-'),
]:
    cs = 78 if bus == 'BRIDGE' else 52
    gpio(pad, gp, bus+'_MISO', 'in', port+'_RX', clock, timer, bus+'_RX')
    gpio(cs, gp+1, bus+'_CS_N', 'out', 'SIO', clock, timer)
    gpio(cs+1, gp+2, bus+'_SCK', 'out', port+'_SCK', clock, timer)
    gpio(cs+2, gp+3, bus+'_MOSI', 'out', port+'_TX', clock, timer, bus+'_TX')

gpio(26, 25, 'DATA_VBUS_SENSE', 'in', 'SIO', 'sys')
gpio(40, 32, 'MIDI_TX', 'out', 'UART0_TX', 'midi', 'UART0')
gpio(42, 33, 'MIDI_RX', 'in', 'UART0_RX', 'midi', 'UART0')
gpio(43, 34, 'LED_ENABLE', 'out', 'SIO', 'sys')
for pad, gp in enumerate(range(35, 40), 44):
    rp(pad, f'GPIO{gp}', 'NC', '-', IO, 'SIO')
for pad, gp in enumerate(range(44, 48), 55):
    rp(pad, f'GPIO{gp}', 'NC', '-', IO, f'ADC{gp-40}')
for name, net, pads in [
    ('IOVDD', IO, [5, 15, 24, 29, 41, 50, 60, 76]), ('DVDD', 'CORE1V1', [10, 32, 51]),
    ('ADC_AVDD', 'RP_ADC3V3', [59]), ('VREG_AVDD', 'REG3V3', [61]), ('VREG_PGND', DG, [62]),
    ('VREG_LX', 'REG_SW', [63]), ('VREG_VIN', IO, [64]), ('VREG_FB', 'CORE1V1', [65]),
    ('USB_OTP_VDD', 'USB3V3', [68]), ('QSPI_IOVDD', IO, [69]), ('GND', DG, ['EP']),
]:
    for pad in pads:
        rp(pad, name, 'rail', net, net)
for pad, name, role, clock in [
    (30, 'XIN', 'in', 'xosc'), (31, 'XOUT', 'out', 'xosc'), (33, 'SWCLK', 'in', 'debug'),
    (34, 'SWDIO', 'io', 'debug'), (35, 'RUN', 'in', '-'), (66, 'USB_DM', 'io', 'usb'),
    (67, 'USB_DP', 'io', 'usb'), (70, 'QSPI_SD3', 'io', 'boot'), (71, 'QSPI_SCLK', 'out', 'boot'),
    (72, 'QSPI_SD0', 'io', 'boot'), (73, 'QSPI_SD2', 'io', 'boot'),
    (74, 'QSPI_SD1', 'io', 'boot'), (75, 'QSPI_SS', 'out', 'boot'),
]:
    rp(pad, name, role, 'RP_'+name, 'USB3V3' if clock == 'usb' else IO, 'dedicated', clock)

# ADS8686S, SBAS905C table 5-1. Each row binds the two endpoints and the RP resource.
adc = device('U2', 'ADS8686SIPZA', 'ti', RP)
for name, number, signal, pad, gp, direction, dma in [
    ('RESET_N', 36, 'RESET_N', 9, 11, 'out', '-'),
    ('DB10', 55, 'SDI', 8, 10, 'out', 'ADC_TX'),
    ('DB11', 56, 'SDOB', 2, 5, 'in', 'ADC_RX'),
    ('DB12', 57, 'SDOA', 1, 4, 'in', 'ADC_RX'),
    ('SCLK_RD', 62, 'SCLK', 3, 6, 'out', '-'),
    ('CS_N', 63, 'CS_N', 4, 7, 'out', '-'),
    ('BUSY', 67, 'BUSY', 7, 9, 'in', '-'),
    ('CONVST', 68, 'CONVST', 6, 8, 'out', '-'),
]:
    net = 'ADC_'+signal
    gpio(pad, gp, net, direction, 'SIO' if gp == 11 else 'PIO0_SM0', 'adc', 'pair', dma)
    adc(number, name, 'in' if direction == 'out' else 'out', net, IO, signal, 'adc', 'pair')
for name, net, pads in [
    (AG, AG, [5, 16, 29, 72]), ('AVDD', 'ADC5V', [6, 15, 30, 71]),
    ('REFCAP', 'REFCAP', [31]), ('REFGND', AG, [32]), ('REFIO', 'REFIO', [33]),
    ('REFIO_GND', AG, [34]), ('DVDD', IO, [49]), (DG, DG, [50]), ('REGGNDD', DG, [51]),
    ('REGCAPD', 'REGCAPD', [52]), ('REGGND', AG, [69]), ('REGCAP', 'REGCAP', [70]),
]:
    for pad in pads:
        adc(pad, name, 'rail', net, net)
for pad, name in [(35, 'REFSEL'), (37, 'SEQEN'), (38, 'HW_RNGSEL1'), (39, 'HW_RNGSEL0'),
                  (40, 'SER_BYTE_PAR'), (61, 'WR_BURST'), (64, 'CHSEL0'), (65, 'CHSEL1'), (66, 'CHSEL2')]:
    adc(pad, name, 'strap', IO if pad in (35, 40) else DG, IO)
for db, pad in enumerate([41, 42, 43, 44, 45, 46, 47, 48, 53, 54, None, None, None, 58, 59, 60]):
    if pad:
        af = {45: 'SER1W', 46: 'CRCEN', 54: 'BYTESEL', 58: 'OS0', 59: 'OS1', 60: 'OS2'}
        adc(pad, f'DB{db}', 'strap', IO if pad == 45 else DG, IO, af.get(pad, '-'))


def jack(ref, net, domain):
    contact = device(ref, 'PJ301M-12', 'jack')
    contact(1, 'sleeve', 'return', AG, AG)
    contact(2, 'normal', 'NC', '-', domain)
    contact(3, 'tip', 'contact', net, domain)


# Input bank, actual +/- pins, header, signal contact. Adjacent returns stay distinct.
for i, (channel, plus, minus, header, contact) in enumerate([
    ('A', 28, 27, 1, 1), ('B', 73, 74, 1, 3), ('C', 26, 25, 1, 5), ('D', 75, 76, 1, 7),
    ('E', 24, 23, 2, 1), ('F', 77, 78, 2, 3), ('G', 22, 21, 2, 5), ('H', 79, 80, 2, 7),
    ('I', 19, 20, 3, 1), ('J', 2, 1, 3, 3), ('K', 17, 18, 3, 5), ('L', 4, 3, 3, 7),
    ('M', 14, 13, 4, 1), ('N', 7, 8, 4, 3), ('O', 12, 11, 4, 5), ('P', 9, 10, 4, 7),
]):
    pair, bank = i//2, 'AB'[i%2]
    LANES.append(dict(channel=channel, pair=pair, bank=bank, pin=plus, minus=minus,
                      header=header, contact=contact, returnPin=contact+1))
    cv, raw = 'CV_'+channel, 'IN_'+channel
    adc(plus, f'AIN_{pair}{bank}', 'analog-in', cv, CV, bank, 'sample', 'pair', 'ADC_RX', cv)
    adc(minus, f'AIN_{pair}{bank}GND', 'analog-return', AG, AG)
    MACROS['MADO_ADC_PIN_'+cv] = plus
    jack('J'+channel, raw, CV)
    tvs = device('D'+channel, 'SMAJ12CA-HR', 'tvs')
    tvs(1, 'line', 'passive', raw, CV)
    tvs(2, 'return', 'passive', AG, AG)
    resistor = device('R'+channel, 'RC0805FR-071KL', 'res')
    resistor(1, 'input', 'passive', raw, CV)
    resistor(2, 'limited', 'passive', 'PANEL_'+cv, CV)
    for prefix, part, source, net in [('P', 'TSW-108-07-G-S', 'header', 'PANEL_'+cv),
                                      ('X', 'SSW-108-01-G-S', 'socket', cv)]:
        lead = device(prefix+str(header), part, source)
        lead(contact, cv, 'contact', net, CV)
        lead(contact+1, cv+'_RETURN', 'return', AG, AG)

# Seed3 v2.2.0 tables 1–3 and STM32 AF tables. Physical and D indices are explicit.
seed = device('U3', 'Daisy-Seed3', 'seed', SEED)
for pad, d, name, net, role, af, clock, dma in [
    (8, 7, 'PG10', 'BRIDGE_CS_N', 'in', 'AF5_SPI1_NSS', 'spi', '-'),
    (9, 8, 'PG11', 'BRIDGE_SCK', 'in', 'AF5_SPI1_SCK', 'spi', '-'),
    (10, 9, 'PB4', 'BRIDGE_MISO', 'out', 'AF5_SPI1_MISO', 'spi', 'DMA2_Stream3'),
    (11, 10, 'PB5', 'BRIDGE_MOSI', 'in', 'AF5_SPI1_MOSI', 'spi', 'DMA2_Stream2'),
    (12, 11, 'PB8', 'HOST_ENABLE', 'out', 'GPIO', 'sysSeed', '-'),
    (13, 12, 'PB9', 'HOST_FAULT_N', 'in', 'GPIO', 'sysSeed', '-'),
    (14, 13, 'PB6', 'RELAY_ACTIVE', 'out', 'GPIO', 'sysSeed', '-'),
    (15, 14, 'PB7', 'HOST_VBUS_SENSE', 'in', 'GPIO', 'sysSeed', '-'),
    (36, 29, 'PB14', 'HOST_DM', 'io', 'AF12_USB_HS_DM', 'usb', '-'),
    (37, 30, 'PB15', 'HOST_DP', 'io', 'AF12_USB_HS_DP', 'usb', '-'),
]:
    domain = 'SEED_USB' if clock == 'usb' else 'SEED3V3D'
    seed(pad, name, role, net, domain, af, clock, 'slice' if clock == 'spi' else '-', dma, net)
    MACROS['MADO_SEED_D_'+net] = d
for start, ports, functions in [
    (1, 'PB12 PC11 PC10 PC9 PC8 PD2 PC12',
     'USB_ID SDMMC1_D3 SDMMC1_D2 SDMMC1_D1 SDMMC1_D0 SDMMC1_CMD SDMMC1_CK'),
    (22, 'PC0 PA3 PB1 PA7 PA6 PC1 PC4 PA5 PA4', 'ADC0 ADC1 ADC2 ADC3 ADC4 ADC5 ADC6 DAC2 DAC1'),
    (31, 'PA1 PA0 PD11 PG9 PA2', 'SAI2_MCLK_B SAI2_SD_B SAI2_SD_A SAI2_FS_B SAI2_SCK_B'),
]:
    for pad, (port, af) in enumerate(zip(ports.split(), functions.split(), strict=True), start):
        seed(pad, port, 'NC', '-', 'SEED3V3D', af)
for i, side in enumerate('LR'):
    seed(16+i, 'AC_IN_'+side, 'analog-in', 'AC_IN_'+side, 'LINE', 'TAC5242', 'sample')
    seed(18+i, 'DAC_'+side, 'analog-out', 'DAC_'+side, 'LINE', 'TAC5242', 'sample')
    jack('JOUT_'+side, 'OUT_'+side, 'AUDIO_OUT')
seed(20, AG, 'return', AG, AG)
seed(21, '3V3A', 'NC', '-', 'SEED3V3A')
seed(38, '3V3D', 'NC', '-', 'SEED3V3D')
seed(39, 'VIN', 'rail', 'SEED5V', 'SEED5V')
seed(40, DG, 'rail', DG, DG)

# HUB75 header-first mapping. 5036 swaps G/B once. AHCT245 pins per TI table 5-1.
panel = device('JLED', 'Adafruit-5036', 'panel', RP)
for number in (4, 8, 16):
    panel(number, 'GND', 'contact', DG, DG)
for ref in ('U4', 'U5'):
    buf = device(ref, 'SN74AHCT245PW', 'ahct', RP)
    buf(1, 'DIR', 'strap', LED, LED)
    buf(10, 'GND', 'rail', DG, DG)
    buf(19, 'OE_N', 'in', 'BUFFER_OE_N', LED)
    buf(20, 'VCC', 'rail', LED, LED)
for channel in (6, 7, 8):
    buf = device('U5', 'SN74AHCT245PW', 'ahct', RP)
    buf(1+channel, f'A{channel}', 'in', DG, IO)
    buf(19-channel, f'B{channel}', 'NC', '-', LED)
for number, line, ref, channel, pad, gp, engine in [
    (1, 'R1', 'U4', 1, 11, 12, 0), (2, 'B1', 'U4', 2, 12, 13, 0),
    (3, 'G1', 'U4', 3, 13, 14, 0), (5, 'R2', 'U4', 4, 14, 15, 0),
    (6, 'B2', 'U4', 5, 16, 16, 0), (7, 'G2', 'U4', 6, 17, 17, 0),
    (9, 'A', 'U4', 7, 18, 18, 1), (10, 'B', 'U4', 8, 19, 19, 1),
    (11, 'C', 'U5', 1, 20, 20, 1), (12, 'D', 'U5', 2, 21, 21, 1),
    (13, 'CLK', 'U5', 3, 22, 22, 0), (14, 'LAT', 'U5', 4, 23, 23, 1),
    (15, 'OE_N', 'U5', 5, 25, 24, 1),
]:
    panel(number, line, 'contact', 'HUB_'+line, LED)
    buf = device(ref, 'SN74AHCT245PW', 'ahct', RP)
    buf(19-channel, f'B{channel}', 'out', 'HUB_'+line, LED)
    buf(1+channel, f'A{channel}', 'in', 'LED_'+line, IO)
    gpio(pad, gp, 'LED_'+line, 'out', f'PIO1_SM{engine}', 'hub', 'scan',
         'PANEL_ROW' if engine else 'PANEL_RGB')

for which, pads, gp in [('I', [27, 28, 36], 26), ('II', [37, 38, 39], 29)]:
    enc = device('SW'+which, 'EC11E15244G1', 'encoder', RP)
    for pin in 'CE':
        enc(pin, pin, 'contact', DG, DG)
    for i, (pin, suffix) in enumerate([('A', 'A'), ('B', 'B'), ('D', 'PUSH')]):
        label = f'ENC_{which}_{suffix}'
        enc(pin, pin, 'contact', label, IO)
        gpio(pads[i], gp+i, label, 'in', 'SIO', 'sys', 'TIMER0_ALARM1')
for direction, domain in [('IN', 'MIDI_ISOLATED'), ('OUT', 'MIDI_DRIVE')]:
    midi = device('JMIDI_'+direction, 'STX-3100-3C', 'trs', RP)
    midi(2, 'tip_DIN5', 'contact', f'MIDI_{direction}_5', domain)
    midi(5, 'ring_DIN4', 'contact', f'MIDI_{direction}_4', domain)
    if direction == 'OUT':
        midi(1, 'sleeve_DIN2', 'contact', 'MIDI_OUT_2', domain)
    else:
        midi(1, 'sleeve_DIN2', 'NC', '-', domain)

# USB4105 and KUSBX connector drawings. Keep CC1 and CC2 separate on each port.
host = device('JHOST', 'KUSBX-AS1N', 'host', SEED)
for n, net, domain in [(1, 'VBUS_HOST', 'SWITCHED5V'), (2, 'HOST_DM', 'SEED_USB'),
                       (3, 'HOST_DP', 'SEED_USB'), (4, DG, DG)]:
    host(n, net, 'contact', net, domain)
for port, owner in [('PD', '-'), ('DATA', RP)]:
    usb = device('J'+port, 'USB4105', 'typec', owner)
    rail, domain = port+'_VBUS', port+'_USB'
    for pin in ['A1', 'A12', 'B1', 'B12']:
        usb(pin, 'GND', 'contact', DG, DG)
    for pin in ['A4', 'A9', 'B4', 'B9']:
        usb(pin, 'VBUS', 'contact', rail, rail)
    for pin, cc in [('A5', 'CC1'), ('B5', 'CC2')]:
        usb(pin, cc, 'contact', port+'_'+cc, domain)
    for side in 'AB':
        usb(side+'8', 'SBU', 'NC', '-', domain)
        for pin, signal in [('6', 'DP'), ('7', 'DM')]:
            if port == 'DATA':
                usb(side+pin, signal, 'contact', 'DATA_'+signal, domain)
            else:
                usb(side+pin, signal, 'NC', '-', domain)
for ref, signal in [('RUSB0', 'DP'), ('RUSB1', 'DM')]:
    series = device(ref, 'RC0805FR-0727RL', 'usbR', RP)
    series(1, 'device', 'passive', 'RP_USB_'+signal, 'USB3V3')
    series(2, 'connector', 'passive', 'DATA_'+signal, 'DATA_USB')

# TPS25730D, SLVSGP9 table 5-1. Include both exposed pads.
pd = device('U6', 'TPS25730DREFR', 'pd')
for number in (11, 12, 14, 16, 17, 31, 34, 35, 39):
    pd(number, 'GND', 'rail', DG, DG)
for n in (26, 27, 36):
    pd(n, 'RESERVED', 'strap', DG, DG)
for n, name in [(8, 'I2Ct_SDA'), (9, 'I2Ct_SCL')]:
    pd(n, name, 'strap', DG, DG)
for n, name in [(10, 'DBG_ACC'), (13, 'PLUG_FLIP'), (37, 'PLUG_EVENT')]:
    pd(n, name, 'NC', '-', 'PD_LOCAL')
for name, net, pads in [('DRAIN', 'PD_DRAIN', [15, 30, 40]), ('PPHV', 'PD_PPHV', [20, 21, 22]),
                        ('VBUS_IN', 'PD_VBUS', [23, 24, 25]), ('VBUS', 'PD_VBUS', [32, 33])]:
    for pad in pads:
        pd(pad, name, 'rail', net, net)
for n, name, role in [
    (1, 'LDO_3V3', 'rail'), (2, 'ADCIN1', 'in'), (3, 'ADCIN2', 'in'),
    (4, 'LDO_1V5', 'rail'), (5, 'ADCIN3', 'in'), (6, 'CAP_MIS', 'open-drain'),
    (7, 'ADCIN4', 'in'), (18, 'FAULT_IN', 'in'), (19, 'SINK_EN', 'open-drain'),
    (28, 'CC1', 'io'), (29, 'CC2', 'io'), (38, 'VIN_3V3', 'rail'),
]:
    pd(n, name, role, 'PD_'+name, 'PD_LOCAL')


def verify_contacts(actual):
    assert actual.keys() == CONTACTS.keys(), ('terminal inventory', actual.keys() ^ CONTACTS.keys())
    for key, expected in CONTACTS.items():
        row = actual[key]
        if row != expected:
            assert row.keys() == expected.keys(), ('columns', key)
            for field, value in expected.items():
                assert row[field] == value, (*key, field, value, row[field])


def verify_macros(actual):
    assert actual.keys() == MACROS.keys(), ('macro inventory', actual.keys() ^ MACROS.keys())
    for key, value in MACROS.items():
        assert actual[key] == value, (key, value, actual[key])


def verify_io(io):
    # Reject JSON booleans and floats even where Python would compare them equal to integers.
    for field, expected in [('dma', DMA), ('lanes', LANES), ('clocks', CLOCKS)]:
        assert json.dumps(io[field], sort_keys=True) == json.dumps(expected, sort_keys=True), field
