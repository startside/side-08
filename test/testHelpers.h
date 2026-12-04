#pragma once

#include <string>
#include <vector>

#include "../source/hostVmShared.h"
#include "../source/graphics.h"

struct coloredPoint {
    uint8_t x;
    uint8_t y;
    uint8_t c;
};

bool colorsEqual(Color* lhs, Color* rhs);

void debugScreen(Graphics* graphics);

void checkPoints(Graphics* graphics, std::vector<coloredPoint> expectedPoints);

//the 32k rom a .p8.png cart holds in the low bits of its pixels
std::vector<unsigned char> romFromPng(std::string filename);
