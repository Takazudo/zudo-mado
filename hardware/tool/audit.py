"""Direct package and communication checks independent of the JS generator."""
from collections import Counter
import csv
import json
import re
import sys
from fractions import Fraction as F
from pathlib import Path

if not __debug__:
    raise RuntimeError('I/O audit requires active assertions')
sys.dont_write_bytecode = True
from assignments import verify_contacts, verify_macros, verify_io

root = Path(sys.argv[1])
with (root / 'pins.tsv').open() as table:
    reader = csv.DictReader(table, delimiter='\t')
    assert len(reader.fieldnames) == len(set(reader.fieldnames)), 'duplicate TSV field'
    rows = list(reader)
pins = {(p['refdes'], p['pin']): p for p in rows}
assert len(pins) == len(rows)

def unique_keys(items):
    fields = dict(items)
    assert len(fields) == len(items), 'duplicate JSON key'
    return fields

io = json.loads((root / 'io.json').read_text(), object_pairs_hook=unique_keys)
assert set(io) == {'version', 'clocks', 'dma', 'lanes', 'openTerminals'}
assert type(io['version']) is int and io['version'] == 1
for part, n in [('U1', 80), ('U2', 80), ('U3', 40), ('U4', 20), ('U5', 20), ('U6', 40)]:
    expected = {str(i) for i in range(1, n + 1)}
    if part == 'U1':
        expected.add('EP')
    assert {k for r, k in pins if r == part} == expected, part
for p in rows:
    assert all(p.values())
    assert (p['net'] == '-') == (p['role'] == 'NC')

def check(ref, number, **fields):
    actual = pins[ref, str(number)]
    for key, value in fields.items():
        assert actual[key] == value, (ref, number, key, value, actual[key])

# Parse the exported definitions separately from both the TSV and its author.
macros = {}
for line in (root / 'pins.h').read_text().splitlines():
    if line == '#pragma once':
        continue
    match = re.fullmatch(r'#define (MADO_\w+) (0|[1-9][0-9]*)', line)
    assert match and match[1] not in macros, line
    macros[match[1]] = int(match[2])

def macro(name, value):
    assert macros.get(name) == value, (name, value, macros.get(name))

# Seed3 tables 1–3, followed by the independent project assignment on D11–14.
for d, label, role in [(11, 'HOST_ENABLE', 'out'), (12, 'HOST_FAULT_N', 'in'),
                       (13, 'RELAY_ACTIVE', 'out'), (14, 'HOST_VBUS_SENSE', 'in')]:
    check('U3', d+1, part='Daisy-Seed3', role=role, net=label, firmware=label,
          domain='SEED3V3D', mcu='STM32H750', af='GPIO')
    macro('MADO_SEED_D_' + label, d)

# GCT USB4105 has duplicated contacts for both plug orientations. JPD is power only.
for side in ['A', 'B']:
    for n in ['4', '9']:
        for ref, rail in [('JDATA', 'DATA_VBUS'), ('JPD', 'PD_VBUS')]:
            check(ref, side+n, part='USB4105', name='VBUS', net=rail, domain=rail, role='contact')
    for n, line in [('6', 'DP'), ('7', 'DM')]:
        check('JDATA', side+n, part='USB4105', name=line, net='DATA_'+line,
              domain='DATA_USB', role='contact', mcu='RP2350B')
        check('JPD', side+n, part='USB4105', name=line, net='-', role='NC', domain='PD_USB')
for n in [23, 24, 25, 32, 33]:
    check('U6', n, name='VBUS_IN' if n < 26 else 'VBUS', net='PD_VBUS', domain='PD_VBUS')
check('JHOST', 1, net='VBUS_HOST', domain='SWITCHED5V')
for ref, line in [('RUSB0', 'DP'), ('RUSB1', 'DM')]:
    check(ref, 1, part='RC0805FR-0727RL', name='device', net='RP_USB_'+line, domain='USB3V3')
    check(ref, 2, part='RC0805FR-0727RL', name='connector', net='DATA_'+line, domain='DATA_USB')

# RP2350 release 9 tables 1674 through 1679 in package order.
rp = """4 5 6 7 IOVDD 8 9 10 11 DVDD 12 13 14 15 IOVDD 16 17 18 19 20
21 22 23 IOVDD 24 25 26 27 IOVDD XIN XOUT DVDD SWCLK SWDIO RUN 28 29 30 31 32
IOVDD 33 34 35 36 37 38 39 40 IOVDD DVDD 41 42 43 44 45 46 47 ADC_AVDD IOVDD
VREG_AVDD VREG_PGND VREG_LX VREG_VIN VREG_FB USB_DM USB_DP USB_OTP_VDD QSPI_IOVDD
QSPI_SD3 QSPI_SCLK QSPI_SD0 QSPI_SD2 QSPI_SD1 QSPI_SS IOVDD 0 1 2 3""".split()
assert len(rp) == 80
for n, name in enumerate(rp, 1):
    check('U1', n, name='GPIO'+name if name.isdecimal() else name)
check('U1', 'EP', net='DGND')
for n, name in enumerate("""PB12 PC11 PC10 PC9 PC8 PD2 PC12 PG10 PG11 PB4 PB5 PB8 PB9 PB6 PB7
AC_IN_L AC_IN_R DAC_L DAC_R AGND 3V3A PC0 PA3 PB1 PA7 PA6 PC1 PC4 PA5 PA4 PA1 PA0
PD11 PG9 PA2 PB14 PB15 3V3D VIN DGND""".split(), 1):
    check('U3', n, name=name)
for rp_pin, seed_pin, signal, direction in [(77,10,'MISO','out'),(78,8,'CS_N','in'),
                                             (79,9,'SCK','in'),(80,11,'MOSI','in')]:
    label = 'BRIDGE_' + signal
    check('U1', rp_pin, net=label, role='in' if direction=='out' else 'out')
    check('U3', seed_pin, net=label, role=direction)
for pin, signal in [(36, 'DM'), (37, 'DP')]:
    check('U3', pin, net='HOST_'+signal, af='AF12_USB_HS_'+signal, firmware='HOST_'+signal)
    macro('MADO_SEED_D_HOST_'+signal, pin-7)
    check('JHOST', pin-34, net='HOST_'+signal)
    check('U1', pin+30, net='RP_USB_'+signal)
for port in ['IN','OUT']:
    jack = 'JMIDI_' + port
    check(jack,2,name='tip_DIN5',net='MIDI_'+port+'_5')
    check(jack,5,name='ring_DIN4',net='MIDI_'+port+'_4')
    check(jack,1,name='sleeve_DIN2',net='-' if port=='IN' else 'MIDI_OUT_2')
for n in [21,38]:
    check('U3', n, role='NC')
check('U6',39, net='DGND')
check('U6',40, net='PD_DRAIN')
for pin,net in [(35,'IO3V3'), (37,'DGND'), (38,'DGND'), (39,'DGND'), (40,'IO3V3'),
                (45,'IO3V3'), (49,'IO3V3'), (54,'DGND'), (61,'DGND')]:
    check('U2',pin,net=net)
for n, label in zip([57,56,62,63,68,67,55,36], 'SDOA SDOB SCLK CS_N CONVST BUSY SDI RESET_N'.split(), strict=True):
    check('U2',n,net='ADC_'+label)
for i, (positive, negative) in enumerate([(28,27),(73,74),(26,25),(75,76),(24,23),(77,78),
                                          (22,21),(79,80),(19,20),(2,1),(17,18),(4,3),
                                          (14,13),(7,8),(12,11),(9,10)]):
    lane = io['lanes'][i]
    letter = 'ABCDEFGHIJKLMNOP'[i]
    assert (lane['pin'],lane['minus'],lane['channel'],lane['bank'],lane['pair']) == (
        positive, negative, letter, 'AB'[i%2], i//2)
    check('U2', positive, net='CV_'+letter)
    check('U2', negative, net='AGND', role='analog-return')
assert len(io['lanes'])==16

# In each millisecond service three 1024-byte exchanges including one idle
# serial cycle per 16-bit word. Require nominal headroom beyond CS timing.
c=io['clocks']
assert c['sys']==c['peri']==c['xosc']*108//6//2==108000000
assert c['usb']==48000000
assert c['sample']==48000 and c['frames']==16 and c['exchangeBytes']==1024
assert c['spiWord']==16 and c['spiMode']==0
# DS12556 tables 38/135, pinned HAL RCC_PLL2VCIRANGE_3 (8–16 MHz).
pll_in = F(c['seedHse'], c['seedPll2M'])
assert c['seedPll2Rge'] == 3 and 8000000 <= pll_in <= 16000000, 'PLL2 input range'
assert c['seedHse'] == 16000000 and c['seedPll2M'] == 1
assert c['seedPll2N'] == 12 and c['seedPll2Fracn'] == 4096
vco = pll_in * (c['seedPll2N'] + F(c['seedPll2Fracn'], 8192))
assert vco == 200000000
assert vco / c['seedPll2P'] == c['seedSpiKernel'] == 100000000
assert vco / c['seedPll2Q'] == 100000000 and vco / c['seedPll2R'] == 200000000
for key, value in [('M', 1), ('RGE', 3), ('N', 12), ('FRACN', 4096), ('P', 2), ('Q', 2), ('R', 1)]:
    macro('MADO_SEED_PLL2_' + key, value)
macro('MADO_SEED_HSE', 16000000)
macro('MADO_SEED_SPI_KERNEL', 100000000)
assert c['spiDiv']==4 and F(c['peri'],c['spiDiv'])==27000000
assert c['peri']//1000 > 3*(512*17*c['spiDiv']+F(c['csLeadNs']+c['csHoldNs'],10**9)*c['peri'])
assert F(c['peri'],16*c['uartDiv'])==31250
assert c['adcLines']==2 and c['adcBits']==16
assert 2*sum(c['pairCycles'])==c['sys']//48000
assert F(c['sys'],c['adcDiv'])==13500000
assert F(c['sys'],c['hubDiv'])==9000000
assert [io['dma'][k][2] for k in
        'ADC_RX ADC_TX PANEL_RGB PANEL_ROW BRIDGE_RX BRIDGE_TX STORE_RX STORE_TX'.split()]==[4,0,8,9,25,24,27,26]
verify_contacts(pins)
verify_macros(macros)
verify_io(io)
counts = Counter(p['net'] for p in rows if p['role'] != 'NC')
assert io['openTerminals'] == {
    p['net']: p['refdes'] + '.' + p['pin'] for p in rows if counts[p['net']] == 1
}
assert io['openTerminals']['HOST_ENABLE'] == 'U3.12'

print(f'Independent assignments matched {len(pins)} contacts and {len(macros)} macros')
print('Package enumeration and independent cycle budgets OK')
