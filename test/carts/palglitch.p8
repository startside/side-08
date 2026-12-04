pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- palglitch: pal(7,8) once in _init; a band drawn in 7 shows as 8.
-- A menu opened inside a step reset the draw state before _draw ran.
function _init()
 pal(7,8)
end
function _update60() end
function _draw()
 cls(1)
 rectfill(0,0,127,15,7)
end
