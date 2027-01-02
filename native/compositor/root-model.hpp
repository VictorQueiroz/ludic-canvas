// What a root's window shows around its pictures: where the text fields belong, the scrollbars, and which
// region a wheel turns. For a window that shows finished pictures on its own thread.
#pragma once

#include "messages.hpp"

#include <deque>
#include <map>
#include <mutex>

namespace lc::compositor {
struct Point {
  double x = 0, y = 0;
  bool operator==(const Point &) const = default;
};
struct Box {
  double x = 0, y = 0, width = 0, height = 0;
  bool operator==(const Box &) const = default;
  [[nodiscard]] bool contains(const Point &at) const {
    return at.x >= x && at.x < x + width && at.y >= y && at.y < y + height;
  }
};
/** Where a text field belongs in a picture, in points, if its region is not scrolled. */
struct FieldSpot {
  std::uint32_t key = 0;
  /** The scroll region's layer that the field is in, or zero. */
  std::uint32_t layer = 0;
  Point at;
};
/** A region that scrolls without its application, in points. Regions do not overlap. */
struct ScrollArea {
  std::uint32_t layer = 0;
  Box viewport;
  double content = 0;
  /** What is scrolled sideways belongs to the application. */
  bool sideways = false;
};
/** A wheel's turn. Positive goes further into the content. */
struct WheelTurn {
  Point at;
  double across = 0, down = 0;
  /** The distances are lines, not points. */
  bool lines = false;
  bool shift = false, control = false;
};
/** What a picture shows, without its pixels. */
struct Shown {
  std::uint64_t sequence = 0;
  /** In pixels, for each scrolled layer. */
  std::map<std::uint32_t, double> offsets;
};
struct Scrollbar {
  Box box;
  double opacity = 1;
};

/** Times are milliseconds on the clock of the messages. Any thread may call it. */
class RootModel {
public:
  // From the application.
  /** Every field of a commit and of those after it. They move when its picture shows. */
  void place(std::uint64_t sequence, std::vector<FieldSpot> fields);
  void regions(std::vector<ScrollArea> regions);

  // From the window.
  /** Pixels for each point. */
  void scale(double scale);
  void show(Shown shown, double now);
  /** Where a field is in the picture that shows, or nothing if no picture has it. */
  [[nodiscard]] std::optional<Point> field(std::uint32_t key) const;
  [[nodiscard]] std::vector<Scrollbar> bars(double now) const;
  /** What the compositor has to do. Nothing for a turn that belongs to the application. Without a distance, the
   * turn is less than a pixel so far. */
  [[nodiscard]] std::optional<ScrollBy> wheel(const WheelTurn &turn, double now);
  /** Takes hold of a scrollbar. False if none shows there. */
  [[nodiscard]] bool press(const Point &at, double now);
  /** Moves the scrollbar that is held, if one is. */
  [[nodiscard]] std::optional<ScrollTo> drag(const Point &at, double now) const;
  /** False if none was held. */
  bool release(double now);

private:
  struct Bar {
    double offset = 0, since = 0;
  };
  mutable std::mutex mutex_;
  /** Each waits for its picture. */
  std::deque<std::pair<std::uint64_t, std::vector<FieldSpot>>> waiting_;
  std::map<std::uint32_t, FieldSpot> places_;
  std::vector<ScrollArea> regions_;
  std::map<std::uint32_t, Bar> bars_;
  Shown shown_;
  double scale_ = 1;
  /** The scrollbar that is held, and where between its ends. */
  std::uint32_t held_ = 0;
  double grip_ = 0;
  /** What a wheel has turned since the last whole pixel. */
  std::uint32_t turned_ = 0;
  double turn_ = 0;

  // All of these with the lock.
  void settle();
  [[nodiscard]] const ScrollArea *region(std::uint32_t layer) const;
  [[nodiscard]] const ScrollArea *region(const Point &at) const;
  [[nodiscard]] double offset(std::uint32_t layer) const;
  [[nodiscard]] double opacity(std::uint32_t layer, double now) const;
};
} // namespace lc::compositor
