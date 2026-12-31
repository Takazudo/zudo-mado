// Trusted, statically linked host example. No native code enters program.mado.
#include "core.hpp"
#include "parameters.hpp"

namespace local_monitor {
mado::Error start(const uint8_t *verified, size_t bytes,
                  const mado::Metadata &meta) {
  const auto status = mado::loadVerified(verified, bytes, meta);
  if (status != mado::OK)
    return status;
  return patch::set(patch::Param::p_level, .6f);
}
mado::Error process(const zm1_slice &in, mado::Block &out) {
  return mado::audio(in, out);
}
const uint16_t *update() { return mado::render() ? mado::front() : nullptr; }
} // namespace local_monitor
