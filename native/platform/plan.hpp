#pragma once
#include <algorithm>
#include <span>
namespace lc::platform {
enum class Mode { automatic, inlineOnly, exact };
constexpr unsigned plan(unsigned hardware, bool threads, Mode mode, unsigned count = 0) {
  // The caller handles everything without workers.
  if (!threads || mode == Mode::inlineOnly)
    return 0;
  // Assume two cores if unknown.
  if (!hardware)
    hardware = 2;
  // Reserve the caller but allow a worker on one core.
  if (mode == Mode::exact)
    return std::min(count, std::max(1U, hardware - 1));
  // Reserve the system too, keeping one to four workers.
  return std::clamp(hardware > 2 ? hardware - 2 : 1U, 1U, 4U);
}
constexpr auto place(std::span<const unsigned> counts) {
  return std::min_element(counts.begin(), counts.end()) - counts.begin();
}
} // namespace lc::platform
