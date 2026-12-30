"""Independent reference for the RP2350B / Seed exchange."""
from pathlib import Path
import struct, json, zlib


def make(kind):
    buf = bytearray(1024)
    sensor = kind == 2
    struct.pack_into('<2sBBIQIHHIHH', buf, 0, b'ZM', 1, kind, 7, 112, 3,
                     1 if sensor else 17, 2 if sensor else 0, 0 if sensor else 4, 0, 255)
    if sensor:
        for frame in range(16):
            struct.pack_into('<hhh', buf, 32 + 32 * frame, -510, 1000, 2000 if frame == 1 else 0)
        for index in range(2):
            struct.pack_into('<QBBhhH', buf, 544 + 16 * index, 113+index, 1+index, 2, 2000 if index == 0 else 0, 0, index)
    else:
        struct.pack_into('<HHH', buf, 32, 0xf800, 0x07e0, 0x001f)
    struct.pack_into('<I', buf, 1020, zlib.crc32(buf[:1020]))
    return buf.hex()


if __name__ == '__main__':
    Path('contracts/spi.json').write_text(json.dumps(dict(sensor=make(2), result=make(3)), indent=2)+'\n')
