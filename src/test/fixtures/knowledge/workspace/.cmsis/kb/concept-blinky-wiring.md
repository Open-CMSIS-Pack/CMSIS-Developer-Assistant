---
id: concept-blinky-wiring
type: concept
title: "Blinky project: LED wiring and clock setup"
summary: The project drives LED1 on PB0 and runs the core from the 8 MHz HSE through the PLL at 168 MHz.
domain: project
status: reviewed
applies_to:
  board: [STMicroelectronics::NUCLEO-F429ZI]
  device: [STM32F429ZITx]
  component: ["ARM::CMSIS:CORE"]
triggers:
  - which pin drives the LED
license: Apache-2.0
source: project notes
---

## Wiring

LED1 is on PB0, active high. The `SystemClock_Config` in `main.c` sets the PLL.
