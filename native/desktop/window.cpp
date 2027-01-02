#include "window.hpp"

#include <algorithm>
#include <array>
#include <utility>

namespace lc::desktop {
namespace {
void add(Event &event, const Modifiers &modifiers) {
  event.emplace_back("shiftKey", modifiers.shift);
  event.emplace_back("ctrlKey", modifiers.control);
  event.emplace_back("altKey", modifiers.alt);
  event.emplace_back("metaKey", modifiers.meta);
}

Event pointerEvent(const char *type, const Pointer &pointer, double time) {
  Event event{{"type", type},
              {"x", pointer.at.x},
              {"y", pointer.at.y},
              {"buttons", static_cast<double>(pointer.buttons)},
              {"button", static_cast<double>(pointer.button)},
              {"pointerId", 1.0},
              {"pointerType", "mouse"},
              {"timeStamp", time}};
  add(event, pointer.modifiers);
  return event;
}
} // namespace

Window::Window(const Options &options) : send_(options.send), closed_(options.closed), root_(std::make_shared<compositor::PictureRoot>(options.pictures)) {
  extent_->width = options.width;
  extent_->height = options.height;
}

const Node *Window::find(std::uint32_t key) const {
  const auto found = std::ranges::find(*nodes_, key, &Node::key);
  return found == nodes_->end() ? nullptr : &*found;
}

void Window::sync(std::shared_ptr<const Nodes> nodes, Edits seen) {
  nodes_ = std::move(nodes);
  seen_ = std::move(seen);
  syncing_ = true;
  show();
  syncing_ = false;
}

void Window::moveFocus(std::uint32_t key, bool select) {
  if (const auto *const node = find(key); node != nullptr && node->editor() && node->flag(tag::hidden))
    return;
  focused_ = key;
  syncing_ = true;
  focusField(key, select);
  syncing_ = false;
}

bool Window::ahead(std::uint32_t key) const {
  const auto last = typed_.find(key), known = seen_.find(key);
  return last != typed_.end() && (known == seen_.end() || known->second < last->second);
}

compositor::Box Window::fieldBox(const Node &node) const {
  const double padding = node.number(tag::editorTextStylePadding, 10);
  const auto at = root_->model().field(node.key()).value_or(
      compositor::Point{node.number(tag::x), node.number(tag::y)});
  return {at.x + padding, at.y + padding, std::max(0.0, node.number(tag::width) - (padding * 2)),
          std::max(0.0, node.number(tag::height) - (padding * 2))};
}

void Window::resized(double width, double height, double scale) {
  root_->model().scale(scale);
  const std::scoped_lock lock(extent_->mutex);
  extent_->width = width;
  extent_->height = height;
  extent_->scale = scale;
}

bool Window::emit(Event event, std::uint64_t edit, std::function<void()> declined) {
  if (!listens_)
    return false;
  send_(std::move(event), edit, std::move(declined));
  return true;
}

void Window::pointer(const Pointer &pointer) {
  const bool first = pointer.button == 0;
  if (pointer.kind == Pointer::down && first && root_->model().press(pointer.at, root_->now()))
    return;
  if (pointer.kind == Pointer::move && root_->drag(pointer.at))
    return;
  if (pointer.kind == Pointer::up && first && root_->model().release(root_->now()))
    return;
  constexpr std::array names{"pointerdown", "pointermove", "pointerup"};
  if (pointer.kind == Pointer::down || pressed_)
    pressed_ = pointer.at;
  if (pointer.kind == Pointer::up && pointer.buttons == 0)
    pressed_.reset();
  emit(pointerEvent(names.at(pointer.kind), pointer, root_->now()));
}

void Window::interrupted() {
  root_->model().release(root_->now());
  if (const auto at = std::exchange(pressed_, std::nullopt))
    emit(pointerEvent("pointercancel", {.at = *at, .modifiers = {}}, root_->now()));
}

void Window::wheel(const compositor::WheelTurn &turn, const Modifiers &modifiers) {
  if (root_->wheel(turn))
    return;
  Event event{{"type", "wheel"},          {"phase", "none"},
              {"momentumPhase", "none"},  {"x", turn.at.x},
              {"y", turn.at.y},           {"deltaX", turn.across},
              {"deltaY", turn.down},      {"deltaZ", 0.0},
              {"deltaMode", turn.lines ? 1.0 : 0.0}};
  add(event, modifiers);
  emit(std::move(event));
}

bool Window::key(const Key &key, std::function<void()> declined) {
  Event event{{"type", "keydown"}, {"key", key.name}, {"code", key.name}, {"repeat", key.repeat}};
  add(event, key.modifiers);
  return emit(std::move(event), 0, std::move(declined));
}

void Window::edited(std::uint32_t key, const std::string &value, bool composing) {
  if (syncing_ || !listens_)
    return;
  emit({{"type", "edit"}, {"key", nodeKey(key)}, {"value", value}, {"composing", composing}}, ++typed_[key]);
}

void Window::focusChanged(std::uint32_t key) {
  if (syncing_ || key == focused_)
    return;
  focused_ = key;
  emit({{"type", "focus"}, {"key", nodeKey(key)}});
}

void Window::navigated() {
  if (!syncing_ && focused_ != 0)
    emit({{"type", "editorNavigation"}, {"key", nodeKey(focused_)}});
}

void Window::activated(bool active) {
  if (!active) {
    emit({{"type", "blur"}});
    return;
  }
  // The application has cleared its focus. Only a node that can still have it gets it back.
  const auto *const node = find(focused_);
  if (node == nullptr || node->flag(tag::hidden) || node->flag(tag::disabled))
    focused_ = 0;
  emit({{"type", "focus"}, {"key", nodeKey(focused_)}});
}

void Window::closeRequested() {
  if (!emit({{"type", "close"}}) && closed_)
    closed_();
}

bool Window::step(const Node &node, double value) {
  const double now = node.number(tag::valueNow);
  if (value == now || node.flag(tag::disabled))
    return false;
  focusByTool(node.key());
  return key({.name = value > now ? "ArrowRight" : "ArrowLeft", .repeat = false, .modifiers = {}});
}

void Window::focusByTool(std::uint32_t key) {
  moveFocus(key, false);
  emit({{"type", "focus"}, {"key", nodeKey(key)}});
}

bool Window::act(const std::string &name, const compositor::Point &at, double value) {
  if (name == "wheel")
    return root_->wheel({.at = at, .down = value});
  if (name == "type")
    return type(std::string(1, static_cast<char>(value)));
  if (name == "close") {
    closeRequested();
    return true;
  }
  if (name == "activate") {
    const auto button = std::ranges::find_if(*nodes_, [](const Node &node) { return node.text(tag::role) == "button"; });
    if (button != nodes_->end())
      activate(button->key());
    return button != nodes_->end();
  }
  pointer({.kind = name == "press" ? Pointer::down : name == "drag" ? Pointer::move : Pointer::up,
           .at = at,
           .buttons = name == "release" ? 0U : 1U,
           .modifiers = {}});
  return true;
}
} // namespace lc::desktop
