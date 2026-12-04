#pragma once

#include <vector>
#include <string>
using namespace std;

#include "cart.h"
#include "Input.h"
#include "Audio.h"
#include "host.h"

//extern "C" {
  #include <lua.h>
  #include <lualib.h>
  #include <lauxlib.h>
  #include <fix32.h>
//}

using namespace z8;

class Vm {
    Host* _host;
    PicoRam* _memory;
    uint8_t _drawStateCopy[64];

    Graphics* _graphics;
    Audio* _audio;
    Input* _input;

    Cart* _loadedCart;
    lua_State* _luaState;

    bool _cleanupDeps;

    int _targetFps;

    int _picoFrameCount;
    int _lastInputFrame;
    //bool _hasUpdate;
    //bool _hasDraw;

    bool _cartChangeQueued;
    bool _pauseMenu;
    bool _clearInputOnResume;
    string _prevCartKey;
    string _nextCartKey;
    const unsigned char* _nextCartData;
    size_t _nextCartSize;
    vector<unsigned char> _loadedCartData;

    string _cartLoadError;

    string _cartdataKeys[4];
    int _cartdataKeyCount;
    string _currentCartdataKey;

    string _cartBreadcrumb;
    string _cartParam;

    vector<string> _cartList;
    bool _pauseMenuExits;

    //the pause menu as PICO-8 0.2.x draws it: the cart's screen kept when it
    //opens (redrawn under the menu every frame, given back when it closes), the
    //cart's screen palette, and the rectangle the menu darkened
    uint8_t _pauseScreen[128 * 64];
    uint8_t _pauseScreenPalette[16];
    int _pauseRect[4];
    bool _pauseRectSet;

    //what the host gives the menu (OPTIONS, QUIT, FULLSCREEN, the joysticks),
    //the player's sound settings (kept across carts) and the menu's events
    bool _pauseMenuOptions;
    bool _hostQuit;
    bool _hostFullscreen;
    bool _fullscreen;
    int _joystickCount;
    bool _soundOn;
    int _volume;
    int _menuEvents;

    bool loadCart(Cart* cart);
    void leavePauseMenu();
    void refuseCartdata(string message);
    void vm_reload(int destaddr, int sourceaddr, int len, Cart* cart);


    public:
    Vm(
       Host* host,
       PicoRam* memory = nullptr,
       Graphics* graphics = nullptr,
       Input* input = nullptr,
       Audio* audio = nullptr);
    ~Vm();

    bool LoadBiosCart();
    
    void LoadSettingsCart();

    bool LoadCart(string filename, bool loadBiosOnFail = true);
    bool LoadCart(const unsigned char* cartData, size_t size, bool loadBiosOnFail = true);

    // void UpdateAndDraw();
    bool Step();

    uint8_t* GetPicoInteralFb();
    uint8_t* GetScreenPaletteMap();

    void FillAudioBuffer(void *audioBuffer, size_t offset, size_t size);

    void CloseCart();

    void QueueCartChange(string newcart);
    void QueueCartChange(const unsigned char* cartData, size_t size);
    void QueueCartReset();

    int GetTargetFps();

    int GetFrameCount();

    void GameLoop();

    void SetCartList(vector<string> cartList);
    vector<string> GetCartList();
    vector<string> GetDirList();
    bool ChangeDirectory(string dir);
    string GetCurrentDirectory();
    string GetBiosError();
    void ClearBiosError();

    bool ExecuteLua(string luaString, string callbackFunction);
    bool CartDefines(const char* name);

    PicoRam* getPicoRam();

    string CurrentCartFilename();

    void togglePauseMenu();
    void SetPauseMenuExits(bool show);
    bool IsPaused();

    //the pause menu's OPTIONS item (SOUND, VOLUME, CONTROLS, BACK), off by default:
    //the host applies the sound settings (GetSoundOn, GetVolume)
    void SetPauseMenuOptions(bool show);
    bool GetPauseMenuOptions();
    //QUIT, last in the menu, and FULLSCREEN, in OPTIONS after VOLUME: shown only
    //when the host handles them; choosing them is an event for the host
    //(TakeMenuEvents), the core does nothing else
    void SetHostQuit(bool handled);
    bool GetHostQuit();
    void SetHostFullscreen(bool handled);
    bool GetHostFullscreen();
    //what FULLSCREEN shows (ON/OFF): the host's state
    void SetFullscreen(bool on);
    bool GetFullscreen();
    //the "<n> JOYSTICKS DETECTED" of the CONTROLS screen
    void SetJoystickCount(int count);
    int GetJoystickCount();
    //SOUND (on/off) and VOLUME (0 to PauseMenuVolumeSteps), one state for the
    //menu and the host
    static constexpr int PauseMenuVolumeSteps = 8;
    void SetSoundOn(bool on);
    bool GetSoundOn();
    void SetVolume(int steps);
    int GetVolume();
    //the menu's events since the last call, cleared by it
    static constexpr int MenuEventQuit = 1;
    static constexpr int MenuEventFullscreen = 2;
    static constexpr int MenuEventSound = 4;
    void AddMenuEvent(int events);
    int TakeMenuEvents();

    //the menu's backdrop: the cart's screen as it was when the menu opened,
    //with x0,y0-x1,y1 darkened (PICO-8: colours 0 and 1 go black, all others
    //dark blue, as the cart's screen palette shows them)
    void PauseMenuBackdrop(int x0, int y0, int x1, int y1);
    //while the menu is open: the rectangle the menu darkened (false before it
    //drew one), and the cart's screen palette, for the pixels outside it
    bool GetPauseMenuRect(int* rect);
    uint8_t* GetPausedScreenPaletteMap();

    std::string getSerializedCartData();
    void deserializeCartDataToMemory(std::string cartDataStr);

    uint8_t vm_peek(int addr);
    int16_t vm_peek2(int addr);
    fix32 vm_peek4(int addr);

    void vm_poke(int addr, uint8_t value);
    void vm_poke2(int addr, int16_t value);
    void vm_poke4(int addr, fix32 value);

    bool vm_cartdata(string key);
    fix32 vm_dget(uint8_t n);
    void vm_dset(uint8_t n, fix32 value);

    void vm_reload(int destaddr, int sourceaddr, int len, string filename);

    void vm_memset(int destaddr, uint8_t val, int len);
    void vm_memcpy(int destaddr, int sourceaddr, int len);

    void update_prng();

    fix32 api_rnd();
    fix32 api_rnd(fix32 inRange);
    void api_srand(fix32 seed);

    void update_buttons();

    // void vm_flip();
    void vm_run();
    void vm_extcmd(string  cmd);

    bool vm_load(string filename, string breadcrumb, string param);

    void vm_reset();

    void setTargetFps(int targetFps);
    int getFps();
    int getTargetFps();

    int getYear();
    int getMonth();
    int getDay();
    int getHour();
    int getMinute();
    int getSecond();
    
    //settings
    int getSetting(string sname);
    void setSetting(string sname, int sval);
    
    void installPackins();
    
    //label
    void loadLabel(string filename, bool mini, int minioffset);
    
    string getLuaLine(string filename, int linenumber);
    
    string getCartBreadcrumb();
    string getCartParam();

    size_t serializeLuaState(char* dest);
    void deserializeLuaState(const char* src, size_t len);
};

