#pragma once

#include <stdint.h>

#include "../../source/host.h"

// What api.cpp hands our Host: the input the core reads at its next scanInput().
void webhost_set_input(uint8_t kdown, uint8_t kheld);
