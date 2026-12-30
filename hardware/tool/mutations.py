"""In-memory fault sweep for the independent v1 checks. No generator or board I/O."""
from copy import deepcopy

from assignments import (
    CLOCKS, CONTACTS, DMA, LANES, MACROS, verify_contacts, verify_io, verify_macros,
)


def reject(check, data, label):
    try:
        check(data)
    except AssertionError:
        return
    raise AssertionError(f'accepted changed assignment {label}')


# Use another valid field value, including for NC, inactive DMA and reserved functions.
# The comparison uses the unmodified assignment table throughout.
contacts = deepcopy(CONTACTS)
verify_contacts(contacts)
fields = list(next(iter(contacts.values())))
choices = {field: sorted({row[field] for row in contacts.values()}) for field in fields}
for key, row in contacts.items():
    for field, old in row.items():
        row[field] = next(value for value in choices[field] if value != old)
        reject(verify_contacts, contacts, (key, field))
        row[field] = old
    missing = contacts.copy()
    del missing[key]
    reject(verify_contacts, missing, ('missing', key))
verify_contacts(contacts)

# Exchange actual contact numbers while leaving each signal and its labels together.
# Skip electrically and logically indistinguishable duplicates, e.g. two GND pins.
swaps = 0
for ref in sorted({ref for ref, _ in contacts if ref.startswith(('J', 'P', 'X', 'SW'))}):
    keys = [key for key in contacts if key[0] == ref]
    for i, a in enumerate(keys):
        for b in keys[i+1:]:
            first, second = contacts[a], contacts[b]
            if all(first[f] == second[f] for f in fields if f != 'pin'):
                continue
            contacts[a], contacts[b] = dict(second, pin=a[1]), dict(first, pin=b[1])
            reject(verify_contacts, contacts, (a, b))
            contacts[a], contacts[b] = first, second
            swaps += 1
verify_contacts(contacts)

verify_macros(MACROS.copy())
for name, value in MACROS.items():
    reject(verify_macros, {**MACROS, name: value + 1}, name)
    missing = MACROS.copy()
    del missing[name]
    reject(verify_macros, missing, ('missing', name))
reject(verify_macros, {**MACROS, 'MADO_UNKNOWN': 1}, 'unexpected macro')

io = deepcopy(dict(dma=DMA, lanes=LANES, clocks=CLOCKS))
verify_io(io)
for label, triple in io['dma'].items():
    for i, old in enumerate(triple):
        triple[i] = next(other[i] for other in DMA.values() if other[i] != old)
        reject(verify_io, io, (label, i))
        triple[i] = old
for i, lane in enumerate(io['lanes']):
    for field, old in lane.items():
        lane[field] = next(other[field] for other in LANES if other[field] != old)
        reject(verify_io, io, (i, field))
        lane[field] = old
for name, old in io['clocks'].items():
    io['clocks'][name] = list(reversed(old)) if isinstance(old, list) else old + 1
    reject(verify_io, io, name)
    io['clocks'][name] = old
verify_io(io)
print(f'Rejected {len(fields)*len(contacts)} field mutations, {swaps} connector swaps, '
      f'{len(MACROS)} macro changes, {3*len(DMA)} DMA tuple changes and all lane/clock changes')
