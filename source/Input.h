#pragma once

#include <stdint.h>
#include "PicoRam.h"

class Input{
    PicoRam* _memory;
	uint8_t _currentKDown;
    uint8_t _currentKHeld;

	uint32_t _framesHeld[8]; //in 60ths of a second

    int16_t _mouseX;
    int16_t _mouseY;
    uint8_t _mouseBtnState;
	bool _kbDown;
	std::string _kbKey;
	
    public:
    Input(PicoRam* memory);
    //ticks: 60ths of a second since the previous read, 2 being a frame at 30fps
    void SetState(uint8_t kdown, uint8_t kheld, uint8_t ticks = 2);
    void SetMouse(int16_t mouseX, int16_t mouseY, uint8_t mouseBtnState);
	
    void SetKeyboard(bool kbdown, std::string kbkey);

	uint8_t btn();
    uint8_t btnp();

    bool btn(uint8_t i);
    bool btnp(uint8_t i);

	bool btn(uint8_t i, uint8_t p);
    bool btnp(uint8_t i, uint8_t p);

    int16_t getMouseX();
    int16_t getMouseY();
    uint8_t getMouseBtnState();
	
    bool getKeyDown();
	const char* getKey();
};