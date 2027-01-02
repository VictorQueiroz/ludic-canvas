// A window of a desktop host, without the platform's own part. What a user does goes to the compositor or to the
// application, which has a thread of its own and is never waited for.
#pragma once

#include "compositor/picture-root.hpp"
#include "event.hpp"
#include "semantics.hpp"

#include <functional>
#include <mutex>
#include <optional>

namespace lc::desktop {
/** The size of a surface, for any thread. */
struct Extent {
  std::mutex mutex;
  /** In points. */
  double width = 0, height = 0;
  double scale = 1;
};
/** How often the user has changed each text field. */
using Edits = std::map<std::uint32_t, std::uint64_t>;

struct Pointer {
  enum Kind : std::uint8_t { down, move, up };
  Kind kind = move;
  compositor::Point at;
  /** As in a browser: 0 is the left button, 1 the middle one, 2 the right one. */
  int button = 0;
  /** As in a browser: one bit for each button that is down. */
  unsigned buttons = 0;
  Modifiers modifiers;
};
struct Key {
  /** As `key` of a browser's event. */
  std::string name;
  bool repeat = false;
  Modifiers modifiers;
};

class Window {
public:
  /** `edit` counts this field's edits, or is zero. `declined` runs on the window's thread, if the application leaves
   * the event alone. */
  using Send = std::function<void(Event event, std::uint64_t edit, std::function<void()> declined)>;
  struct Options {
    std::string title;
    double width = 0, height = 0;
    compositor::PictureOptions pictures;
    Send send;
    /** The user has closed a window whose application does not listen. The window goes soon after, and waits for
     * nobody. */
    std::function<void()> closed = nullptr;
  };
  explicit Window(const Options &options);
  Window(const Window &) = delete;
  Window &operator=(const Window &) = delete;
  virtual ~Window() = default;

  // For any thread, while the window exists.
  [[nodiscard]] compositor::PictureRoot &root() { return *root_; }
  /** For an application that can outlast the window: its user can close it at any time. */
  [[nodiscard]] const std::shared_ptr<compositor::PictureRoot> &sharedRoot() const { return root_; }
  [[nodiscard]] const std::shared_ptr<Extent> &extent() const { return extent_; }

  // For the window's thread, as all that follows.
  void listen(bool listens) { listens_ = listens; }
  /** `seen` are the edits that the application knew of. */
  void sync(std::shared_ptr<const Nodes> nodes, Edits seen);
  /** Moves the focus and selects the text. It does not tell the application, which knows. */
  void moveFocus(std::uint32_t key, bool select);
  /** A picture waits in `root()`. Its fields move when it is taken. */
  virtual void refresh() = 0;
  /** Calls `refreshed` of `root()` once, when the display is ready for another picture. */
  virtual void awaitRefresh() = 0;
  virtual void cursor(const std::string &name) = 0;
  virtual void announce(const std::string &text) = 0;

  // For a test.
  /** As its user would type into the field that has the focus. False if none has. */
  virtual bool type(const std::string &text) = 0;
  /** Where the first text field shows, and what it holds. */
  [[nodiscard]] virtual std::pair<compositor::Point, std::string> shownField() = 0;
  bool act(const std::string &name, const compositor::Point &at, double value);

protected:
  /** Makes the platform's fields and accessibility tree match `nodes()`. */
  virtual void show() = 0;
  /** Zero is the surface itself. */
  virtual void focusField(std::uint32_t key, bool select) = 0;

  [[nodiscard]] const Nodes &nodes() const { return *nodes_; }
  [[nodiscard]] const Node *find(std::uint32_t key) const;
  [[nodiscard]] bool listens() const { return listens_; }
  [[nodiscard]] std::uint32_t focused() const { return focused_; }
  /** Whether changes of a field come from here and not from the user. */
  [[nodiscard]] bool syncing() const { return syncing_; }
  /** Whether the user has typed what the application has yet to see. Its value for the field is then out of date. */
  [[nodiscard]] bool ahead(std::uint32_t key) const;
  /** Where the field's own text begins, in points of the surface, in the picture that shows. */
  [[nodiscard]] compositor::Box fieldBox(const Node &node) const;
  void resized(double width, double height, double scale);

  // What the user does.
  /** False without an application that listens. */
  bool emit(Event event, std::uint64_t edit = 0, std::function<void()> declined = nullptr);
  void pointer(const Pointer &pointer);
  /** The system has taken the pointer away, and no button will go up. Nothing happens if none was down. */
  void interrupted();
  void left() { emit({{"type", "leave"}}); }
  void wheel(const compositor::WheelTurn &turn, const Modifiers &modifiers);
  bool key(const Key &key, std::function<void()> declined = nullptr);
  void edited(std::uint32_t key, const std::string &value, bool composing);
  /** The user has moved the focus. */
  void focusChanged(std::uint32_t key);
  /** The caret of the focused field moves. */
  void navigated();
  /** Whether the window has come to the front. */
  void activated(bool active);
  void activate(std::uint32_t key) { emit({{"type", "activate"}, {"key", nodeKey(key)}}); }
  /** The application decides, if it listens. */
  void closeRequested();
  /** As the user would move a slider to this value: one step towards it. False if it is there. */
  bool step(const Node &node, double value);
  /** An accessibility tool moves the focus. */
  void focusByTool(std::uint32_t key);

private:
  std::shared_ptr<Extent> extent_ = std::make_shared<Extent>();
  std::shared_ptr<const Nodes> nodes_ = std::make_shared<Nodes>();
  Send send_;
  std::function<void()> closed_;
  Edits typed_, seen_;
  std::uint32_t focused_ = 0;
  bool listens_ = false, syncing_ = false;
  /** The last place of a pointer whose press the application knows of. */
  std::optional<compositor::Point> pressed_;
  std::shared_ptr<compositor::PictureRoot> root_;
};
} // namespace lc::desktop
