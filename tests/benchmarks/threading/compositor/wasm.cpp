// The compositor as a WebAssembly module. One instance per surface, in whichever thread owns its context.
#include "compositor.hpp"

namespace {
ludic::compositor::Compositor compositor;
std::vector<float> input;
std::vector<char> text;
using ludic::compositor::Property;
} // namespace

extern "C" {
char *text_buffer(std::uint32_t length) {
  text.resize(length);
  return text.data();
}
/** The shader sources, one after the other, in the text buffer. */
bool initialize(std::uint32_t vertexLength) {
  return compositor.initialize(std::span(text).first(vertexLength), std::span(text).subspan(vertexLength));
}
float *frame_buffer(std::uint32_t length) {
  input.resize(length);
  return input.data();
}
bool commit() { return compositor.commit(input); }
void animate(std::uint32_t layer, std::uint32_t property, double from, double target, double response, double damping,
             double now) {
  compositor.animate(layer, static_cast<Property>(property), from, target, response, damping, now);
}
void assign(std::uint32_t layer, std::uint32_t property, double value) {
  compositor.assign(layer, static_cast<Property>(property), value);
}
void scrollable(std::uint32_t layer, double limit) { compositor.scrollable(layer, limit); }
void scroll_by(std::uint32_t layer, double delta, double now) { compositor.scrollBy(layer, delta, now); }
void fling(std::uint32_t layer, double velocity, double now) { compositor.fling(layer, velocity, now); }
bool advance(double now) { return compositor.advance(now); }
void draw(int width, int height, unsigned atlas) { compositor.draw(width, height, atlas); }
double presented(std::uint32_t layer, std::uint32_t property) {
  return compositor.presented(layer, static_cast<Property>(property));
}
std::uint32_t quads() { return compositor.quads(); }
std::uint32_t draws() { return compositor.draws(); }
std::uint32_t skipped() { return compositor.skipped(); }
}
