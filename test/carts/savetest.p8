pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- savetest: opens cartdata "side08_savetest" in _init and reports
-- dget(0), dget(1) through pins 0x5f80, 0x5f81. Pin 0x5f88 says
-- what each update does: 1 dset(2, dget(2)+1) (a change every
-- frame), 2 dset(3, 7) (the same value every frame), 3 open a
-- second key, "side08_savetest2", once, and dset(0, 9) there.
function _init()
 cartdata("side08_savetest")
 poke(0x5f80,dget(0)) poke(0x5f81,dget(1))
end

function _update60()
 local m=peek(0x5f88)
 if (m==1) dset(2,dget(2)+1)
 if (m==2) dset(3,7)
 if m==3 and not second then
  second=true
  cartdata("side08_savetest2")
  dset(0,9)
 end
end

function _draw()
 cls()
 print(dget(0).." "..dget(1).." "..dget(2),10,10,7)
end
