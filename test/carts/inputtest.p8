pico-8 cartridge // http://www.pico-8.com
version 42
__lua__
-- inputtest: a 30 fps cart (_update) that counts presses and
-- reports through the gpio pins what it saw:
--  0x5f80 o presses (btnp(4))   0x5f81 x presses (btnp(5))
--  0x5f82 updates run           0x5f84 time()*60 (poke2)
--  0x5f86 1 when time()==1
--  0x5f8a mouse x  0x5f8b mouse y  0x5f8c mouse buttons seen
--  0x5f8d last key typed (ord)
-- pin 0x5f88 = 1: poke 0x5f30 (suppress the next pause) each update.
function _init()
 poke(0x5f2d,1) -- devkit mode: mouse and keyboard
 o=0 x=0 upd=0 mb=0
end

function _update()
 upd+=1
 if (btnp(4)) o+=1
 if (btnp(5)) x+=1
 poke(0x5f80,o) poke(0x5f81,x) poke(0x5f82,upd)
 poke2(0x5f84,time()*60)
 poke(0x5f86,time()==1 and 1 or 0)
 poke(0x5f8a,stat(32)) poke(0x5f8b,stat(33))
 mb|=stat(34) poke(0x5f8c,mb)
 if (stat(30)) poke(0x5f8d,ord(stat(31)))
 if (peek(0x5f88)==1) poke(0x5f30,1)
end

function _draw()
 cls()
 print("o "..o.." x "..x,10,10,7)
end
