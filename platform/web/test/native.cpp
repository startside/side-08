// Native driver for the side-08 C API: plays the phase 1 proof sequence on a
// cart and prints one JSON line, the same one platform/web/test/proof.mjs
// computes from the wasm build.
//
//   side08-native <cart> <seed_bits> <steps>
//
// Sequence: init, load the cart, set the seed, step <steps> times, hash the
// frame; reset, step <steps> times, hash the frame; one more step, hash.

#include <stdio.h>
#include <stdlib.h>
#include <vector>

#include "../api.h"

int main(int argc, char** argv) {
    if (argc < 4) {
        fprintf(stderr, "usage: %s <cart> <seed_bits> <steps>\n", argv[0]);
        return 2;
    }
    const char* path = argv[1];
    uint32_t seed = (uint32_t)strtoul(argv[2], nullptr, 0);
    int steps = atoi(argv[3]);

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
    if (!side08_load_cart(bytes.data(), (int)bytes.size())) {
        fprintf(stderr, "cart did not load: %s\n", path);
        return 1;
    }
    side08_set_seed(seed);
    for (int i = 0; i < steps; i++) {
        side08_step();
    }
    uint32_t hash = side08_frame_hash();
    int frames = side08_frame_count();

    side08_reset();
    for (int i = 0; i < steps; i++) {
        side08_step();
    }
    uint32_t resetHash = side08_frame_hash();
    int resetFrames = side08_frame_count();

    // The reset is done inside the first step after it, so the cart has run one
    // step fewer: one more step should draw the first run's frame again.
    side08_step();
    uint32_t resetPlusOneHash = side08_frame_hash();

    printf("{\"seed\":%u,\"steps\":%d,\"hash\":\"%08x\",\"frames\":%d,"
           "\"resetHash\":\"%08x\",\"resetFrames\":%d,\"resetPlusOneHash\":\"%08x\"}\n",
           seed, steps, hash, frames, resetHash, resetFrames, resetPlusOneHash);
    return 0;
}
