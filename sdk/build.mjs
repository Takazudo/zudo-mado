import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
export const root = fileURLToPath(new URL("../", import.meta.url));
export function build(dir) {
  dir = resolve(dir);
  mkdirSync(dir, { recursive: true });
  const run = (file, ...args) =>
    execFileSync(file, args, { cwd: root, stdio: "inherit" });
  run("cmake", "-S", "packages/core", "-B", dir);
  run("cmake", "--build", dir, "--parallel", "2");
  const flags = [
    "-I" + dir,
    "-std=c++17",
    "-O2",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-ffp-contract=off",
    "-fno-rtti",
    "-fno-exceptions",
    ...["core", "control", "dsp", "visual", "midi", "bridge"].map(
      (s) => "packages/core/" + s + ".cpp",
    ),
  ];
  run(
    "em++",
    ...flags,
    "--no-entry",
    "-sSTANDALONE_WASM=1",
    "-sALLOW_MEMORY_GROWTH=0",
    "-sEXPORTED_FUNCTIONS=_zm_address,_zm_load,_zm_step,_zm_front,_zm_render,_zm_pcm,_zm_attach",
    "-o",
    dir + "/core.wasm",
  );
  run(
    "arm-none-eabi-g++",
    ...flags,
    "-mcpu=cortex-m7",
    "-mthumb",
    "-mfpu=fpv5-d16",
    "-mfloat-abi=hard",
    "-ffreestanding",
    "-nostdinc++",
    "-nostartfiles",
    "-nodefaultlibs",
    "-Wl,-e,zm_load",
    "-Wl,--no-undefined",
    "tests/parity/freestanding.cpp",
    "-Wl,--start-group",
    "-lm",
    "-lc",
    "-lgcc",
    "-Wl,--end-group",
    "-o",
    dir + "/m7.elf",
  );
  run("arm-none-eabi-size", dir + "/m7.elf");
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  build(process.argv[2] ?? ".build/zm1");
