pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- memgrowtest: builds tables of several megabytes in _init
-- (300,000 small tables, about 30 MB), more than the wasm module's first
-- memory, then draws from them and from rnd().
-- (loops stay under 32767: pico-8 numbers are 16.16.)
function _init()
 big={}
 for j=1,300 do
  local row={}
  for k=1,1000 do
   row[k]={k,flr(rnd(16))}
  end
  big[j]=row
 end
 sum=0
 for j=1,300 do sum+=big[j][j][2] end
end

function _update60()
end

function _draw()
 cls()
 for y=0,15 do
  for x=0,15 do
   rectfill(x*8,y*7,x*8+7,y*7+6,big[1+y][1+x][2])
  end
 end
 print(#big.." "..sum,2,120,7)
end
