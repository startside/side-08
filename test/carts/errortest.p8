pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- errortest: pin 0x5f80 = 1 raises a runtime error, = 2 calls
-- extcmd("shutdown").
function _update60()
 local m=peek(0x5f80)
 if m==1 then
  local t=nil
  t.x=1
 end
 if (m==2) extcmd("shutdown")
end

function _draw()
 cls()
 print("running",10,10,7)
end
