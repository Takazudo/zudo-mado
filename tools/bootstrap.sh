#!/usr/bin/env bash
# Linux x86_64. Run from the project root.
set -euo pipefail
[[ $(uname -sm) = "Linux x86_64" ]]
root="$PWD/.build/sdk"
mkdir -p "$root"
archive() {
  local path="$root/$1"
  if [[ ! -f "$path/$3" ]]; then
    mkdir -p "$path"
    curl --retry 4 --retry-all-errors -fsSL "$2" -o "$path.tar.gz"
    echo "$3  $path.tar.gz" | sha256sum --check
    tar -xzf "$path.tar.gz" --strip-components=1 -C "$path"
    touch "$path/$3"
  fi
}
checkout() {
  local path="$root/$1"
  if [[ ! -d "$path/.git" ]]; then
    git init -q "$path"
    git -C "$path" remote add origin "https://github.com/$2.git"
  fi
  if ! git -C "$path" rev-parse --verify HEAD >/dev/null 2>&1; then
    git -C "$path" fetch --depth=1 origin "$3"
    git -C "$path" checkout --detach FETCH_HEAD
  fi
  [[ $(git -C "$path" rev-parse HEAD) == "$3" ]]
  if [[ "$1" != emsdk ]]; then
    git -C "$path" submodule update --init --recursive --depth 1 --jobs 4
  fi
}
archive cmake https://github.com/Kitware/CMake/releases/download/v4.2.3/cmake-4.2.3-linux-x86_64.tar.gz 5bb505d5e0cca0480a330f7f27ccf52c2b8b5214c5bba97df08899f5ef650c23
archive arm https://github.com/xpack-dev-tools/arm-none-eabi-gcc-xpack/releases/download/v15.2.1-1.1/xpack-arm-none-eabi-gcc-15.2.1-1.1-linux-x64.tar.gz da6a49ad4003944b823c6c93702a8787c922ab34bd7e918ec0eaf6933a9b1ff6
checkout pico raspberrypi/pico-sdk 079c6f39023649b154152db30f1d781e884879bc
checkout seed electro-smith/libDaisy d74d16d43e4b3079725552ea9bbabc0114292ce7
checkout emsdk emscripten-core/emsdk 5ae2b4675db7bf3f066f9b2c74f6e45837e2c0dd
"$root/emsdk/emsdk" install 7.0.5
"$root/emsdk/emsdk" activate 7.0.5
source tools/sdk-env.sh
cmake --version
arm-none-eabi-g++ --version
emcc --version
node --version
