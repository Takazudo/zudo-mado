import hashlib, struct, json
from pathlib import Path
load = lambda name: json.loads(Path('contracts/'+name+'.json').read_text())
program = load('example')
ops = {item['name']:item['opcode'] for item in load('operators')}
metadata = json.dumps(program['meta'], sort_keys=True, ensure_ascii=False, separators=(',',':')).encode()
data = struct.pack('<4sHHI', b'MADO',1,len(program['nodes']),len(metadata))+metadata
for node in program['nodes']:
    edges = b''.join(bytes([i['node'],i['port']]) for i in node['inputs'])
    data += struct.pack('<BBf',ops[node['op']],node['mode'],node['value'])+edges.ljust(10,b'\xff')
assert (data+hashlib.sha256(data).digest()).hex()==load('vectors')[0]['hex']
print('Python to ZM1 golden bytes matched')

# Independently check the language-neutral roles against the v1 opcode numbers.
records = load('operators')
used = {1, 6, 7, 9, 10, 12, 28, 29, 30, 31, 32, 34, 46}
assert [r['opcode'] for r in records] == list(range(1, 53))
assert {r['opcode'] for r in records if r['valueRole'] != 'zero'} == used
assert {r['opcode']: r['valueModes'] for r in records if 'valueModes' in r} == {
    7: ['note', 'cc', 'bend', 'pressure'], 46: ['cc']
}
for i in range(len(program['nodes'])):
    start = 12 + len(metadata) + 16 * i
    if data[start] not in used:
        assert data[start+2:start+6] == bytes(4)
