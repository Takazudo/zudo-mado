"""Optional offline Cortex-M7 trace runner: unicorn 2.1.4, pyelftools 0.32."""
import struct
import sys
from elftools.elf.elffile import ELFFile
from unicorn import UC_HOOK_BLOCK, UC_HOOK_CODE, Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS
from unicorn.arm_const import (
    UC_CPU_ARM_CORTEX_M7, UC_ARM_REG_C1_C0_2, UC_ARM_REG_FPEXC,
    UC_ARM_REG_SP, UC_ARM_REG_LR, UC_ARM_REG_R0, UC_ARM_REG_PC
)

cpu = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
cpu.ctl_set_cpu_model(UC_CPU_ARM_CORTEX_M7)
cpu.mem_map(0, 0x800000)
cpu.reg_write(UC_ARM_REG_C1_C0_2, 0xf << 20)
cpu.reg_write(UC_ARM_REG_FPEXC, 1 << 30)
cpu.reg_write(UC_ARM_REG_SP, 0x7ff000)
with open(sys.argv[1], "rb") as file:
    elf = ELFFile(file)
    symbols = {s.name: s["st_value"] for s in elf.get_section_by_name(".symtab").iter_symbols()}
    for seg in elf.iter_segments():
        if seg["p_type"] == "PT_LOAD":
            cpu.mem_write(seg["p_vaddr"], seg.data())


def call(function, arg=0):
    cpu.reg_write(UC_ARM_REG_LR, 0x7ff801)
    cpu.reg_write(UC_ARM_REG_R0, arg)
    cpu.emu_start(symbols[function] | 1, 0x7ff800, count=50000000)
    if cpu.reg_read(UC_ARM_REG_PC) != 0x7ff800:
        raise RuntimeError("instruction cap")
    return cpu.reg_read(UC_ARM_REG_R0)


# Count Thumb instructions in translated blocks, including predicated slots.
# This is an instruction budget check, not a cycle-accurate hardware model.
sizes = {}
profile = "--profile" in sys.argv
counts = []


def count_block(cpu, pc, size, _):
    global instructions
    key = (pc, size)
    if key not in sizes:
        code = cpu.mem_read(pc, size)
        i = n = 0
        while i < size:
            i += 4 if code[i + 1] >= 0xe8 else 2
            n += 1
        sizes[key] = n
    instructions += sizes[key]


def count_code(cpu, pc, size, _):
    global executed
    executed += 1


# Unicorn instruments blocks when translating them. Register before even
# zm_address, because load and audio reuse e.g. the same memcpy code.
instructions = executed = 0
crosscheck = "--crosscheck" in sys.argv
if profile:
    cpu.hook_add(UC_HOOK_BLOCK, count_block)
if crosscheck:
    selected = int(sys.argv[sys.argv.index("--crosscheck") + 1])
source = sys.stdin.buffer
dest = sys.stdout.buffer
size, = struct.unpack("<I", source.read(4))
program, meta, block, result, usage = [call("zm_address", k) for k in range(5)]
cpu.mem_write(meta, source.read(400))
cpu.mem_write(program, source.read(size))
if call("zm_load", size):
    raise RuntimeError("load failed")
dest.write(cpu.mem_read(meta, 400))
dest.write(cpu.mem_read(usage, 16))
while data := source.read(1136):
    if len(data) != 1136:
        raise RuntimeError("short input")
    cpu.mem_write(block, data)
    if crosscheck and len(counts) == selected:
        # This independent run counts individual instructions only for
        # the peak slice. Discard every translation created in the warmup.
        cpu.hook_add(UC_HOOK_CODE, count_code)
        cpu.ctl_flush_tb()
    instructions = executed = 0
    if status := call("zm_step"):
        # Only a completed audio callback can report a recoverable QUEUE.
        if ("--trace-queue" not in sys.argv or status != 15 or
                struct.unpack("<I", cpu.mem_read(result + 612, 4))[0] != status):
            sys.exit(status)
    counts.append(executed if crosscheck else instructions)
    if crosscheck and len(counts) == selected + 1:
        break
    output = cpu.mem_read(result, 632)
    dest.write(output)
    if output[608]:
        dest.write(cpu.mem_read(call("zm_front"), 4096))
if profile or crosscheck:
    print(*counts, file=sys.stderr)
