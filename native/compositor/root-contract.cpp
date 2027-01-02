// What a window shows around its pictures: fields, scrollbars and wheels. Without a graphics card.
#include "check.hpp"
#include "root-model.hpp"

namespace {
using namespace lc::compositor;
using lc::test::expect;

/** A region of 200 by 100 points with 400 points of content, at twice as many pixels. */
struct Example {
  RootModel model;
  Example() {
    model.scale(2);
    model.regions({{.layer = 7, .viewport = {0, 0, 200, 100}, .content = 400}});
    model.place(1, {{.key = 3, .layer = 7, .at = {10, 50}}, {.key = 4, .layer = 0, .at = {10, 150}}});
  }
  /** Shows a picture in which the region is scrolled this many points. */
  void show(std::uint64_t sequence, double offset, double now = 0) {
    model.show({.sequence = sequence, .offsets = {{7, offset * 2}}}, now);
  }
};

void fields() {
  Example example;
  auto &model = example.model;
  expect(!model.field(3));
  example.show(1, 0);
  expect(model.field(3) == Point{10, 50} && model.field(4) == Point{10, 150} && !model.field(5));
  // Only what is inside the region moves with it.
  example.show(1, 30);
  expect(model.field(3) == Point{10, 20} && model.field(4) == Point{10, 150});
  // A place belongs to its picture, and not to the one before.
  model.place(2, {{.key = 3, .layer = 7, .at = {10, 90}}});
  expect(model.field(3) == Point{10, 20});
  example.show(2, 30);
  expect(model.field(3) == Point{10, 60} && !model.field(4));
  // For a picture that already shows.
  model.place(2, {{.key = 3, .layer = 0, .at = {1, 2}}});
  expect(model.field(3) == Point{1, 2});
  // A window can skip pictures.
  model.place(3, {{.key = 3, .layer = 0, .at = {3, 3}}});
  model.place(4, {{.key = 3, .layer = 0, .at = {4, 4}}});
  example.show(9, 0);
  expect(model.field(3) == Point{4, 4});
}

void wheels() {
  Example example;
  auto &model = example.model;
  const Point inside{50, 50};
  // Nothing shows yet.
  expect(!model.wheel({.at = inside, .down = 10}, 0));
  example.show(1, 0);
  const auto turn = model.wheel({.at = inside, .down = 10}, 5);
  expect(turn && turn->layer == 7 && turn->distance == 20 && turn->time == 5);
  const auto lines = model.wheel({.at = inside, .down = 1, .lines = true}, 0);
  expect(lines && lines->distance == 64);
  // Parts of a pixel add up.
  const auto first = model.wheel({.at = inside, .down = 0.2}, 0), second = model.wheel({.at = inside, .down = 0.2}, 0);
  expect(first && first->distance == 0 && second && second->distance == 1);
  expect(!model.wheel({.at = {50, 120}, .down = 10}, 0));
  expect(!model.wheel({.at = inside, .down = 10, .control = true}, 0));
  // Sideways belongs to the application, where there is something to scroll.
  expect(model.wheel({.at = inside, .across = 20, .down = 10}, 0).has_value());
  model.regions({{.layer = 7, .viewport = {0, 0, 200, 100}, .content = 400, .sideways = true}});
  expect(!model.wheel({.at = inside, .across = 20, .down = 10}, 0));
  expect(!model.wheel({.at = inside, .down = 10, .shift = true}, 0));
  expect(model.wheel({.at = inside, .down = 10}, 0).has_value());
}

void scrollbars() {
  Example example;
  auto &model = example.model;
  expect(model.bars(0).empty() && !model.press({193, 10}, 0));
  example.show(1, 0);
  const auto start = model.bars(0);
  expect(start.size() == 1 && start[0].box == Box{189, 2, 8, 21} && start[0].opacity == 1);
  // It rests, fades and goes.
  expect(model.bars(625).size() == 1 && model.bars(625)[0].opacity == 0.5 && model.bars(750).empty());
  expect(!model.press({193, 10}, 750));
  example.show(1, 300, 1000);
  const auto end = model.bars(1000);
  expect(end.size() == 1 && end[0].box == Box{189, 77, 8, 21});
  // It follows the pointer from where it was taken, to both ends.
  expect(!model.press({100, 80}, 1000) && !model.drag({193, 50}, 1000));
  expect(model.press({193, 77}, 1000));
  const auto top = model.drag({193, -50}, 1100), bottom = model.drag({193, 500}, 1200);
  expect(top && top->layer == 7 && top->offset == 0 && bottom && bottom->offset == 600 && bottom->time == 1200);
  // While it is held it does not fade.
  expect(model.bars(9000).size() == 1 && model.bars(9000)[0].opacity == 1);
  expect(model.release(9000) && !model.release(9000));
  expect(model.bars(9400).size() == 1 && model.bars(9750).empty());
  // Without anything to scroll there is none.
  model.regions({{.layer = 8, .viewport = {0, 0, 200, 100}, .content = 100}});
  example.show(2, 0, 10000);
  expect(model.bars(10000).empty());
  // A region that goes lets go of its scrollbar.
  model.regions({{.layer = 7, .viewport = {0, 0, 200, 100}, .content = 400}});
  example.show(3, 0, 11000);
  expect(model.press({193, 10}, 11000));
  model.regions({});
  expect(!model.drag({193, 50}, 11000) && !model.release(11000));
}
} // namespace

int main() {
  fields();
  wheels();
  scrollbars();
  return lc::test::failures == 0 ? 0 : 1;
}
