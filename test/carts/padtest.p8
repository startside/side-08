pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- padtest: reports player 0's buttons through the gpio pins:
--  0x5f80 btn() this update (0x1 left .. 0x20 x)
--  0x5f81 every bit btn() had since the last time the page
--         wrote 0 there
function _update60()
 local b=btn()&0x3f
 poke(0x5f80,b)
 poke(0x5f81,peek(0x5f81)|b)
end

function _draw()
 cls()
 print(btn(),10,10,7)
end
