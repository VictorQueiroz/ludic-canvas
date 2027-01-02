// The semantic nodes of a window for UI Automation, which screen readers and tests use. Text fields are not
// here: Windows describes its own controls.
#pragma once

#include "desktop/semantics.hpp"
#include "text.hpp"

#include <ole2.h>
#include <uiautomation.h>

#include <map>
#include <memory>

namespace lc::desktop {
/** What the tree needs of its window. Everything is for the window's thread, where Windows makes its calls. */
class AccessHost {
public:
  AccessHost() = default;
  AccessHost(const AccessHost &) = delete;
  AccessHost &operator=(const AccessHost &) = delete;
  virtual ~AccessHost() = default;
  [[nodiscard]] virtual HWND handle() const = 0;
  [[nodiscard]] virtual const Nodes &accessNodes() const = 0;
  [[nodiscard]] virtual std::uint32_t accessFocus() const = 0;
  [[nodiscard]] virtual double accessScale() const = 0;
  virtual void accessPress(std::uint32_t key) = 0;
  virtual bool accessChange(std::uint32_t key, double value) = 0;
  virtual void accessSelect(std::uint32_t key) = 0;
};

class AccessTree {
public:
  explicit AccessTree(AccessHost &host);
  AccessTree(const AccessTree &) = delete;
  AccessTree &operator=(const AccessTree &) = delete;
  /** Tools can keep nodes for longer. Those answer that they are gone. */
  ~AccessTree();
  /** The answer to WM_GETOBJECT. */
  LRESULT answer(WPARAM wide, LPARAM narrow);
  /** Tells tools what has changed since the last call. */
  void changed();
  void focused(std::uint32_t key);
  void announce(const std::string &text);
  /** Gives one of Windows' own controls a name. */
  static void name(HWND control, const std::string &label);

private:
  struct Seen {
    std::string label;
    bool checked = false, selected = false, disabled = false;
    double value = 0;
    std::uint32_t parent = 0;
    bool operator==(const Seen &) const = default;
  };
  std::shared_ptr<AccessHost *> link_;
  std::map<std::uint32_t, Seen> seen_;
};
} // namespace lc::desktop
