#include <vector>
#include "doctest.h"

#include "testHelpers.h"
#include "lodepng.h"


bool colorsEqual(Color* lhs, Color* rhs) {
	return lhs->Alpha == rhs->Alpha &&
		   lhs->Red == rhs->Red &&
		   lhs->Green == rhs->Green &&
		   lhs->Blue == rhs->Blue;
}

void debugScreen(Graphics* graphics) {
    for (int x=0; x < 128; x++) {
        for (int y = 0; y < 128; y++) {
 	        uint8_t c = graphics->pget(x,y);
            if (c != 0) {
                printf("%d,%d,%d\n", x, y, c);
            }
        }
    }
}

void checkPoints(Graphics* graphics, std::vector<coloredPoint> expectedPoints) {
    bool isCorrect = true;
    for(size_t i = 0; i < expectedPoints.size(); i++){
        auto toCheck = expectedPoints[i];
        isCorrect &= graphics->pget(toCheck.x, toCheck.y) == toCheck.c;
    }

    CHECK(isCorrect);
}

std::vector<unsigned char> romFromPng(std::string filename) {
    std::vector<unsigned char> image;
    unsigned width, height;
    lodepng::decode(image, width, height, filename);

    std::vector<unsigned char> rom(0x8000, 0);
    for (size_t i = 0; i < rom.size() && i * 4 + 3 < image.size(); i++) {
        uint8_t r = image[i * 4] & 3;
        uint8_t g = image[i * 4 + 1] & 3;
        uint8_t b = image[i * 4 + 2] & 3;
        uint8_t a = image[i * 4 + 3] & 3;
        rom[i] = (a << 6) + (r << 4) + (g << 2) + b;
    }

    return rom;
}
