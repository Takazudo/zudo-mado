#include "../loader/boot.hpp"
#include "pico/stdlib.h"
#include "service.hpp"
#include "tusb.h"
#include <string.h>
static const uint8_t device[] = {18,
                                 TUSB_DESC_DEVICE,
                                 0,
                                 2,
                                 TUSB_CLASS_MISC,
                                 MISC_SUBCLASS_COMMON,
                                 MISC_PROTOCOL_IAD,
                                 64,
                                 0,
                                 0,
                                 0,
                                 0,
                                 0,
                                 1,
                                 0,
                                 0,
                                 0,
                                 1};
static const uint8_t config[] = {
    TUD_CONFIG_DESCRIPTOR(1, 2, 0, TUD_CONFIG_DESC_LEN + TUD_CDC_DESC_LEN,
                          TUSB_DESC_CONFIG_ATT_SELF_POWERED, 0),
    TUD_CDC_DESCRIPTOR(0, 0, 0x81, 8, 2, 0x82, 64)};
extern "C" const uint8_t *tud_descriptor_device_cb() { return device; }
extern "C" const uint8_t *tud_descriptor_configuration_cb(uint8_t) {
  return config;
}
extern "C" const uint16_t *tud_descriptor_string_cb(uint8_t, uint16_t) {
  return nullptr;
}
static loader::Decoder decoder;
static bool attached;
void usbPoll() {
  bool vbus = gpio_get(MADO_RP_GPIO_DATA_VBUS_SENSE);
  if (vbus != attached) {
    attached = vbus;
    decoder.reset();
    if (vbus) {
      tud_init(0);
      tud_connect();
    } else {
      tud_disconnect();
      tud_deinit(0);
    }
  }
  if (!vbus)
    return;
  tud_task_ext(0, false);
  if (!tud_cdc_connected()) {
    decoder.reset();
    return;
  }
  for (unsigned i = 0;
       i < 64 && tud_cdc_available() && tud_cdc_write_available() >= 40; i++) {
    int state = decoder.byte(tud_cdc_read_char());
    if (state < 0)
      return;
    if (state == 1) {
      // No production identity or flash driver is commissioned in this build.
      const char body[] = "{\"code\":\"STATE\"}";
      uint8_t reply[20 + sizeof(body) - 1] = {'Z', 'M', 1, 16};
      memcpy(reply + 4, decoder.data + 4, 4);
      reply[12] = sizeof(body) - 1;
      memcpy(reply + 16, body, sizeof(body) - 1);
      uint32_t sum = controller::crc(reply, sizeof(reply) - 4);
      memcpy(reply + sizeof(reply) - 4, &sum, 4);
      tud_cdc_write(reply, sizeof(reply));
      tud_cdc_write_flush();
      decoder.reset();
    }
  }
}
