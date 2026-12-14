---
id: proc-blinky-release
type: procedure
title: "blinky-release"
summary: Build the release target, check its size and program it with the flash tool.
domain: project
status: draft
requires: [concept-blinky-wiring]
runs: ["tool:cmsis_action", "tool:csolution"]
applies_to:
  toolchain: [ac6]
  pack: ["Keil.STM32F4xx_DFP@>=3.0.0"]
license: MIT
---

## Steps

1. Select the target type `Release` and build with `cmsis_action build`.
2. Check the size with `get_memory_usage`.
3. Program with `flash`.
