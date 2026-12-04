pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- seedtest: what is drawn depends on rnd() calls made in _init,
-- so two runs draw alike only when they start from the same seed.
-- the coroutine raises a lua error that coresume catches: a c++
-- exception thrown and caught inside z8lua.
function _init()
 pts={}
 for i=1,24 do
  add(pts,{x=flr(rnd(128)),y=flr(rnd(120)),c=1+flr(rnd(15)),dx=1+flr(rnd(3))})
 end
 n=rnd()
 local co=cocreate(function() local t=nil return t.x end)
 ok,msg=coresume(co)
end

function _update60()
 for p in all(pts) do
  p.x=(p.x+p.dx)%128
 end
end

function _draw()
 cls()
 for p in all(pts) do
  rectfill(p.x,p.y,p.x+5,p.y+5,p.c)
 end
 print(tostr(n,true),2,121,7)
 print(tostr(ok).." "..tostr(msg),2,2,8)
end
