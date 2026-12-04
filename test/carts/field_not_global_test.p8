pico-8 cartridge // http://www.pico-8.com
version 16
__lua__
-- a table read that finds
-- nothing gives nil, even when
-- a global has the key's name
-- (dank tomb: fw.id gave the
-- global id, its tile grid)
id={1,2}
fw={}
function get(t,k)
 local v=t[k]
 return v
end
local up=fw
function getup()
 return up.id
end
-- a local holding the same
-- table as the function's
-- first upvalue
local al=fw
function getalias()
 local a=al
 return a.id
end
r_param=get(fw,"id")
r_upval=getup()
r_alias=getalias()

-- with _ENV pointed at a
-- table, the api still works
e={x=3.5}
function envlocal()
 local _ENV=e
 return flr(x)
end
function envloop()
 for _ENV in all({e}) do
  y=flr(x)
 end
end
function envup()
 local _ENV=e
 return function()
  return flr(x)
 end
end
function envparam(_ENV)
 return flr(x)+x
end
r_envlocal=envlocal()
envloop()
r_envloop=e.y
r_envup=envup()()
r_envparam=envparam(e)

-- an __index that grows the
-- stack before the api is
-- reached through _ENV
function deep(n)
 if (n>0) return deep(n-1)+1
 return 0
end
grow=setmetatable({},{
 __index=function() deep(2000) end
})
function envgrow()
 local _ENV=grow
 return flr(3.5)
end
r_envgrow=envgrow()

function _draw()
 cls()
 print(tostr(r_param),0,0,7)
 print(tostr(r_upval),0,8,7)
 print(r_envlocal..r_envloop..r_envup,0,16,7)
end
