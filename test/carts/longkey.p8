pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- longkey: a cartdata() key over 64 characters.
function _init()
 poke(0x5f80, cartdata("a0123456789012345678901234567890123456789012345678901234567890123456789") and 1 or 2)
end
function _update60() poke(0x5f81,1) end
function _draw() cls() end
