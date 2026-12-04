// Native driver for the side-08 C API: plays the phase 1 proof sequence on a
// cart and prints one JSON line (the last line of its output: a cart's printh()
// writes to stdout too), the same one platform/web/test/proof.mjs computes from
// the wasm builds.
//
//   side08-native <cart> <seed_bits> <steps> [junk]
//
// Sequence:
//   before any load: step and reset (both must return 0);
//   load the cart, set the seed, step <steps> times, hash the frame;
//     with "junk": <steps>/2 steps, load bytes that are not a cart (must return
//     0), the remaining steps, hash: the old cart kept running;
//   reset, step <steps> times, hash the frame.

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <vector>

#include "../api.h"

int main(int argc, char** argv) {
    if (argc < 4) {
        fprintf(stderr, "usage: %s <cart> <seed_bits> <steps> [junk]\n", argv[0]);
        return 2;
    }
    const char* path = argv[1];
    uint32_t seed = (uint32_t)strtoul(argv[2], nullptr, 0);
    int steps = atoi(argv[3]);
    bool junk = argc > 4 && strcmp(argv[4], "junk") == 0;

    FILE* f = fopen(path, "rb");
    if (!f) {
        fprintf(stderr, "cannot open %s\n", path);
        return 1;
    }
    std::vector<uint8_t> bytes;
    uint8_t buf[4096];
    size_t n;
    while ((n = fread(buf, 1, sizeof(buf), f)) > 0) {
        bytes.insert(bytes.end(), buf, buf + n);
    }
    fclose(f);

    side08_init();
    int stepBeforeLoad = side08_step();
    int resetBeforeLoad = side08_reset();

    if (!side08_load_cart(bytes.data(), (int)bytes.size())) {
        fprintf(stderr, "cart did not load: %s\n", path);
        return 1;
    }
    side08_set_seed(seed);
    int junkLoad = -1;
    if (junk) {
        for (int i = 0; i < steps / 2; i++) {
            side08_step();
        }
        static const uint8_t notACart[] = "this is not a cart, neither .p8 nor .p8.png";
        junkLoad = side08_load_cart(notACart, sizeof(notACart));
        for (int i = steps / 2; i < steps; i++) {
            side08_step();
        }
    }
    else {
        for (int i = 0; i < steps; i++) {
            side08_step();
        }
    }
    uint32_t hash = side08_frame_hash();
    int frames = side08_frame_count();

    int reset = side08_reset();
    for (int i = 0; i < steps; i++) {
        side08_step();
    }
    uint32_t resetHash = side08_frame_hash();
    int resetFrames = side08_frame_count();

    printf("{\"seed\":%u,\"steps\":%d,\"stepBeforeLoad\":%d,\"resetBeforeLoad\":%d,"
           "\"junkLoad\":%d,\"hash\":\"%08x\",\"frames\":%d,"
           "\"reset\":%d,\"resetHash\":\"%08x\",\"resetFrames\":%d}\n",
           seed, steps, stepBeforeLoad, resetBeforeLoad,
           junkLoad, hash, frames, reset, resetHash, resetFrames);
    return 0;
}
