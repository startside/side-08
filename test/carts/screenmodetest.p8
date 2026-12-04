pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- screenmodetest: draws an asymmetric picture and sets the
-- screen mode (0x5f2c) to the value of pin 0x5f80.
function _update60()
 poke(0x5f2c,peek(0x5f80))
end

function _draw()
 cls(1)
 rectfill(0,0,15,7,8)
 rectfill(100,10,127,20,11)
 line(0,40,90,127,12)
 circfill(30,90,10,9)
 print("side08",40,60,7)
 pset(127,127,14)
 pset(0,127,10)
 pset(127,0,15)
end
