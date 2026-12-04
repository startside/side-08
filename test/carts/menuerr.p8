pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- menuerr: a menu item whose callback dsets then fails (outside the cart's
-- coroutine: the step fails, the start screen loads on the next one).
function _init()
 cartdata("side08_menuerr")
 menuitem(1,"boom",function() dset(0,7) local t=nil t.x=1 end)
end
function _update60() end
function _draw() cls() print(dget(0),10,10,7) end
