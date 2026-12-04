pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- musictest: plays music pattern 0 (one sfx on channel 0, looping)
-- and reports what it sees of the sound through the gpio pins:
--  0x5f80 stat(46) sfx on channel 0   0x5f81 stat(50) its note
--  0x5f82 stat(54) music pattern      0x5f83 stat(56) ticks in it
function _init()
 music(0)
end

function _update60()
 poke(0x5f80,stat(46)) poke(0x5f81,stat(50))
 poke(0x5f82,stat(54)) poke(0x5f83,stat(56))
end

function _draw()
 cls()
 print("note "..stat(50),10,10,7)
end
__sfx__
00100000181501c1501f15024150181501c1501f15024150181501c1501f15024150181501c1501f15024150181501c1501f15024150181501c1501f15024150181501c1501f15024150181501c1501f15024150
__music__
03 00414243
