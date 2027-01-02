// The last good picture and everything that moves in it. No thread, clock or graphics.
#pragma once

#include "messages.hpp"
#include "scroll.hpp"

#include <map>
#include <ranges>
#include <set>
#include <utility>

namespace lc::compositor {
/** An image on the graphics card. Whoever created it frees it when the last owner lets go. */
struct Texture {
  unsigned name = 0;
  int width = 0, height = 0;
};
using Image = std::shared_ptr<const Texture>;

/** A text run of the platform. This compositor draws glyphs from atlases, so no run is ever known. */
struct NoRun {
  std::span<const float> fragments;
};

class Scene {
public:
  using Reader = FrameReader<Image, std::shared_ptr<const NoRun>>;
  using Record = std::span<const float, commandStride>;

  Scene() = default;
  // The channels refer to this scene's layers.
  Scene(const Scene &) = delete;
  Scene &operator=(const Scene &) = delete;
  ~Scene() = default;

  /** Applies all of a commit, or none of it. */
  Refusal apply(const Commit &commit, const Reader::Images &images, std::vector<Result> &results);
  void input(const ScrollBy &, std::vector<Result> &results);
  void input(const ScrollTo &, std::vector<Result> &results);
  void input(const Fling &, std::vector<Result> &results);
  void input(const ReduceMotion &, std::vector<Result> &results);
  /** Forgets the picture, its motion and its images. */
  void clear();
  /** The layers that pictures leave out. */
  void omit(std::span<const std::uint32_t> layers) { omitted_ = {layers.begin(), layers.end()}; }
  /** Moves everything to a time. */
  void advance(double now, std::vector<Result> &results);

  [[nodiscard]] bool moving() const;
  [[nodiscard]] std::span<const float> commands() const { return picture_.commands; }
  [[nodiscard]] const std::vector<Image> &images() const { return picture_.images; }
  [[nodiscard]] const Size &size() const { return size_; }
  [[nodiscard]] bool contains(std::uint32_t layer) const { return picture_.layers.contains(layer); }
  [[nodiscard]] bool omits(std::uint32_t layer) const { return omitted_.contains(layer); }
  /** Where the records inside a layer of the current picture start. */
  [[nodiscard]] std::size_t start(std::uint32_t layer) const { return picture_.layers.at(layer).start; }
  /** The sequence of the picture, or zero. */
  [[nodiscard]] std::uint64_t shown() const { return shown_; }
  /** Every layer that scrolls. */
  [[nodiscard]] auto scrolled() const { return scrolls_ | std::views::keys | std::views::keys; }
  /** Where the records of a layer in the current picture end. */
  [[nodiscard]] std::size_t end(std::uint32_t layer) const { return picture_.layers.at(layer).end; }
  /** The value to draw for a layer, given its header. */
  [[nodiscard]] float value(Record header, Property property) const;
  /** As above, for a layer of the current picture. */
  [[nodiscard]] std::optional<float> presented(std::uint32_t layer, Property property) const;
  /** One while the layer exists, for the motion channels. */
  [[nodiscard]] std::uint32_t generation(std::uint32_t layer) const {
    return picture_.layers.contains(layer) ? 1 : 0;
  }

private:
  using Region = std::pair<std::uint32_t, Axis>;
  Reader::Picture picture_;
  std::uint64_t shown_ = 0;
  bool reduced_ = false;
  /** Something in the picture follows the clock by itself. */
  bool clocked_ = false;
  Size size_;
  engine::motion::BasicChannels<Scene> channels_{*this};
  std::map<Region, Scroll> scrolls_;
  std::set<std::uint32_t> omitted_;

  [[nodiscard]] Record header(const Reader::Picture &picture, std::uint32_t layer) const;
  void regions(const Commit &commit, std::vector<Result> &results);
  void report(std::vector<Result> &results);
  template <class Change>
  void scroll(std::uint32_t layer, Axis axis, double time, std::vector<Result> &results, const Change &change);
};
} // namespace lc::compositor
