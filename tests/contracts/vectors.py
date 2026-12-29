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
