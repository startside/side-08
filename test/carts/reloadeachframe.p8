pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- reloadeachframe: calls reload() every frame (it reads the
-- loaded cart's rom), and draws from rnd() calls made in _init.
function _init()
 cols={}
 for i=0,15 do cols[i]=flr(rnd(16)) end
 x=flr(rnd(100))
end

function _update60()
 reload()
 x=(x+1)%128
end

function _draw()
 cls()
 for i=0,15 do
  rectfill(i*8,40,i*8+7,80,cols[i])
 end
 circfill(x,100,6,7)
end
