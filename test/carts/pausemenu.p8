pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- pausemenu: a screen for the pause menu's tests, drawn every
-- frame: the top half colour 1, the bottom half colour 7.
--  pin 0x5f80 = c (not 0): the screen shows 7 as c (pal(7,c,1))
--  pin 0x5f81 = 1: a menu item "item" (slot 1), whose runs are
--  counted in pin 0x5f82
function _update()
end

function _draw()
 rectfill(0,0,127,63,1)
 rectfill(0,64,127,127,7)
 pal()
 if (peek(0x5f80)!=0) pal(7,peek(0x5f80),1)
 if peek(0x5f81)==1 and not item then
  item=true
  menuitem(1,"item",function() poke(0x5f82,peek(0x5f82)+1) end)
 end
end
