#pragma once
#include <algorithm>
#include <array>
#include <cstdint>
#include <memory>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <vector>

class SkCanvas;
class SkPaint;

namespace lc {
struct TextRequest {
  std::string text;
  std::vector<std::string> families;
  std::string align = "left";
  double width = 0, size = 16, lineHeight = 1, tracking = 0, weight = 0;
  uint32_t maxLines = 0;
  bool kerning = true, upper = false, rich = false, ellipsis = false, selection = false;
};

using TextRect = std::array<float, 4>;
struct TextLine {
  uint32_t start;
  float y, height;
  std::vector<float> positions;
};

struct TextRun {
  float width = 0, height = 0;
  // Only selection runs retain UTF-16 offsets. Wrapped lines share a boundary:
  // the caret there belongs to the beginning of the next line.
  std::vector<TextLine> lines;
  virtual ~TextRun() = default;
  virtual void paint(SkCanvas &, const SkPaint &, const SkPaint &) const = 0;

  std::vector<float> carets() const {
    std::vector<float> result;
    for (const auto &line : lines) {
      result.resize(line.start);
      result.insert(result.end(), line.positions.begin(), line.positions.end());
    }
    return result;
  }

  std::vector<TextRect> range(uint32_t start, uint32_t end) const {
    if (end < start)
      std::swap(start, end);
    std::vector<TextRect> result;
    if (lines.empty())
      return result;
    if (start == end) {
      for (auto it = lines.rbegin(); it != lines.rend(); ++it)
        if (start >= it->start) {
          auto at = std::min<size_t>(start - it->start, it->positions.size() - 1);
          result.push_back({it->positions[at], it->y, 0, it->height});
          break;
        }
      return result;
    }
    for (const auto &line : lines) {
      const auto first = std::max(start, line.start);
      const auto last = std::min<size_t>(end, line.start + line.positions.size() - 1);
      if (first >= last)
        continue;
      const auto a = line.positions[first - line.start], b = line.positions[last - line.start];
      result.push_back({std::min(a, b), line.y, std::max(a, b) - std::min(a, b), line.height});
    }
    return result;
  }
};

using RunPtr = std::shared_ptr<const TextRun>;
using RunTable = std::unordered_map<uint32_t, RunPtr>;
RunPtr shapeText(const TextRequest &request);

// Per-surface handles fit exactly in Float32 command records. Do not alias a
// released handle: a retained layer may outlive its registration.
class TextStore {
  RunTable runs_;
  uint32_t next_ = 0;

public:
  uint32_t add(RunPtr run) {
    if (!run || next_ == 0xffffff)
      throw std::runtime_error("Native text handle limit reached");
    runs_.emplace(++next_, std::move(run));
    return next_;
  }
  const RunTable &runs() const { return runs_; }
  RunPtr get(uint32_t id) const {
    auto it = runs_.find(id);
    if (it == runs_.end())
      throw std::runtime_error("Unknown native text run");
    return it->second;
  }
  void release(uint32_t id) { runs_.erase(id); }
  void clear() { runs_.clear(); }
};
} // namespace lc
