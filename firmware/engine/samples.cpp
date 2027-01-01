#include "samples.hpp"
#include <string.h>
namespace engine {
static unsigned le16(const uint8_t *b) { return b[0] | unsigned(b[1]) << 8; }
static uint32_t le32(const uint8_t *b) { return le16(b) | (le16(b + 2) << 16); }
bool pathFor(const char *name, char (&path)[68]) {
  if (!name)
    return false;
  unsigned n = 0;
  while (n < 49 && name[n] && name[n] != '.') {
    char c = name[n++];
    if (!(('0' <= c && c <= '9') || ('a' <= c && c <= 'z') ||
          ('A' <= c && c <= 'Z') || c == '_' || c == '-'))
      return false;
  }
  if (!n || n > 48 || strcmp(name + n, ".wav"))
    return false;
  strcpy(path, "/MADO/SAMPLES/");
  strcat(path, name);
  return true;
}
bool Wave::parse(Media &m, uint32_t size) {
  *this = {};
  uint8_t b[16];
  if (size < 44 || size > 1024 * 1024 || !m.read(0, b, 12) ||
      memcmp(b, "RIFF", 4) || le32(b + 4) != size - 8 ||
      memcmp(b + 8, "WAVE", 4))
    return false;
  unsigned pos = 12;
  for (unsigned chunks = 0; pos < size; ++chunks) {
    if (chunks >= 64 || size - pos < 8 || !m.read(pos, b, 8))
      return false;
    pos += 8;
    auto n = le32(b + 4);
    if (n > size - pos || (n & 1 && n == size - pos))
      return false;
    if (!memcmp(b, "fmt ", 4)) {
      if (rate || n != 16 || !m.read(pos, b, 16) || le16(b) != 1 ||
          le16(b + 14) != 16)
        return false;
      channels = le16(b + 2);
      rate = le32(b + 4);
      if ((channels != 1 && channels != 2) ||
          (rate != 44100 && rate != 48000) || le16(b + 12) != channels * 2 ||
          le32(b + 8) != rate * channels * 2)
        return false;
    } else if (!memcmp(b, "data", 4)) {
      if (!rate || bytes || !n || n % (2 * channels) ||
          n > maxFrames * channels * 2)
        return false;
      offset = pos;
      bytes = n;
    }
    pos += n + (n & 1);
  }
  return bytes != 0;
}
void Samples::mount(bool fat32) {
  if (status != Detached)
    return;
  slot = 0;
  status = fat32 ? Loading : Unsupported;
}
void Samples::detach(Media &m) {
  generation.fetch_add(1, std::memory_order_release);
  if (reading) {
    m.close();
    reading = false;
    pages[slot][side].state = Free;
  }
  status = Detached;
}
void Samples::service(Media &m, const char *const names[], unsigned slots) {
  if (status != Loading)
    return;
  if (slot >= slots || slot >= 8) {
    status = Ready;
    return;
  }
  if (!reading) {
    char path[68];
    uint32_t size;
    for (side = 0; side < 2; ++side)
      if (pages[slot][side].state.load() == Free)
        break;
    if (side == 2)
      return;
    if (!pathFor(names[slot], path) || !m.open(path, size)) {
      ++errors;
      ++slot;
      return;
    }
    if (!wave.parse(m, size)) {
      m.close();
      ++errors;
      ++slot;
      return;
    }
    pages[slot][side].state = Filling;
    reading = true;
    filled = 0;
    return;
  }
  auto &page = pages[slot][side];
  auto &bank = banks[slot][side];
  unsigned n = wave.bytes - filled;
  if (n > 4096)
    n = 4096;
  bool ok = m.read(wave.offset + filled,
                   reinterpret_cast<uint8_t *>(bank.pcm) + filled, n);
  filled += n;
  if (ok && filled < wave.bytes)
    return;
  m.close();
  reading = false;
  if (ok) {
    page.generation = generation.load();
    page.view = {bank.pcm, wave.bytes / (wave.channels * 2), wave.rate,
                 wave.channels};
    page.state.store(Published, std::memory_order_release);
  } else {
    ++errors;
    page.state = Free;
  }
  ++slot;
}
void Samples::resetAudio() {
  // Only after K disconnects. The producer still owns any Filling page.
  for (auto &pair : pages)
    for (auto &p : pair)
      if (p.state == Playing)
        p.state = Published;
      else if (p.state == Retiring)
        p.state = Free;
}
void Samples::boundary(unsigned slots) {
  auto current = generation.load(std::memory_order_acquire);
  for (unsigned i = 0; i < 8; ++i) {
    Page *next = nullptr;
    bool occupied = false;
    for (auto &p : pages[i]) {
      auto s = p.state.load(std::memory_order_acquire);
      if (s == Retiring && !--p.fade) {
        p.state = Free;
        continue;
      }
      if (s == Published) {
        if (p.generation != current || i >= slots)
          p.state = Free;
        else
          next = &p;
      } else if (s == Playing || s == Retiring) {
        occupied = true;
        if (s == Playing && (p.generation != current)) {
          mado::attach(i, {});
          p.fade = 15;
          p.state = Retiring;
        }
      }
    }
    if (!occupied && next) {
      auto result = mado::attach(i, next->view);
      next->state = result == mado::OK ? Playing : Free;
    }
  }
}
} // namespace engine
