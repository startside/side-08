pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- fivekeys: five cartdata() keys; the core refuses the fifth.
function _init()
 for i=1,5 do cartdata("k"..i) dset(0,i) end
end
function _update60() poke(0x5f81,1) end
function _draw() cls() end
