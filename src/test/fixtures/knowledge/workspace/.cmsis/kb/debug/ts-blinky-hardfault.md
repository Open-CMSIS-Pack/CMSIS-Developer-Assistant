---
id: ts-blinky-hardfault
type: troubleshooting
title: "HardFault after the clock switch"
summary: A HardFault right after SystemClock_Config means the flash wait states were set after the PLL switch.
domain: debug
status: draft
symptoms:
  - "HardFault_Handler at SystemClock_Config"
symptom_regex: "HardFault.*SystemClock_Config"
applies_to:
  core: [Cortex-M4]
references: [concept-blinky-wiring]
---

## Symptom

The debugger stops in `HardFault_Handler` after `SystemClock_Config`.

## Cause

The flash latency is raised after the PLL switch.

## Fix

Set `FLASH_ACR` latency before switching `SYSCLK` to the PLL.
