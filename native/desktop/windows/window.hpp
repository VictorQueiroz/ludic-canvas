// A window of the Windows host: pictures of the compositor with Windows' own text fields over them.
#pragma once

#include "desktop/window.hpp"
#include "access.hpp"
#include "display-clock.hpp"

#include <optional>
#include <string_view>

namespace lc::desktop {
class Win32Window final : public Window, private AccessHost {
public:
  /** The clock must outlive the calls of `awaitRefresh`. */
  Win32Window(const Options &options, DisplayClock &clock);
  Win32Window(const Win32Window &) = delete;
  Win32Window &operator=(const Win32Window &) = delete;
  ~Win32Window() override;

  void refresh() override;
  void awaitRefresh() override { clock_.ask(sharedRoot()); }
  void cursor(const std::string &name) override;
  void announce(const std::string &text) override;
  bool type(const std::string &text) override;
  std::pair<compositor::Point, std::string> shownField() override;

protected:
  void show() override;
  void focusField(std::uint32_t key, bool select) override;

private:
  struct Font {
    void operator()(HFONT font) const { DeleteObject(font); }
  };
  struct Brush {
    void operator()(HBRUSH brush) const { DeleteObject(brush); }
  };
  struct Field {
    HWND handle = nullptr;
    /** The parts of its window style that cannot change. */
    DWORD style = 0;
    /** What tools call it. */
    std::optional<std::string> label;
    /** What its font was made from. */
    std::wstring family;
    int size = 0;
    std::unique_ptr<std::remove_pointer_t<HFONT>, Font> font;
    /** The height of one line, in pixels. */
    int line = 0;
    COLORREF color = 0;
    /** The most UTF-16 units that a user may write, if there is a limit. */
    std::optional<std::size_t> longest;
    /** That limit is zero: the user can only take text away. */
    bool closed = false;
    /** An input method is at work in it. */
    bool composing = false;
    /** The application has last heard of a text that the input method could still change. */
    bool drafted = false;
    /** The first half of a character had no room, so the second has none either. */
    bool refused = false;
    /** Its text is being replaced. Windows tells of the deletion first, and of the new text after it. */
    bool replacing = false;
  };

  DisplayClock &clock_;
  HWND window_ = nullptr;
  HCURSOR cursor_;
  /** The newest picture, and the same with the scrollbars. Blue comes first, from the top. */
  std::vector<std::uint32_t> picture_, frame_;
  int width_ = 0, height_ = 0;
  /** The frame, as the background of the text fields. */
  std::unique_ptr<std::remove_pointer_t<HBRUSH>, Brush> behind_;
  std::map<std::uint32_t, Field> fields_;
  std::unique_ptr<AccessTree> tree_;
  /** The pointer is over the window, and Windows tells when it leaves. */
  bool inside_ = false;

  static LRESULT CALLBACK receive(HWND window, UINT message, WPARAM wide, LPARAM narrow);
  static LRESULT CALLBACK receiveField(HWND field, UINT message, WPARAM wide, LPARAM narrow, UINT_PTR key,
                                       DWORD_PTR self);
  /** Nothing if Windows should do what it does. */
  std::optional<LRESULT> handle(UINT message, WPARAM wide, LPARAM narrow);
  std::optional<LRESULT> handleField(std::uint32_t key, UINT message, WPARAM wide, LPARAM narrow);
  void mouse(Pointer::Kind kind, int button, WPARAM wide, LPARAM narrow);
  void turn(bool across, WPARAM wide, LPARAM narrow);
  bool pressed(WPARAM wide, LPARAM narrow);
  /** What a field does with a Tab that the application leaves alone. */
  void declined(std::uint32_t key, bool shift);

  void watchSize();
  void compose();
  void paint();
  void place();
  void make(Field &field, const Node &node);
  void fill(Field &field, const Node &node);
  /** Lets in as much text as the node allows. Windows counts a line's end as two characters. */
  static void limit(const Field &field);
  /** How many UTF-16 units fit in place of the selection of a field with a limit. */
  static std::size_t room(const Field &field);
  /** Whether the user may write in it, up to a limit. */
  static bool limited(const Field &field);
  /** Replaces the selection, as one change that can be undone. */
  void put(Field &field, std::wstring_view text);
  /** Pastes as much as fits. False leaves it to Windows. */
  bool paste(Field &field);

  [[nodiscard]] HWND handle() const override { return window_; }
  [[nodiscard]] const Nodes &accessNodes() const override { return nodes(); }
  [[nodiscard]] std::uint32_t accessFocus() const override { return Window::focused(); }
  [[nodiscard]] double accessScale() const override;
  void accessPress(std::uint32_t key) override { activate(key); }
  bool accessChange(std::uint32_t key, double value) override;
  void accessSelect(std::uint32_t key) override { focusByTool(key); }
};
} // namespace lc::desktop
