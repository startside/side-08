# side-08's web platform: the core (source/) and its libraries (libs/) built
#   - for the browser with Emscripten: dist/side08.js + dist/side08.wasm, and
#     dist/side08.single.js (the wasm inside, for a frame that can't fetch);
#   - for Node, for the proof only: dist/side08.node.js + dist/side08.node.wasm;
#   - natively, with the same C API (api.cpp), as dist/side08-native, to compare.
#
#   make            all four
#   make wasm       dist/side08.js + dist/side08.wasm          (page: web, worker)
#   make single     dist/side08.single.js, the wasm in base64  (page: web, worker)
#   make node       dist/side08.node.js + dist/side08.node.wasm (the proof's)
#   make native     dist/side08-native
#   make proof      builds, then runs platform/web/test/proof.mjs
#   make page       runtime.js, audio.js, worklet.js, shell.html, frame.html (and Woodworm, when
#                   $(WOODWORM) exists: its .p8.png and woodworm.js, its ROM as
#                   _cartdat) copied into dist/, to serve from there
#   make page-proof builds the Node module, runs platform/web/test/page-proof.mjs
#   make audio-proof builds the Node module, runs platform/web/test/audio-proof.mjs
#                   (audio.js and worklet.js on runtime.js, a fake audio output)
#   make saves-proof builds the Node module and the page, runs
#                   platform/web/test/saves-proof.mjs (saves.js, agent G)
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
COMMON := -O2 -std=c++17 -fno-rtti -Wno-deprecated -ffp-contract=off -MMD -MP $(INCLUDES)

# -fsigned-char: char is signed in wasm, unsigned on arm64; natively as in wasm.
NATIVE_FLAGS := $(COMMON) -fexceptions -fsigned-char
# Standardized wasm exceptions (both compile and link): try_table, not the
# deprecated legacy try. Needs Chrome 137, Firefox 131, Safari 18.4, Node 24.15
# or later (Emscripten's tools/feature_matrix.py).
WASM_EH      := -fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=0
WASM_FLAGS   := $(COMMON) $(WASM_EH)

# The C API is exported by EMSCRIPTEN_KEEPALIVE (api.h), nothing listed here.
WASM_LDFLAGS := $(WASM_EH) -O2 \
    -sMODULARIZE=1 -sEXPORT_NAME=createSide08 \
    -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1MB \
    -sEXPORTED_RUNTIME_METHODS=HEAPU8,UTF8ToString,stringToUTF8,lengthBytesUTF8,ccall,cwrap
PAGE_LDFLAGS := $(WASM_LDFLAGS) -sENVIRONMENT=web,worker
NODE_LDFLAGS := $(WASM_LDFLAGS) -sENVIRONMENT=node

obj = $(patsubst $(ROOT)/%,$(BUILD)/$(1)/%.o,$(2))

NATIVE_OBJS := $(call obj,native,$(SRCS))
WASM_OBJS   := $(call obj,wasm,$(SRCS))
DRIVER_OBJ  := $(call obj,native,$(WEB)/test/native.cpp)

.PHONY: all wasm single node native proof page page-proof audio-proof saves-proof clean

all: wasm single node native

wasm: $(DIST)/side08.js
single: $(DIST)/side08.single.js
node: $(DIST)/side08.node.js
native: $(DIST)/side08-native

# Every object also depends on this Makefile: a flag changed here rebuilds them all.
$(BUILD)/native/%.o: $(ROOT)/% $(WEB)/Makefile
	@mkdir -p $(dir $@)
	$(NATIVE_CXX) $(NATIVE_FLAGS) -x c++ -c $< -o $@

$(BUILD)/wasm/%.o: $(ROOT)/% $(WEB)/Makefile
	@mkdir -p $(dir $@)
	$(EMCXX) $(WASM_FLAGS) -x c++ -c $< -o $@

$(DIST)/side08-native: $(NATIVE_OBJS) $(DRIVER_OBJ)
	@mkdir -p $(DIST)
	$(NATIVE_CXX) -o $@ $^

$(DIST)/side08.js: $(WASM_OBJS)
	@mkdir -p $(DIST)
	$(EMCXX) $(PAGE_LDFLAGS) -o $@ $^

# Base64, not the default raw UTF-8 bytes: survives a srcdoc or a wrong charset.
$(DIST)/side08.single.js: $(WASM_OBJS)
	@mkdir -p $(DIST)
	$(EMCXX) $(PAGE_LDFLAGS) -sSINGLE_FILE=1 -sSINGLE_FILE_BINARY_ENCODE=0 -o $@ $^

$(DIST)/side08.node.js: $(WASM_OBJS)
	@mkdir -p $(DIST)
	$(EMCXX) $(NODE_LDFLAGS) -o $@ $^

proof: all
	node $(WEB)/test/proof.mjs

# The page (agent D): copied next to the builds, so dist/ serves as it is.
PAGE_FILES := runtime.js audio.js worklet.js shell.html frame.html
PAGE_FILES += saves.js
WOODWORM   ?= $(HOME)/Dev/side-08-carts/woodworm.p8.png

page: wasm single $(addprefix $(DIST)/,$(PAGE_FILES))
	@if [ -f "$(WOODWORM)" ]; then \
	  cp "$(WOODWORM)" $(DIST)/woodworm.p8.png && \
	  node $(WEB)/test/page-cartjs.mjs $(DIST)/woodworm.p8.png $(DIST)/woodworm.js woodworm.p8; \
	fi

$(DIST)/runtime.js: $(WEB)/runtime.js
	@mkdir -p $(DIST)
	cp $< $@

# The sound (agent F).
$(DIST)/audio.js: $(WEB)/audio.js
	@mkdir -p $(DIST)
	cp $< $@

$(DIST)/worklet.js: $(WEB)/worklet.js
	@mkdir -p $(DIST)
	cp $< $@

$(DIST)/%.html: $(WEB)/%.html
	@mkdir -p $(DIST)
	cp $< $@

page-proof: node page
	WOODWORM="$(WOODWORM)" node $(WEB)/test/page-proof.mjs

audio-proof: node
	node $(WEB)/test/audio-proof.mjs

# Saves (agent G).
$(DIST)/saves.js: $(WEB)/saves.js
	@mkdir -p $(DIST)
	cp $< $@

saves-proof: node page
	WOODWORM="$(WOODWORM)" node $(WEB)/test/saves-proof.mjs

clean:
	rm -rf $(BUILD) $(DIST)

-include $(NATIVE_OBJS:.o=.d) $(WASM_OBJS:.o=.d) $(DRIVER_OBJ:.o=.d)
