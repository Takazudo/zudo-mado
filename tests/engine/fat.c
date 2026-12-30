// Sparse, memory-only FAT32 superfloppy. No path to any real storage.
#include "diskio.h"
#include "ff.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
_Static_assert(_FS_READONLY && !_USE_WRITE && !_USE_MKFS,
               "read-only FatFs required");
_Static_assert(sizeof(DWORD) == 4, "32-bit FAT fields");
static int detached = 0, bad = 0;
static void put16(BYTE *b, WORD v) {
  b[0] = v;
  b[1] = v >> 8;
}
static void put32(BYTE *b, DWORD v) {
  put16(b, v);
  put16(b + 2, v >> 16);
}
static void sector(BYTE *b, DWORD lba) {
  memset(b, 0, 512);
  if (lba == 0 && !bad) {
    b[0] = 0xeb;
    b[1] = 0x58;
    b[2] = 0x90;
    memcpy(b + 3, "MADO    ", 8);
    put16(b + 11, 512);
    b[13] = 1;
    put16(b + 14, 32);
    b[16] = 1;
    b[21] = 0xf8;
    put32(b + 32, 70000);
    put32(b + 36, 560);
    put32(b + 44, 2);
    put16(b + 48, 1);
    memcpy(b + 82, "FAT32   ", 8);
    put16(b + 510, 0xaa55);
  } else if (lba == 32) {
    for (unsigned i = 0; i < 6; i++)
      put32(b + 4 * i, 0x0fffffff);
  } else if (lba >= 592 && lba <= 594) {
    const char *entries[] = {"MADO       ", "SAMPLES    ", "MARKER  WAV"};
    memcpy(b, entries[lba - 592], 11);
    b[11] = lba == 594 ? 32 : 16;
    put16(b + 26, lba - 589);
    if (lba == 594)
      put32(b + 28, 4);
  } else if (lba == 595)
    memcpy(b, "RIFF", 4);
}
DSTATUS disk_initialize(BYTE d) {
  assert(!d);
  return detached ? STA_NOINIT : 0;
}
DSTATUS disk_status(BYTE d) { return disk_initialize(d); }
DRESULT disk_read(BYTE d, BYTE *b, DWORD lba, UINT count) {
  assert(!d && lba < 70000 && count <= 70000 - lba);
  if (detached)
    return RES_NOTRDY;
  for (unsigned i = 0; i < count; ++i)
    sector(b + 512 * i, lba + i);
  return RES_OK;
}
int main(void) {
  FATFS fs;
  FIL f;
  unsigned n;
  char data[4];
  bad = 1;
  assert(f_mount(&fs, "0:/", 1) == FR_NO_FILESYSTEM);
  bad = 0;
  for (int round = 0; round < 2; ++round) {
    assert(f_mount(&fs, "0:/", 1) == FR_OK && fs.fs_type == FS_FAT32);
    assert(f_open(&f, "/MADO/SAMPLES/marker.wav", FA_READ) == FR_OK);
    assert(f_read(&f, data, 4, &n) == FR_OK && n == 4 &&
           !memcmp(data, "RIFF", 4));
    assert(f_close(&f) == FR_OK);
    assert(f_open(&f, "/MADO/SAMPLES/absent.wav", FA_READ) == FR_NO_FILE);
    detached = 1;
    assert(f_mount(&fs, "0:/", 1) == FR_NOT_READY);
    assert(f_mount(NULL, "0:/", 0) == FR_OK);
    detached = 0;
  }
  puts("Pinned FatFs on isolated FAT32 sectors, detach and remount OK");
}
