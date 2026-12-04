# side-08's web platform: the core (source/) and its libraries (libs/) built
#   - for the browser with Emscripten: dist/side08.js + dist/side08.wasm, and
#     dist/side08.single.js (the wasm inside, for a frame that can't fetch);
#   - natively, with the same C API (api.cpp), as dist/side08-native, to compare.
#
#   make            all three
#   make wasm       dist/side08.js + dist/side08.wasm
#   make single     dist/side08.single.js
#   make native     dist/side08-native
#   make proof      builds, then runs platform/web/test/proof.mjs
#
# Emscripten: `source ~/emsdk/emsdk_env.sh` first (em++ on the PATH).

ROOT    := $(abspath ../..)
WEB     := $(ROOT)/platform/web
BUILD   := $(WEB)/build
DIST    := $(WEB)/dist

NATIVE_CXX ?= clang++
EMCXX      ?= em++

# The core as the tests build it (test/Makefile): everything in source/ but the
# logger (ours is in webhost.cpp), main.cpp and the common host functions.
CORE_SRCS := $(filter-out %/logger.cpp %/main.cpp %/hostCommonFunctions.cpp,$(wildcard $(ROOT)/source/*.cpp)) \
             $(wildcard $(ROOT)/libs/z8lua/*.c) \
             $(wildcard $(ROOT)/libs/lodepng/*.cpp) \
             $(wildcard $(ROOT)/libs/miniz/*.c) \
             $(wildcard $(ROOT)/libs/simpleini/*.c)
WEB_SRCS  := $(WEB)/api.cpp $(WEB)/webhost.cpp
SRCS      := $(CORE_SRCS) $(WEB_SRCS)

INCLUDES := -I$(ROOT)/source -I$(ROOT)/libs/z8lua -I$(ROOT)/libs/lodepng \
            -I$(ROOT)/libs/simpleini -I$(ROOT)/libs/miniz -I$(WEB)

# Every file is compiled as C++, .c included: z8lua unwinds with C++ exceptions.
# -ffp-contract=off: no fused multiply-add natively, as wasm has none, so the
# two builds round alike.
# -include cstdlib: source/printHelper.cpp and stringToDataHelpers.cpp call strtol
# without including <cstdlib>; macOS's libc++ brings it in through other headers,
# Emscripten's doesn't. Forced in here, as source/ is not ours to change.
COMMON := -include cstdlib -O2 -std=c++17 -fno-rtti -Wno-deprecated -ffp-contract=off -MMD -MP $(INCLUDES)

NATIVE_FLAGS := $(COMMON) -fexceptions
WASM_FLAGS   := $(COMMON) -fwasm-exceptions

WASM_LDFLAGS := -fwasm-exceptions -O2 \
    -sMODULARIZE=1 -sEXPORT_NAME=createSide08 \
    -sENVIRONMENT=web,worker,node \
    -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1MB \
    -sEXPORTED_FUNCTIONS=_side08_init,_side08_alloc,_side08_free,_side08_load_cart,_side08_set_seed,_side08_clear_seed,_side08_set_buttons,_side08_step,_side08_reset,_side08_frame_count,_side08_frame_rgba,_side08_frame_indexed,_side08_palette_rgba,_side08_frame_hash \
    -sEXPORTED_RUNTIME_METHODS=HEAPU8

obj = $(patsubst $(ROOT)/%,$(BUILD)/$(1)/%.o,$(2))

NATIVE_OBJS := $(call obj,native,$(SRCS))
WASM_OBJS   := $(call obj,wasm,$(SRCS))
DRIVER_OBJ  := $(call obj,native,$(WEB)/test/native.cpp)

.PHONY: all wasm single native proof clean

all: wasm single native

wasm: $(DIST)/side08.js
single: $(DIST)/side08.single.js
native: $(DIST)/side08-native

$(BUILD)/native/%.o: $(ROOT)/%
	@mkdir -p $(dir $@)
	$(NATIVE_CXX) $(NATIVE_FLAGS) -x c++ -c $< -o $@

$(BUILD)/wasm/%.o: $(ROOT)/%
	@mkdir -p $(dir $@)
	$(EMCXX) $(WASM_FLAGS) -x c++ -c $< -o $@

$(DIST)/side08-native: $(NATIVE_OBJS) $(DRIVER_OBJ)
	@mkdir -p $(DIST)
	$(NATIVE_CXX) -o $@ $^

$(DIST)/side08.js: $(WASM_OBJS)
	@mkdir -p $(DIST)
	$(EMCXX) $(WASM_LDFLAGS) -o $@ $^

$(DIST)/side08.single.js: $(WASM_OBJS)
	@mkdir -p $(DIST)
	$(EMCXX) $(WASM_LDFLAGS) -sSINGLE_FILE=1 -o $@ $^

proof: all
	node $(WEB)/test/proof.mjs

clean:
	rm -rf $(BUILD) $(DIST)

-include $(NATIVE_OBJS:.o=.d) $(WASM_OBJS:.o=.d) $(DRIVER_OBJ:.o=.d)
