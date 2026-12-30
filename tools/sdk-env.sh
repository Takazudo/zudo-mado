# Source at repository root so the pinned project Node stays ahead of emsdk's.
sdk="$PWD/.build/sdk"
node_bin=$(dirname "$(command -v node)")
source "$sdk/emsdk/emsdk_env.sh"
export PATH="$node_bin:$sdk/cmake/bin:$sdk/arm/bin:$PATH"
export PICO_SDK_PATH="$sdk/pico" LIBDAISY_DIR="$sdk/seed"
