pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- noloop: code that draws once and ends, no _update, no _draw.
-- 0x5f80 = 1 once it ran.
cls(2)
print("no loop",10,10,7)
poke(0x5f80,1)
