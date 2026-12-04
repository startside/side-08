// Native driver for the side-08 C API: runs a script of commands, one a line,
// read from stdin (or the file given), and prints one line per result, each
// starting with "> " (a cart's printh() writes to stdout too). The same
// commands run on the wasm builds in platform/web/test/driver.mjs, which must
// print the same lines: see that file for the commands.

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <iostream>
#include <fstream>
#include <iterator>
#include <sstream>
#include <string>
#include <vector>

#include "../api.h"

static std::string unescape(const std::string& s) {
    std::string out;
    for (size_t i = 0; i < s.size(); i++) {
        if (s[i] == '\\' && i + 1 < s.size()) {
            char c = s[++i];
            out += c == 'n' ? '\n' : c == 's' ? ' ' : c == 'r' ? '\r' : c == 't' ? '\t' : c == 'b' ? '\b' : c;
        } else {
            out += s[i];
        }
    }
    return out;
}

static std::string escape(const std::string& s) {
    std::string out;
    for (char c : s) {
        if (c == '\\') out += "\\\\";
        else if (c == '\n') out += "\\n";
        else if (c == ' ') out += "\\s";
        else out += c;
    }
    return out;
}

static std::string hex32(uint32_t v) {
    char b[9];
    snprintf(b, sizeof b, "%08x", v);
    return b;
}

static uint32_t fnv1a(const uint8_t* p, size_t n) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; i++) {
        h ^= p[i];
        h *= 16777619u;
    }
    return h;
}

static void out(const std::string& line) {
    printf("> %s\n", line.c_str());
    fflush(stdout);
}

static long num(const std::string& s) {
    return strtol(s.c_str(), nullptr, 0);
}

static int load(const std::vector<uint8_t>& bytes) {
    return side08_load_cart(bytes.data(), (int)bytes.size());
}

// One step, then the canonical sound pull (api.h) when `audio`.
static int step(bool audio) {
    int r = side08_step();
    if (audio && r > 0 && side08_frame_count() % 2 == 0) {
        side08_audio_fill(735);
    }
    return r;
}

int main(int argc, char** argv) {
    std::ifstream file;
    std::istream* in = &std::cin;
    if (argc > 1) {
        file.open(argv[1]);
        if (!file) {
            fprintf(stderr, "cannot open %s\n", argv[1]);
            return 2;
        }
        in = &file;
    }

    std::string line;
    while (std::getline(*in, line)) {
        std::vector<std::string> t;
        std::istringstream ss(line);
        std::string w;
        while (ss >> w) t.push_back(w);
        if (t.empty() || t[0][0] == '#') continue;
        const std::string& c = t[0];
        auto arg = [&](size_t i) { return i < t.size() ? t[i] : std::string(); };

        if (c == "init") {
            out("init " + std::to_string(side08_init()));
        } else if (c == "load") {
            std::ifstream f(arg(1), std::ios::binary);
            std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
            out("load " + std::to_string(load(bytes)));
        } else if (c == "load_text") {
            std::string s = unescape(arg(1));
            out("load " + std::to_string(load(std::vector<uint8_t>(s.begin(), s.end()))));
        } else if (c == "reset") {
            out("reset " + std::to_string(side08_reset()));
        } else if (c == "seed") {
            side08_set_seed((uint32_t)num(arg(1)));
        } else if (c == "clear_seed") {
            side08_clear_seed();
        } else if (c == "step" || c == "step_audio") {
            int n = t.size() > 1 ? (int)num(arg(1)) : 1;
            int r = 0;
            for (int i = 0; i < n; i++) r = step(c == "step_audio");
            out("step " + std::to_string(r));
        } else if (c == "buttons") {
            side08_set_buttons((int)num(arg(1)));
        } else if (c == "mouse") {
            side08_set_mouse((int)num(arg(1)), (int)num(arg(2)), (int)num(arg(3)));
        } else if (c == "key") {
            side08_set_key(unescape(arg(1)).c_str());
        } else if (c == "paused") {
            out("paused " + std::to_string(side08_is_paused()));
        } else if (c == "set_paused") {
            out("set_paused " + std::to_string(side08_set_paused((int)num(arg(1)))));
        } else if (c == "toggle_paused") {
            out("toggle_paused " + std::to_string(side08_toggle_paused()));
        } else if (c == "frame_count") {
            out("frame_count " + std::to_string(side08_frame_count()));
        } else if (c == "hash") {
            out("hash " + hex32(side08_frame_hash()));
        } else if (c == "frame") {
            const uint8_t* p = side08_frame_indexed();
            std::string s;
            for (int i = 0; i < 128 * 128; i++) s += hex32(p[i]).substr(6);
            out("frame " + s);
        } else if (c == "audio") {
            int n = (int)num(arg(1));
            const int16_t* p = side08_audio_fill(n);
            int got = n < 0 ? 0 : n > side08_audio_max() ? side08_audio_max() : n;
            int nonzero = 0, peak = 0;
            for (int i = 0; i < got; i++) {
                if (p[i] != 0) nonzero++;
                if (abs(p[i]) > peak) peak = abs(p[i]);
            }
            out("audio " + std::to_string(got) + " " + std::to_string(nonzero) + " " + std::to_string(peak) +
                " " + hex32(fnv1a((const uint8_t*)p, got * 2)));
        } else if (c == "frame_drawn") {
            out("frame_drawn " + std::to_string(side08_frame_drawn()));
        } else if (c == "cart_fps") {
            out("cart_fps " + std::to_string(side08_cart_fps()));
        } else if (c == "peek") {
            out("peek " + arg(1) + " " + std::to_string(side08_ram()[num(arg(1))]));
        } else if (c == "poke") {
            side08_ram()[num(arg(1))] = (uint8_t)num(arg(2));
        } else if (c == "gpio_set") {
            side08_gpio()[num(arg(1))] = (uint8_t)num(arg(2));
        } else if (c == "gpio") {
            out("gpio " + arg(1) + " " + std::to_string(side08_gpio()[num(arg(1))]));
        } else if (c == "save_put") {
            side08_save_put(unescape(arg(1)).c_str(), unescape(arg(2)).c_str());
        } else if (c == "saves_wait") {
            side08_saves_wait();
        } else if (c == "saves_ready") {
            side08_saves_ready();
        } else if (c == "save_flush") {
            out("save_flush " + std::to_string(side08_save_flush()));
        } else if (c == "outbox") {
            int n = side08_save_count();
            for (int i = 0; i < n; i++) {
                out("save " + escape(side08_save_key(i)) + " " + escape(side08_save_text(i)));
            }
            out("outbox " + std::to_string(n));
        } else if (c == "save_clear") {
            side08_save_clear();
        } else if (c == "host_quit") {
            side08_set_host_quit((int)num(arg(1)));
        } else if (c == "host_fullscreen") {
            side08_set_host_fullscreen((int)num(arg(1)));
        } else if (c == "fullscreen") {
            side08_set_fullscreen((int)num(arg(1)));
        } else if (c == "joysticks") {
            side08_set_joysticks((int)num(arg(1)));
        } else if (c == "set_sound") {
            side08_set_sound((int)num(arg(1)));
        } else if (c == "set_volume") {
            side08_set_volume((int)num(arg(1)));
        } else if (c == "sound") {
            out("sound " + std::to_string(side08_sound()) + " " + std::to_string(side08_volume()));
        } else if (c == "menu_events") {
            out("menu_events " + std::to_string(side08_menu_events()));
        } else if (c == "pixel") {
            const uint8_t* p = side08_frame_indexed();
            out("pixel " + arg(1) + " " + arg(2) + " " + std::to_string(p[num(arg(2)) * 128 + num(arg(1))]));
        } else if (c == "start_screen") {
            out("start_screen " + std::to_string(side08_start_screen()));
        } else if (c == "error") {
            out("error " + escape(side08_error()));
        } else {
            fprintf(stderr, "unknown command: %s\n", c.c_str());
            return 2;
        }
    }
    return 0;
}
