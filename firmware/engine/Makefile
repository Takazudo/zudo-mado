TARGET = firmware
APP_TYPE = BOOT_QSPI
SYSTEM_FILES_DIR = $(LIBDAISY_DIR)/core
CPP_STANDARD = -std=gnu++17
K = ../../packages/core
CPP_SOURCES = seed.cpp samples.cpp engine.cpp transfer.cpp $(addprefix $(K)/,core.cpp control.cpp dsp.cpp visual.cpp midi.cpp)
C_SOURCES = $(LIBDAISY_DIR)/Middlewares/Third_Party/FatFs/src/option/ccsbcs.c
C_INCLUDES = -I. -I$(BUILD_DIR) -I$(LIBDAISY_DIR)/Middlewares/Third_Party/FatFs/src
C_DEFS = -DMADO_BLOCK=$(BLOCK)
OPT = -O2 -ffp-contract=off
include $(SYSTEM_FILES_DIR)/Makefile
