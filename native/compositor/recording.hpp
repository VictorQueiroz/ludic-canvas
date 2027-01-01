// Messages in one array of 32-bit floats, for tests that compare the compositor on two platforms.
// tests/compositor/recording.ts writes it.
#pragma once

#include "compositor.hpp"

#include <span>

namespace lc::compositor {
/** Hands every message of a recording to a compositor. False if the recording is malformed, a commit is
 * refused or the context fails. */
bool play(std::span<const float> recording, Compositor &compositor);
} // namespace lc::compositor
