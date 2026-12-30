#pragma once
#include <stdint.h>
#define ZM1_RATE 48000
#define ZM1_QUANTUM 16
#define ZM1_MAX_BYTES 65536
#define ZM1_MAX_EVENTS 256
#define ZM1_DRAW_LIMIT 4096
#define ZM1_WIDTH 64
#define ZM1_HEIGHT 32
enum zm1_type { ZM_RISE=1, ZM_FALL, ZM_TURN, ZM_DOWN, ZM_UP, ZM_ON, ZM_OFF, ZM_CC, ZM_BEND, ZM_PRESSURE, ZM_TICK, ZM_START, ZM_CONTINUE, ZM_STOP, ZM_PANIC, ZM_POLY_PRESSURE, ZM_PROGRAM };
enum zm1_cap { ZM_CV=1, ZM_CODEC=2, ZM_MIDI_IN=4, ZM_MIDI_OUT=8, ZM_ASSET=16, ZM_RGB=32, ZM_ENCODERS=64, ZM_FFT=128 };
typedef struct { uint64_t sample; uint8_t type,channel; int16_t a,b; uint16_t ordinal; } zm1_event;
typedef struct { uint64_t first; int16_t mv[16][16]; float stereo[16][2]; } zm1_slice;
typedef struct { uint8_t opcode, mode, value_le[4], inputs[5][2]; } zm1_record;
