// A GTK 4 window: it shows the compositor's pictures with GTK's own text fields above them.
#pragma once

#include "desktop/window.hpp"
#include "widgets.hpp"

#include <optional>
#include <set>

namespace lc::desktop {
class GtkHostWindow final : public Window {
public:
  explicit GtkHostWindow(const Options &options);
  GtkHostWindow(const GtkHostWindow &) = delete;
  GtkHostWindow &operator=(const GtkHostWindow &) = delete;
  ~GtkHostWindow() override;

  void refresh() override;
  /** Calls `refreshed` of `root()` at the next frame of the display. */
  void awaitRefresh();
  void cursor(const std::string &name) override;
  void announce(const std::string &text) override;
  bool type(const std::string &text) override;
  [[nodiscard]] std::pair<compositor::Point, std::string> shownField() override;

protected:
  void show() override;
  void focusField(std::uint32_t key, bool select) override;

private:
  /** One semantic node as a widget: an accessibility node, or a clip with a text field. */
  struct Item {
    Owned<GtkWidget> widget;
    GtkAccessibleRole role = GTK_ACCESSIBLE_ROLE_GROUP;
    /** A GtkEntry, or a GtkTextView in `scroller`. Null for a node without a text field. */
    GtkWidget *field = nullptr, *scroller = nullptr;
    /** The widget that takes the keys: the field, or the part of it that holds the text. */
    GtkWidget *text = nullptr;
    /** An input method is at work in it. */
    bool composing = false;
    /** The most UTF-16 units that a user may write, if there is a limit. */
    std::optional<std::size_t> longest;
  };

  Paint paint_;
  GtkWindow *window_ = nullptr;
  GtkWidget *surface_ = nullptr;
  Owned<GtkCssProvider> styles_;
  std::string css_;
  Owned<GdkTexture> picture_;
  std::map<std::uint32_t, Item> items_;
  /** The keys that are down, by their place on the keyboard. */
  std::set<guint> down_;
  guint fading_ = 0;
  /** The callback for the next frame of the display, or zero. */
  guint waiting_ = 0;

  void draw(GtkSnapshot *snapshot);
  void arrange(int width, int height);
  void fade();
  void watchSize();

  [[nodiscard]] bool fits(const Item &item, const Node &node) const;
  Item makeNode(const Node &node);
  Item makeField(const Node &node);
  void describe(Item &item, const Node &node);
  void fill(Item &item, const Node &node);
  void drop(std::uint32_t key);
  void style();
  /** The node whose widget, or a part of it, this is. Zero if there is none. */
  [[nodiscard]] std::uint32_t keyOf(GtkWidget *widget) const;

  bool handle(GdkEvent *event);
  [[nodiscard]] std::optional<compositor::Point> place(GdkEvent *event) const;
  bool pressed(guint value, guint code, GdkModifierType state);
  /** What a field does with a key that the application leaves alone. */
  void declined(std::uint32_t key, const std::string &name, bool shift);
};
} // namespace lc::desktop
