#include "catalog.hpp"
#include "daisy_seed.h"
#include "hid/usb_host.h"
#include "sys/fatfs.h"
#include "transfer.hpp"
#include "usbh_msc.h"
using namespace daisy;
using namespace engine;
static_assert(MADO_BLOCK == 16 || MADO_BLOCK == 32);
static_assert(_FS_READONLY && !_USE_MKFS && !_FS_EXFAT);
static_assert(MADO_SEED_PLL2_RGE == 3 && MADO_SEED_PLL2_P == 2 &&
              MADO_SEED_HSE == HSE_VALUE);
static_assert(MADO_SEED_D_HOST_DM == 29 && MADO_SEED_D_HOST_DP == 30);
extern "C" USBH_HandleTypeDef hUsbHostHS;
extern "C" uint8_t __runtime_begin[], __runtime_end[];
namespace {
DaisySeed seedBoard;
GPIO relayPin, powerPin, faultN, vbus;
USBHostHandle host;
FatFSInterface fs;
SpiHandle spi;
Bank banks[8][2] __attribute__((section(".sdram_bss")));
Samples samples(banks);
Engine dsp(samples);
Transfer transfer(dsp, markerImage);
Endpoint endpoint(dsp, transfer);

struct Disk : Media {
  FIL file{};
  bool open(const char *path, uint32_t &size) override {
    if (f_open(&file, path, FA_READ) != FR_OK)
      return false;
    size = f_size(&file);
    return true;
  }
  bool read(uint32_t pos, void *dest, unsigned n) override {
    UINT count = 0;
    return f_lseek(&file, pos) == FR_OK && f_tell(&file) == pos &&
           f_read(&file, dest, n, &count) == FR_OK && count == n;
  }
  void close() override { f_close(&file); }
} disk;
bool tripped = false, powered = false;
void detach(void *) {
  samples.detach(disk);
  f_mount(nullptr, fs.GetUSBPath(), 0);
}
void storage() {
  if (tripped)
    return;
  if (!faultN.Read() || !vbus.Read()) {
    powerPin.Write(false);
    tripped = true;
    powered = false;
    detach(nullptr);
    return;
  }
  host.Process();
  if (!host.GetReady() || !host.IsActiveClass(USBH_MSC_CLASS))
    return;
  if (samples.status == Samples::Detached) {
    MSC_LUNTypeDef info{};
    if (USBH_MSC_GetLUNInfo(&hUsbHostHS, 0, &info) != USBH_OK ||
        info.capacity.block_size != 512) {
      samples.mount(false);
      return;
    }
    auto &volume = fs.GetUSBFileSystem();
    samples.mount(f_mount(&volume, fs.GetUSBPath(), 1) == FR_OK &&
                  volume.fs_type == FS_FAT32);
  }
  if (dsp.program)
    samples.service(disk, dsp.program->slots, dsp.program->metadata[6]);
}

struct Queue {
  Packet data[4];
  std::atomic<unsigned> head{0}, tail{0};
  bool push(const Packet &p) {
    unsigned h = head.load();
    if (h - tail.load() == 4)
      return false;
    data[h % 4] = p;
    head.store(h + 1);
    return true;
  }
  bool pop(Packet &p) {
    unsigned t = tail.load();
    if (t == head.load())
      return false;
    p = data[t % 4];
    tail.store(t + 1);
    return true;
  }
} incoming, outgoing;
Packet DMA_BUFFER_MEM_SECTION rx, tx;
uint32_t sequence = 0, wireEpoch = 0;
std::atomic<unsigned> overflow{0};
void arm();
void complete(void *, SpiHandle::Result status) {
  if (status != SpiHandle::Result::OK) {
    overflow.store(1);
    return;
  }
  if (!incoming.push(rx))
    overflow.store(1);
  arm();
}
void arm() {
  if (!outgoing.pop(tx))
    tx.start(9, sequence, wireEpoch);
  else
    wireEpoch = tx.get(16);
  tx.put(4, sequence++);
  tx.seal();
  if (spi.DmaTransmitAndReceive(tx.b, rx.b, sizeof rx.b, nullptr, complete,
                                nullptr) != SpiHandle::Result::OK)
    overflow.store(1);
}
void callback(AudioHandle::InputBuffer in, AudioHandle::OutputBuffer out,
              size_t count) {
  auto start = DWT->CYCCNT;
  for (unsigned ch = 0; ch < 2; ch++)
    memset(out[ch], 0, count * sizeof(float));
  if (count != MADO_BLOCK) {
    relayPin.Write(false);
    return;
  }
  for (unsigned base = 0; base < count; base += 16) {
    float input[16][2], output[16][2];
    for (unsigned i = 0; i < 16; i++)
      for (unsigned ch = 0; ch < 2; ch++)
        input[i][ch] = in[ch][base + i];
    Packet request, response;
    bool send = endpoint.slice(incoming.pop(request) ? &request : nullptr,
                               response, input, output);
    if ((send && !outgoing.push(response)) || overflow.exchange(0)) {
      ++dsp.stats.overruns;
      dsp.fault();
      relayPin.Write(false);
      return;
    }
    relayPin.Write(dsp.relay);
    for (unsigned i = 0; i < 16; i++)
      for (unsigned ch = 0; ch < 2; ch++)
        out[ch][base + i] = output[i][ch];
  }
  dsp.stats.profile(start, DWT->CYCCNT, SystemCoreClock / (48000 / MADO_BLOCK));
}
bool prepare() {
  seedBoard.Init(true);
  auto pin = DaisySeed::GetPin;
  relayPin.Init(pin(MADO_SEED_D_RELAY_ACTIVE), GPIO::Mode::OUTPUT);
  relayPin.Write(false);
  powerPin.Init(pin(MADO_SEED_D_HOST_ENABLE), GPIO::Mode::OUTPUT);
  powerPin.Write(false);
  faultN.Init(pin(MADO_SEED_D_HOST_FAULT_N), GPIO::Mode::INPUT);
  vbus.Init(pin(MADO_SEED_D_HOST_VBUS_SENSE), GPIO::Mode::INPUT);
  if (seedBoard.CheckBoardVersion() != DaisySeed::BoardVersion::DAISY_SEED_3)
    return false;
  using S = SaiHandle::Config;
  const auto &audio = seedBoard.AudioSaiHandle().GetConfig();
  if (audio.sr != S::SampleRate::SAI_48KHZ ||
      audio.bit_depth != S::BitDepth::SAI_24BIT ||
      audio.a_dir != S::Direction::TRANSMIT ||
      audio.b_dir != S::Direction::RECEIVE ||
      audio.periph != S::Peripheral::SAI_1)
    return false;
  seedBoard.SetAudioBlockSize(MADO_BLOCK);
  if (seedBoard.AudioBlockSize() != MADO_BLOCK ||
      seedBoard.AudioSampleRate() != 48000)
    return false;
  memset(__runtime_begin, 0,
         uintptr_t(__runtime_end) - uintptr_t(__runtime_begin));
  if (!dsp.boot(markerImage))
    return false;
  using C = SpiHandle::Config;
  C cfg;
  cfg.periph = C::Peripheral::SPI_1;
  cfg.mode = C::Mode::SLAVE;
  cfg.direction = C::Direction::TWO_LINES;
  cfg.nss = C::NSS::HARD_INPUT;
  cfg.pin_config = {pin(MADO_SEED_D_BRIDGE_SCK), pin(MADO_SEED_D_BRIDGE_MISO),
                    pin(MADO_SEED_D_BRIDGE_MOSI), pin(MADO_SEED_D_BRIDGE_CS_N)};
  if (spi.Init(cfg) != SpiHandle::Result::OK)
    return false;
  CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
  DWT->CYCCNT = 0;
  DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
  arm();
  return seedBoard.audio_handle.Start(callback) == AudioHandle::Result::OK;
}
} // namespace
extern "C" void mado_vbus(int on) {
  powered = on && !tripped && faultN.Read();
  powerPin.Write(powered);
}
int main() {
  if (!prepare())
    for (;;)
      __WFI();
  USBHostHandle::Config config;
  config.disconnect_callback = detach;
  config.error_callback = detach;
  if (fs.Init(FatFSInterface::Config::MEDIA_USB) != FatFSInterface::OK ||
      host.Init(config) != USBHostHandle::Result::OK ||
      host.RegisterClass(USBH_MSC_CLASS) != USBHostHandle::Result::OK ||
      !powered) {
    tripped = true;
    mado_vbus(0);
  }
  for (;;) {
    endpoint.service(HAL_GetTick());
    storage();
  }
}
