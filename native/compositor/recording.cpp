#include "recording.hpp"

#include <algorithm>

namespace lc::compositor {
namespace motion = engine::motion;
namespace {
class Words {
public:
  explicit Words(std::span<const float> words) : left_(words) {}
  [[nodiscard]] bool empty() const { return left_.empty(); }
  /** False once more was read than there is. */
  [[nodiscard]] bool good() const { return good_; }
  std::span<const float> take(std::size_t count) {
    good_ = good_ && count <= left_.size();
    if (!good_)
      return {};
    const auto taken = left_.first(count);
    left_ = left_.subspan(count);
    return taken;
  }
  float number() {
    const auto word = take(1);
    return word.empty() ? 0 : word.front();
  }
  std::uint32_t whole() {
    const float word = number();
    good_ = good_ && word >= 0 && word < 0x1000000;
    return good_ ? static_cast<std::uint32_t>(word) : 0;
  }

private:
  std::span<const float> left_;
  bool good_ = true;
};

Message image(Words &words) {
  AddImage image{.id = words.whole(), .width = 0, .height = 0, .pixels = {}};
  const auto width = words.whole(), height = words.whole();
  image.width = static_cast<int>(width);
  image.height = static_cast<int>(height);
  const auto pixels = words.take(std::size_t{width} * height * 4);
  image.pixels.reserve(pixels.size());
  for (const float channel : pixels)
    image.pixels.push_back(static_cast<std::uint8_t>(channel));
  return image;
}

Message commit(Words &words) {
  Commit commit;
  commit.sequence = words.whole();
  commit.time = words.number();
  const auto width = words.whole(), height = words.whole();
  commit.size = {.width = static_cast<float>(width),
                 .height = static_cast<float>(height),
                 .pixelWidth = static_cast<int>(width),
                 .pixelHeight = static_cast<int>(height)};
  for (auto left = words.whole(); left > 0 && words.good(); left--)
    commit.images.push_back(words.whole());
  for (auto left = words.whole(); left > 0 && words.good(); left--) {
    Animation animation{.layer = words.whole()};
    animation.property = static_cast<Property>(words.whole());
    animation.from = words.number();
    animation.target = words.number();
    motion::SpringSpec spring;
    spring.response = words.number();
    spring.dampingFraction = words.number();
    animation.spec = motion::Spec{spring};
    commit.animations.push_back(animation);
  }
  for (auto left = words.whole(); left > 0 && words.good(); left--) {
    ScrollRegion region{.layer = words.whole()};
    region.limit = words.number();
    commit.scrolls.push_back(region);
  }
  const auto commands = words.take(words.whole());
  commit.commands.assign(commands.begin(), commands.end());
  return commit;
}
} // namespace

bool play(std::span<const float> recording, Compositor &compositor) {
  Words words(recording);
  while (!words.empty()) {
    Message message;
    switch (words.whole()) {
    case 1:
      message = image(words);
      break;
    case 2:
      message = commit(words);
      break;
    case 3: {
      Fling fling{.layer = words.whole()};
      fling.velocity = words.number();
      fling.time = words.number();
      message = fling;
      break;
    }
    case 4:
      message = Present{words.number()};
      break;
    default:
      return false;
    }
    if (!words.good())
      return false;
    compositor.receive(std::move(message));
    if (std::ranges::any_of(compositor.drain(), [](const Result &result) {
          return std::holds_alternative<Refused>(result) || std::holds_alternative<Failed>(result);
        }))
      return false;
  }
  return true;
}
} // namespace lc::compositor
