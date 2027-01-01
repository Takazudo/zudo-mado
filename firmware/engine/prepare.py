"""Prepare an isolated build copy. Never edit the F checkout."""
from pathlib import Path
import shutil
import subprocess
import sys
import re

source, sdk = map(Path, sys.argv[1:])
pin = "d74d16d43e4b3079725552ea9bbabc0114292ce7"
if subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=source, text=True).strip() != pin:
    raise RuntimeError("wrong libDaisy")
subprocess.run(["git", "diff", "--exit-code", "HEAD"], cwd=source, check=True)
for part in ("Drivers", "Middlewares", "src", "core"):
    shutil.copytree(source / part, sdk / part, ignore=shutil.ignore_patterns(".git"))
shutil.copy(source / "Makefile", sdk)


def edit(file, match, replacement, count=1):
    path = sdk / file
    content, n = re.subn(match, lambda _: replacement, path.read_text())
    if n != count:
        raise ValueError((file, match, n))
    path.write_text(content)


# H v1 fail-low lines PB6 relay and PB8 host. The SDK trap otherwise leaves outputs high.
edit("src/sys/system.cpp", r"void HardFault_Handler\(\)\s*\{",
     "void HardFault_Handler() { GPIOB->BSRR = (GPIO_PIN_6 | GPIO_PIN_8) << 16;")
edit("src/sys/system.cpp", r"PLL2P + = 8; // 25MHz", "PLL2P = 2;")
edit("src/sys/system.cpp", r"(?m)^    PeriphClkInitStruct\.PLL2\.PLL2RGE + = RCC_PLL2VCIRANGE_2;", "    PeriphClkInitStruct.PLL2.PLL2RGE = RCC_PLL2VCIRANGE_3;")
for name, value in [("_FS_READONLY", 1), ("_USE_MKFS", 0)]:
    edit("src/sys/ffconf.h", rf"#define {name} \\\s+\d", f"#define {name} {value}")
edit("Middlewares/Third_Party/FatFs/src/diskio.h", r"#define _USE_WRITE\s+1", "#define _USE_WRITE 0")
edit("src/usbh/usbh_conf.c", r"/\* USER CODE BEGIN DRIVE_HIGH_CHARGE_FOR_HS \*/",
     "extern void mado_vbus(int); mado_vbus(0);")
edit("src/usbh/usbh_conf.c", r"/\* USER CODE BEGIN DRIVE_LOW_CHARGE_FOR_HS \*/",
     "extern void mado_vbus(int); mado_vbus(1);")
edit("src/util/usbh_diskio.c", r"#define ENABLE_USB_DMA_CACHE_MAINTENANCE 1", "#define ENABLE_USB_DMA_CACHE_MAINTENANCE 0")
edit("src/usbh/usbh_conf.c", r"Init.dma_enable + = ENABLE;", "Init.dma_enable = DISABLE;")
edit("src/usbh/usbh_conf.c", r"OTG_HS_IRQn, 0, 0", "OTG_HS_IRQn, 6, 0")
# Let the bounded bridge policy handle HAL init and DMA stream errors.
edit("src/per/spi.cpp", r"Error_Handler\(\);\s+return SpiHandle::Result::ERR;",
     "return SpiHandle::Result::ERR;", 3)
edit("src/per/spi.cpp", r"GPIO_SPEED_FREQ_LOW", "GPIO_SPEED_FREQ_VERY_HIGH")
edit("src/per/spi.cpp", r"while\(HAL_SPI_GetState\(&hspi_\) != HAL_SPI_STATE_READY\) \{\};",
     "if(HAL_SPI_GetState(&hspi_) != HAL_SPI_STATE_READY) return SpiHandle::Result::ERR;", 3)
edit("src/per/spi.cpp", r"QueueDmaTransfer\(spi_idx, job\);", "(void)spi_idx; return SpiHandle::Result::ERR;",3)
# Keep the K runtime out of pre-SDRAM startup zeroing. Clear explicitly after seed.Init.
edit("core/STM32H750IB_qspi.lds", r"\.bss \(NOLOAD\) :", """
    .runtime (NOLOAD) : {
        . = ALIGN(32);
        __runtime_begin = .;
        *(.bss._ZN4mado2rtE)
        __runtime_end = .;
    } > SDRAM
    ASSERT(SIZEOF(.runtime) >= 4194304, "Missing K arena")
    .bss (NOLOAD) :""")
