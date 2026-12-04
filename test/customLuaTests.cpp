#include "doctest.h"
#include "doctest.h"
#include "lua.h"
#include "lauxlib.h"
#include "lualib.h"

#include <string>

TEST_CASE("shortprint (?)") {
    lua_State *L = luaL_newstate();
    luaL_openlibs(L);

    //define a fake print function - returns the args (note this is different
    //from Pico-8 which returns the new x value)
    luaL_dostring(L, "function print(...) return ... end");

    SUBCASE("shortprint as assignment") {
        const char* code = 
        "local a= ?'test'\n"
        "return a";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TSTRING);
            CHECK_EQ(std::string(lua_tostring(L, -1)), "test");
        }
    }

    SUBCASE("shortprint as return") {
        const char* code = "return ?'ret'";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
             CHECK_EQ(lua_type(L, -1), LUA_TSTRING);
             CHECK_EQ(std::string(lua_tostring(L, -1)), "ret");
        }
    }

    SUBCASE("shortprint nested") {
        const char* code = 
        "local a = ?('nested')\n"
        "return a";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(std::string(lua_tostring(L, -1)), "nested");
        }
    }

    lua_close(L);
}

//IF (NOT B) I=1 J=2
TEST_CASE("IF and WHILE shorthand") {
    lua_State *L = luaL_newstate();
    luaL_openlibs(L);

    SUBCASE("short if") {
        const char* code = 
        "b=false\n"
        "if (not b) i=1 j=2\n"
        "return j\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 2);
        }
    }

    SUBCASE("short while") {
        const char* code = 
        "x=5\n"
        "y=4\n"
        "while (x<7) x=x+1 y=y*2\n"
        "return y\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 16);
        }
    }

    lua_close(L);
}

//"+=", "-=", "*=", "/=", "%=", "^=", "\\=", "&=", "|=",
//    "^^=", "<<=", ">>=", ">>>=", "<<>=", ">><=", "..=",
TEST_CASE("Assignment operators") {
    lua_State *L = luaL_newstate();
    luaL_openlibs(L);

    SUBCASE("addition assignment (+=)") {
        const char* code = 
        "x=6\n"
        "x+=10\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 16);
        }
    }
    SUBCASE("subtraction assignment (-=)") {
        const char* code = 
        "x=6\n"
        "x-=3\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 3);
        }
    }
    SUBCASE("multiplication assignment (*=)") {
        const char* code = 
        "x=6\n"
        "x*=7\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 42);
        }
    }
    SUBCASE("division assignment (*=)") {
        const char* code = 
        "x=6\n"
        "x/=3\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 2);
        }
    }
    SUBCASE("mod assignment (%=)") {
        const char* code = 
        "x=6\n"
        "x%=5\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 1);
        }
    }
    SUBCASE("pow assignment (^=)") {
        const char* code = 
        "x=6\n"
        "x^=3\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 216);
        }
    }
    SUBCASE("int division assignment (\\=)") {
        const char* code = 
        "x=33\n"
        "x\\=8\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 4);
        }
    }
    SUBCASE("bitwise and assignment (&=)") {
        const char* code = 
        "x=10\n"
        "x&=3\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 2);
        }
    }
    SUBCASE("bitwise or assignment (|=)") {
        const char* code = 
        "x=10\n"
        "x|=3\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 11);
        }
    }
    SUBCASE("bitwise xor assignment (^^=)") {
        const char* code = 
        "x=3\n"
        "x^^=5\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 6);
        }
    }
    SUBCASE("bitwise shift left assignment (<<=)") {
        const char* code = 
        "x=5\n"
        "x<<=2\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 20);
        }
    }
    SUBCASE("bitwise shift right assignment (>>=)") {
        const char* code = 
        "x=210\n"
        "x>>=2\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 52);
        }
    }
    SUBCASE("logical shift right assignment (>>>=)") {
        const char* code = 
        "x=12\n"
        "x>>>=2\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 3);
        }
    }
    SUBCASE("rotate left assignment (<<>=)") {
        const char* code = 
        "x=11\n"
        "x<<>=3\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 88);
        }
    }
    SUBCASE("rotate right assignment (>><=)") {
        const char* code = 
        "x=480\n"
        "x>><=3\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 60);
        }
    }
    SUBCASE("concat assignment operator (..=)") {
        const char* code = 
        "x='hello'\n"
        "x..='world'\n"
        "return x\n";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TSTRING);
            CHECK_EQ(std::string(lua_tostring(L, -1)), "helloworld");
        }
    }

    
    lua_close(L);
}

TEST_CASE("Alternative xor operator") {
    lua_State *L = luaL_newstate();
    luaL_openlibs(L);

    SUBCASE("alt xor (~)") {
        const char* code = 
        "return 10~2";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TNUMBER);
            CHECK_EQ(lua_tointeger(L, -1), 8);
        }
    }

    lua_close(L);
}

TEST_CASE("Alternative not equal (!=)") {
    lua_State *L = luaL_newstate();
    luaL_openlibs(L);

    SUBCASE("alt not equal (!=)") {
        const char* code = 
        "return 10!=2";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_type(L, -1), LUA_TBOOLEAN);
            CHECK_EQ(lua_toboolean(L, -1), true);
        }
    }

    lua_close(L);
}
TEST_CASE("Nested Shorthand IF logic") {
    lua_State *L = luaL_newstate();
    luaL_openlibs(L);

    SUBCASE("shorthand if with shortprint swallowing next line") {
        const char* code = 
        "res=0 c=2\n"
        "if c==1 then\n"
        "  if (1==1) ? 'test'\n"
        "elseif c==2 then\n"
        "  res=2\n"
        "end\n"
        "return res";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            // Prior to a bug fix in lparser.c, the 'elseif' is swallowed by the inner 'if',
            // resulting in res remaining 0.
            CHECK_EQ(lua_tointeger(L, -1), 2);
        }
    }

    SUBCASE("shorthand if with else on same line") {
        const char* code = 
        "if (1==0) return 1 else return 2";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_tointeger(L, -1), 2);
        }
    }

    SUBCASE("shorthand if nested with outer else if (same line recursion)") {
        const char* code = 
        "res=0 if(1==0) res=1 else if(1==1) res=2\n"
        "return res";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_tointeger(L, -1), 2);
        }
    }

    lua_close(L);
}

TEST_CASE("Shorthand IF braces logic") {
    lua_State *L = luaL_newstate();
    luaL_openlibs(L);

    SUBCASE("shorthand if with braces") {
        const char* code = 
        "x=0 if (1==1) x=1\n"
        "return x";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_tointeger(L, -1), 1);
        }
    }

    SUBCASE("shorthand if without braces") {
        const char* code = 
        "x=0 if 1==1 x=1\n"
        "return x";
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result == LUA_OK) {
            CHECK_EQ(lua_tointeger(L, -1), 1);
        }
    }

    lua_close(L);
}

//each shorthand IF or WHILE body ends at the end of its line, nested ones too
TEST_CASE("Nested shorthand IF and WHILE on one line") {
    lua_State *L = luaL_newstate();
    luaL_openlibs(L);
    luaL_dostring(L, "function print(...) s=s..'p' end");

    //runs the code after s='' and returns s
    auto trace = [&](const char* code) -> std::string {
        luaL_dostring(L, "s=''");
        int result = luaL_dostring(L, code);
        CHECK_MESSAGE(result == LUA_OK, lua_tostring(L, -1));
        if (result != LUA_OK) {
            lua_pop(L, 1);
            return "<error>";
        }
        luaL_dostring(L, "return s");
        std::string s = lua_tostring(L, -1);
        lua_pop(L, 1);
        return s;
    };

    SUBCASE("nested short ifs, condition false") {
        CHECK_EQ(trace(
            "function f() local c=false\n"
            "if(c)if(c)s=s..'x'\n"
            "s=s..'y'\n"
            "end\n"
            "f()"), "y");
    }
    SUBCASE("nested short ifs, conditions true") {
        CHECK_EQ(trace(
            "local c=true\n"
            "if(c)if(c)s=s..'x'\n"
            "s=s..'y'"), "xy");
    }
    SUBCASE("nested short ifs, outer true, inner false") {
        CHECK_EQ(trace(
            "if(true) if(false) s=s..'x'\n"
            "s=s..'y'"), "y");
    }
    SUBCASE("three nested short ifs") {
        CHECK_EQ(trace(
            "if(true)if(true)if(false)s=s..'x'\n"
            "s=s..'y'"), "y");
    }
    SUBCASE("short if with more statements after the inner one") {
        CHECK_EQ(trace(
            "if(true) if(false) s=s..'x' s=s..'z'\n"
            "s=s..'y'"), "y");
    }
    SUBCASE("short print in a short if") {
        CHECK_EQ(trace(
            "if(false) ?'x'\n"
            "s=s..'y'"), "y");
        CHECK_EQ(trace(
            "if(true) ?'x'\n"
            "s=s..'y'"), "py");
    }
    SUBCASE("short print in nested short ifs") {
        CHECK_EQ(trace(
            "if(true) if(false) ?'x'\n"
            "s=s..'y'"), "y");
    }
    SUBCASE("short if in a short while") {
        CHECK_EQ(trace(
            "local i=0\n"
            "while(i<3) i+=1 if(i==2) s=s..'b'\n"
            "s=s..'e'"), "be");
    }
    SUBCASE("short while in a short if") {
        CHECK_EQ(trace(
            "local i=0\n"
            "if(true) while(i<3) i+=1 s=s..'w'\n"
            "s=s..'e'"), "wwwe");
        CHECK_EQ(trace(
            "local i=0\n"
            "if(false) while(i<3) i+=1 s=s..'w'\n"
            "s=s..'e'"), "e");
    }
    SUBCASE("short if with else") {
        CHECK_EQ(trace(
            "if(false) s=s..'a' else s=s..'b'\n"
            "s=s..'c'"), "bc");
        CHECK_EQ(trace(
            "function a() s=s..'a' end function b() s=s..'b' end\n"
            "if(true) a() else b()\n"
            "s=s..'c'"), "ac");
    }
    SUBCASE("short if in a short if's else") {
        CHECK_EQ(trace(
            "if(false) s=s..'a' else if(false) s=s..'b'\n"
            "s=s..'c'"), "c");
    }
    //the else part ends at the end of its line too, whatever ate the EOL in it
    SUBCASE("short if in a short if's else, outer condition true") {
        CHECK_EQ(trace(
            "if(true) s=s..'a' else if(true) s=s..'b'\n"
            "s=s..'c'"), "ac");
        CHECK_EQ(trace(
            "res=0 if(1==1) res=1 else if(1==1) res=2\n"
            "res=res+10\n"
            "s=s..res"), "11");
    }
    SUBCASE("short if in a short if's else, outer condition false") {
        CHECK_EQ(trace(
            "if(false) s=s..'a' else if(true) s=s..'b'\n"
            "s=s..'c'"), "bc");
    }
    SUBCASE("short print in a short if's else") {
        CHECK_EQ(trace(
            "if(true) s=s..'a' else ?'x'\n"
            "s=s..'c'"), "ac");
        CHECK_EQ(trace(
            "if(false) s=s..'a' else ?'x'\n"
            "s=s..'c'"), "pc");
    }
    SUBCASE("menu selection: a short if, else a short if, then more lines") {
        CHECK_EQ(trace(
            "function f(up,down) local sel=5\n"
            "if(up) sel-=1 else if(down) sel+=1\n"
            "s=s..sel..','\n"
            "end\n"
            "f(true,false) f(false,true) f(false,false)"), "4,6,5,");
    }
    SUBCASE("a short if's else, returning on the next line") {
        luaL_dostring(L, "s=''");
        CHECK(luaL_dostring(L,
            "local res=0 if(1==1) res=1 else if(1==1) res=2\n"
            "res=res+10\n"
            "return res") == LUA_OK);
        CHECK_EQ(lua_tointeger(L, -1), 11);
        lua_pop(L, 1);
    }
    SUBCASE("nested parentheses in the condition") {
        CHECK_EQ(trace(
            "local a,b=false,true\n"
            "if((a or b) and (not a)) s=s..'x'\n"
            "s=s..'y'"), "xy");
        CHECK_EQ(trace(
            "if((false)) if((true)) s=s..'x'\n"
            "s=s..'y'"), "y");
    }
    SUBCASE("short if followed by a block if on the next line") {
        CHECK_EQ(trace(
            "if(false) if(true) s=s..'x'\n"
            "if true then s=s..'y' end\n"
            "s=s..'z'"), "yz");
    }
    SUBCASE("short if inside a function on one line") {
        CHECK_EQ(trace(
            "function f(c) if(c) s=s..'x' end\n"
            "f(false) f(true) s=s..'y'"), "xy");
        CHECK_EQ(trace(
            "function f(c) if(c) if(c) s=s..'x' end\n"
            "f(false) f(true) s=s..'y'"), "xy");
    }
    SUBCASE("block if containing a short if on one line") {
        CHECK_EQ(trace(
            "if true then if(false) s=s..'x' end s=s..'y'\n"
            "s=s..'z'"), "yz");
    }

    lua_close(L);
}
