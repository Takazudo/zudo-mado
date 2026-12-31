// A single freestanding audio context needs errno without newlib's stdio state.
extern "C" int *__errno() {
  static int error;
  return &error;
}
