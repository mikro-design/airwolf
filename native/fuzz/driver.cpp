// SPDX-License-Identifier: BSD-3-Clause
// Stand-alone driver for the fuzz harnesses where libFuzzer is unavailable
// (Apple Clang ships no fuzzer runtime). It replays the given corpus files and
// directories, then mutates them at random for AIRWOLF_FUZZ_RUNS inputs
// (default 20000) from AIRWOLF_FUZZ_SEED (default 1), so a run is repeatable.
// It has no coverage feedback: it finds shallow faults quickly, and the
// sanitizers make them visible. With Clang's libFuzzer the same harnesses
// build as real fuzzers instead (-DAIRWOLF_LIBFUZZER=ON).
//
// A failing input is written to fuzz-failure-<harness>.bin in the working
// directory before the sanitizer aborts; pass that file back to reproduce.
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <random>
#include <string>
#include <vector>

// The death callback lives in the sanitizer runtime: only with ASan linked.
#if defined(__has_feature)
#if __has_feature(address_sanitizer)
#define AIRWOLF_FUZZ_DEATH_CALLBACK 1
#endif
#endif
#if !defined(AIRWOLF_FUZZ_DEATH_CALLBACK) && defined(__SANITIZE_ADDRESS__)
#define AIRWOLF_FUZZ_DEATH_CALLBACK 1
#endif
#ifdef AIRWOLF_FUZZ_DEATH_CALLBACK
#include <sanitizer/common_interface_defs.h>
#endif

extern "C" int LLVMFuzzerTestOneInput(const std::uint8_t* data, std::size_t size);

namespace {
const std::vector<std::uint8_t>* current = nullptr;
std::string failure_file;

void save_current() {
  if (!current) return;
  std::ofstream out(failure_file, std::ios::binary);
  out.write(reinterpret_cast<const char*>(current->data()),
            static_cast<std::streamsize>(current->size()));
  std::fprintf(stderr, "fuzz: failing input (%zu bytes) written to %s\n", current->size(),
               failure_file.c_str());
}

void run(const std::vector<std::uint8_t>& input) {
  current = &input;
  LLVMFuzzerTestOneInput(input.data(), input.size());
  current = nullptr;
}

std::vector<std::uint8_t> read(const std::filesystem::path& path) {
  std::ifstream in(path, std::ios::binary);
  return {std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
}

void mutate(std::vector<std::uint8_t>& data, const std::vector<std::vector<std::uint8_t>>& corpus,
            std::mt19937_64& random) {
  static const std::uint8_t interesting[] = {0, 1, 2, 4, 7, 8, 16, 32, 63, 64, 127, 128, 254, 255};
  auto below = [&](std::size_t n) { return n ? static_cast<std::size_t>(random() % n) : 0; };
  const auto steps = 1 + below(6);
  for (std::size_t step = 0; step < steps; ++step) {
    switch (below(8)) {
    case 0:
      if (!data.empty()) data[below(data.size())] ^= static_cast<std::uint8_t>(1u << below(8));
      break;
    case 1:
      if (!data.empty()) data[below(data.size())] = interesting[below(sizeof interesting)];
      break;
    case 2:
      if (!data.empty()) data[below(data.size())] = static_cast<std::uint8_t>(random());
      break;
    case 3: {
      const auto at = below(data.size() + 1);
      const auto n = 1 + below(16);
      for (std::size_t i = 0; i < n; ++i)
        data.insert(data.begin() + static_cast<std::ptrdiff_t>(at),
                    static_cast<std::uint8_t>(random()));
      break;
    }
    case 4:
      if (!data.empty()) {
        const auto at = below(data.size());
        const auto n = 1 + below(std::min<std::size_t>(16, data.size() - at));
        data.erase(data.begin() + static_cast<std::ptrdiff_t>(at),
                   data.begin() + static_cast<std::ptrdiff_t>(at + n));
      }
      break;
    case 5:
      if (!data.empty()) data.resize(below(data.size()));
      break;
    case 6:
      if (data.size() >= 2) {
        const auto from = below(data.size()),
                   n = 1 + below(std::min<std::size_t>(32, data.size() - from));
        const std::vector<std::uint8_t> copy(data.begin() + static_cast<std::ptrdiff_t>(from),
                                             data.begin() + static_cast<std::ptrdiff_t>(from + n));
        data.insert(data.begin() + static_cast<std::ptrdiff_t>(below(data.size() + 1)),
                    copy.begin(), copy.end());
      }
      break;
    default:
      if (!corpus.empty()) {
        const auto& other = corpus[below(corpus.size())];
        const auto cut = below(data.size() + 1), from = below(other.size() + 1);
        data.resize(cut);
        data.insert(data.end(), other.begin() + static_cast<std::ptrdiff_t>(from), other.end());
      }
    }
  }
  if (data.size() > 65536) data.resize(65536);
}
} // namespace

int main(int argc, char** argv) {
  failure_file = "fuzz-failure-" + std::filesystem::path(argv[0]).filename().string() + ".bin";
#ifdef AIRWOLF_FUZZ_DEATH_CALLBACK
  __sanitizer_set_death_callback(save_current);
#endif
  std::set_terminate([] {
    save_current();
    std::abort();
  });
  std::vector<std::vector<std::uint8_t>> corpus;
  for (int i = 1; i < argc; ++i) {
    const std::filesystem::path path(argv[i]);
    if (std::filesystem::is_directory(path)) {
      std::vector<std::filesystem::path> files;
      for (const auto& entry : std::filesystem::directory_iterator(path))
        if (entry.is_regular_file()) files.push_back(entry.path());
      std::sort(files.begin(), files.end());
      for (const auto& file : files) corpus.push_back(read(file));
    } else {
      corpus.push_back(read(path));
    }
  }
  for (const auto& input : corpus) run(input);
  const auto runs = std::strtoull(
      std::getenv("AIRWOLF_FUZZ_RUNS") ? std::getenv("AIRWOLF_FUZZ_RUNS") : "20000", nullptr, 10);
  std::mt19937_64 random(std::strtoull(
      std::getenv("AIRWOLF_FUZZ_SEED") ? std::getenv("AIRWOLF_FUZZ_SEED") : "1", nullptr, 10));
  if (corpus.empty()) corpus.push_back({});
  for (unsigned long long n = 0; n < runs; ++n) {
    auto input = corpus[n % corpus.size()];
    mutate(input, corpus, random);
    run(input);
  }
  std::cout << "fuzz: " << corpus.size() << " corpus inputs and " << runs
            << " mutations ran without a fault\n";
}
