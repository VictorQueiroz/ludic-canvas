#include "window.hpp"

#include <commctrl.h>
#include <imm.h>
#include <windowsx.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <set>
#include <stdexcept>
#include <string_view>
#include <system_error>
#include <utility>

namespace lc::desktop {
namespace {
constexpr UINT_PTR fading = 1;
constexpr UINT frameTime = 16;
/** As the other hosts show a window without a picture. */
constexpr std::uint32_t background = 0xFF101620;
constexpr DWORD windowStyle = WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN;

[[noreturn]] void fail(const char *what) {
  throw std::system_error(static_cast<int>(GetLastError()), std::system_category(), what);
}

/** A key that is held down sends its message again and again. */
bool repeats(LPARAM details) { return (static_cast<std::size_t>(details) & 0x40000000U) != 0; }

bool down(int key) { return GetKeyState(key) < 0; }
Modifiers modifiers() {
  return {.shift = down(VK_SHIFT),
          .control = down(VK_CONTROL),
          .alt = down(VK_MENU),
          .meta = down(VK_LWIN) || down(VK_RWIN)};
}

/** As `key` of a browser's event. Empty for a key that only changes others. */
std::string keyName(WPARAM key, LPARAM details) {
  static const std::map<WPARAM, const char *> names{
      {VK_TAB, "Tab"},       {VK_RETURN, "Enter"},     {VK_ESCAPE, "Escape"}, {VK_BACK, "Backspace"},
      {VK_DELETE, "Delete"}, {VK_HOME, "Home"},        {VK_END, "End"},       {VK_PRIOR, "PageUp"},
      {VK_NEXT, "PageDown"}, {VK_LEFT, "ArrowLeft"},   {VK_RIGHT, "ArrowRight"}, {VK_UP, "ArrowUp"},
      {VK_DOWN, "ArrowDown"},
  };
  if (const auto found = names.find(key); found != names.end())
    return found->second;
  if (key >= VK_F1 && key <= VK_F12)
    return "F" + std::to_string(key - VK_F1 + 1);
  std::array<BYTE, 256> state{};
  if (GetKeyboardState(state.data()) == FALSE)
    return {};
  // Or the name of a shortcut's key would be a control character.
  if (!down(VK_RMENU))
    state.at(VK_CONTROL) = state.at(VK_LCONTROL) = state.at(VK_RCONTROL) = 0;
  std::array<wchar_t, 8> text{};
  constexpr UINT keepsDeadKeys = 4;
  const auto code = static_cast<UINT>(HIWORD(details)) & 0xFFU;
  const int length = ToUnicodeEx(static_cast<UINT>(key), code, state.data(), text.data(),
                                 static_cast<int>(text.size()), keepsDeadKeys, GetKeyboardLayout(0));
  if (length <= 0 || text.front() < L' ')
    return {};
  return narrow({text.data(), static_cast<std::size_t>(length)});
}

/** The first font of a CSS list. */
std::wstring fontOf(const std::string &names) {
  auto name = names.substr(0, names.find(','));
  std::erase_if(name, [](char each) { return each == '"' || each == '\''; });
  const auto first = name.find_first_not_of(' ');
  name = first == std::string::npos ? "" : name.substr(first, name.find_last_not_of(' ') + 1 - first);
  if (name.empty() || name == "sans-serif" || name == "system-ui")
    return L"Segoe UI";
  if (name == "monospace")
    return L"Consolas";
  if (name == "serif")
    return L"Times New Roman";
  // Windows takes names of at most 31 characters.
  return wide(name).substr(0, LF_FACESIZE - 1);
}

DWORD styleOf(const Node &node) {
  const auto &align = node.text(tag::editorTextStyleTextAlign);
  return static_cast<DWORD>(align == "center" ? ES_CENTER : align == "right" ? ES_RIGHT : ES_LEFT) |
         static_cast<DWORD>(node.flag(tag::editorMultiline) ? ES_MULTILINE | ES_AUTOVSCROLL | ES_WANTRETURN
                            : node.text(tag::editorType) == "password" ? ES_PASSWORD | ES_AUTOHSCROLL
                                                                       : ES_AUTOHSCROLL);
}

std::wstring rawText(HWND field) {
  std::wstring text(static_cast<std::size_t>(GetWindowTextLengthW(field)) + 1, L'\0');
  text.resize(static_cast<std::size_t>(GetWindowTextW(field, text.data(), static_cast<int>(text.size()))));
  return text;
}
/** With line ends as the application has them. */
std::string textOf(HWND field) {
  auto text = rawText(field);
  std::erase(text, L'\r');
  return narrow(text);
}
std::wstring withReturns(std::wstring_view value) {
  std::wstring result;
  for (const auto each : value) {
    if (each == L'\n')
      result += L'\r';
    if (each != L'\r')
      result += each;
  }
  return result;
}

/** The text on the clipboard, with line ends as the application has them. */
std::wstring pasted(HWND field) {
  std::wstring text;
  if (OpenClipboard(field) == FALSE)
    return text;
  if (auto *const data = GetClipboardData(CF_UNICODETEXT); data != nullptr)
    if (const auto *const letters = static_cast<const wchar_t *>(GlobalLock(data)); letters != nullptr) {
      const std::wstring_view all(letters, GlobalSize(data) / sizeof(wchar_t));
      text = all.substr(0, all.find(L'\0'));
      GlobalUnlock(data);
    }
  CloseClipboard();
  for (std::size_t at = 0; (at = text.find(L'\r', at)) != std::wstring::npos; at++)
    if (at + 1 < text.size() && text[at + 1] == L'\n')
      text.erase(at, 1);
    else
      text[at] = L'\n';
  return text;
}

int pixels(double points, double scale) { return static_cast<int>(std::lround(points * scale)); }

std::uint32_t mix(std::uint32_t under, double gray, double alpha) {
  std::uint32_t result = 0;
  for (unsigned shift = 0; shift < 32; shift += 8) {
    const double channel = (under >> shift) & 0xFFU;
    const double over = shift == 24 ? 255 : gray;
    result |= static_cast<std::uint32_t>(std::lround((over * alpha) + (channel * (1 - alpha)))) << shift;
  }
  return result;
}
} // namespace

Win32Window::Win32Window(const Options &options, DisplayClock &clock)
    : Window(options), clock_(clock), cursor_(LoadCursorW(nullptr, IDC_ARROW)) {
  auto *const program = GetModuleHandleW(nullptr);
  constexpr const wchar_t *name = L"LudicWindow";
  static const ATOM kind = [&] {
    WNDCLASSEXW description{};
    description.cbSize = sizeof(description);
    description.lpfnWndProc = receive;
    description.hInstance = program;
    description.lpszClassName = name;
    description.hIcon = LoadIconW(nullptr, IDI_APPLICATION);
    return RegisterClassExW(&description);
  }();
  if (kind == 0)
    fail("Cannot register a window class");
  // Every child is painted with the picture below it, and all of them show at once.
  window_ = CreateWindowExW(WS_EX_COMPOSITED, name, wide(options.title).c_str(), windowStyle, CW_USEDEFAULT,
                            CW_USEDEFAULT, 1, 1, nullptr, nullptr, program, this);
  if (window_ == nullptr)
    fail("Cannot open a window");
  tree_ = std::make_unique<AccessTree>(static_cast<AccessHost &>(*this));
  const auto dpi = GetDpiForWindow(window_);
  const double scale = accessScale();
  RECT box{0, 0, pixels(options.width, scale), pixels(options.height, scale)};
  AdjustWindowRectExForDpi(&box, windowStyle, FALSE, WS_EX_COMPOSITED, dpi);
  SetWindowPos(window_, nullptr, 0, 0, box.right - box.left, box.bottom - box.top,
               SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
  watchSize();
  ShowWindow(window_, SW_SHOWNORMAL);
}

Win32Window::~Win32Window() {
  tree_.reset();
  SetWindowLongPtrW(window_, GWLP_USERDATA, 0);
  for (const auto &[key, field] : fields_)
    RemoveWindowSubclass(field.handle, receiveField, key);
  // The fields go with it.
  DestroyWindow(window_);
}

double Win32Window::accessScale() const { return GetDpiForWindow(window_) / static_cast<double>(USER_DEFAULT_SCREEN_DPI); }

LRESULT CALLBACK Win32Window::receive(HWND window, UINT message, WPARAM wide, LPARAM narrow) {
  if (message == WM_NCCREATE) {
    const auto *const made = from<const CREATESTRUCTW *>(narrow);
    SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(made->lpCreateParams));
  }
  auto *const self = from<Win32Window *>(GetWindowLongPtrW(window, GWLP_USERDATA));
  // Messages come before the constructor has the window.
  if (self != nullptr && self->window_ == window && self->tree_)
    if (const auto answer = self->handle(message, wide, narrow))
      return *answer;
  return DefWindowProcW(window, message, wide, narrow);
}

LRESULT CALLBACK Win32Window::receiveField(HWND field, UINT message, WPARAM wide, LPARAM narrow, UINT_PTR key,
                                           DWORD_PTR self) {
  if (const auto answer = from<Win32Window *>(self)->handleField(static_cast<std::uint32_t>(key), message,
                                                                             wide, narrow))
    return *answer;
  return DefSubclassProc(field, message, wide, narrow);
}

std::optional<LRESULT> Win32Window::handle(UINT message, WPARAM wide, LPARAM narrow) {
  switch (message) {
  case WM_PAINT:
    paint();
    return 0;
  case WM_ERASEBKGND:
    return 1;
  case WM_SIZE:
    watchSize();
    place();
    return 0;
  case WM_DPICHANGED: {
    const auto &box = *from<const RECT *>(narrow);
    SetWindowPos(window_, nullptr, box.left, box.top, box.right - box.left, box.bottom - box.top,
                 SWP_NOZORDER | SWP_NOACTIVATE);
    watchSize();
    // The fields need fonts of another size.
    show();
    return 0;
  }
  case WM_TIMER:
    if (wide != fading)
      return {};
    compose();
    return 0;
  case WM_CLOSE:
    // The window goes when its surface does.
    closeRequested();
    return 0;
  case WM_ACTIVATE: {
    const bool active = LOWORD(wide) != WA_INACTIVE;
    activated(active);
    if (active)
      focusField(Window::focused(), false);
    return 0;
  }
  case WM_SETCURSOR:
    if (LOWORD(narrow) != HTCLIENT || from<HWND>(wide) != window_)
      return {};
    SetCursor(cursor_);
    return TRUE;
  case WM_LBUTTONDOWN:
    mouse(Pointer::down, 0, wide, narrow);
    return 0;
  case WM_MBUTTONDOWN:
    mouse(Pointer::down, 1, wide, narrow);
    return 0;
  case WM_RBUTTONDOWN:
    mouse(Pointer::down, 2, wide, narrow);
    return 0;
  case WM_MOUSEMOVE:
    mouse(Pointer::move, 0, wide, narrow);
    return 0;
  case WM_LBUTTONUP:
    mouse(Pointer::up, 0, wide, narrow);
    return 0;
  case WM_MBUTTONUP:
    mouse(Pointer::up, 1, wide, narrow);
    return 0;
  case WM_RBUTTONUP:
    mouse(Pointer::up, 2, wide, narrow);
    return 0;
  case WM_CAPTURECHANGED:
    // This also follows each button that went up.
    if (from<HWND>(narrow) != window_) {
      interrupted();
      compose();
    }
    return 0;
  case WM_MOUSELEAVE:
    inside_ = false;
    left();
    return 0;
  case WM_MOUSEWHEEL:
  case WM_MOUSEHWHEEL:
    turn(message == WM_MOUSEHWHEEL, wide, narrow);
    return 0;
  case WM_KEYDOWN:
    pressed(wide, narrow);
    return 0;
  case WM_SYSKEYDOWN:
    pressed(wide, narrow);
    // Windows has keys of its own with Alt, such as the one that closes the window.
    return {};
  case WM_COMMAND:
    if (HIWORD(wide) == EN_CHANGE)
      for (auto &[key, field] : fields_)
        if (field.handle == from<HWND>(narrow)) {
          if (field.replacing)
            break;
          limit(field);
          // The old text may be under the new one.
          InvalidateRect(field.handle, nullptr, TRUE);
          field.drafted = field.composing;
          edited(key, textOf(field.handle), field.composing);
          break;
        }
    return 0;
  // A disabled or read-only field asks with the second one.
  case WM_CTLCOLOREDIT:
  case WM_CTLCOLORSTATIC:
    for (const auto &[key, field] : fields_)
      if (field.handle == from<HWND>(narrow) && behind_) {
        auto *const dc = from<HDC>(wide);
        POINT at{};
        MapWindowPoints(field.handle, window_, &at, 1);
        SetBkMode(dc, TRANSPARENT);
        SetTextColor(dc, field.color);
        SetBrushOrgEx(dc, -at.x, -at.y, nullptr);
        return reinterpret_cast<LRESULT>(behind_.get());
      }
    return {};
  case WM_GETOBJECT:
    if (static_cast<long>(narrow) == static_cast<long>(UiaRootObjectId))
      return tree_->answer(wide, narrow);
    return {};
  default:
    return {};
  }
}

std::optional<LRESULT> Win32Window::handleField(std::uint32_t key, UINT message, WPARAM wide, LPARAM narrow) {
  const auto found = fields_.find(key);
  if (found == fields_.end())
    return {};
  auto &field = found->second;
  const bool many = (field.style & ES_MULTILINE) != 0;
  LRESULT answer = 0;
  switch (message) {
  case WM_SETFOCUS:
    focusChanged(key);
    return {};
  case WM_LBUTTONDOWN:
    if (key == Window::focused())
      navigated();
    return {};
  case WM_IME_STARTCOMPOSITION:
    field.composing = true;
    return {};
  case WM_IME_ENDCOMPOSITION:
    field.composing = false;
    // The field may still put in the last text.
    answer = DefSubclassProc(field.handle, message, wide, narrow);
    if (std::exchange(field.drafted, false))
      edited(key, textOf(field.handle), false);
    return answer;
  case WM_MOUSEWHEEL:
  case WM_MOUSEHWHEEL:
    if (many)
      return {};
    return SendMessageW(window_, message, wide, narrow);
  case WM_PASTE:
    return paste(field) ? std::optional<LRESULT>(0) : std::nullopt;
  case WM_GETDLGCODE:
    return DLGC_WANTALLKEYS | DLGC_HASSETSEL | DLGC_WANTCHARS;
  case WM_KEYDOWN: {
    if (wide >= VK_PRIOR && wide <= VK_DOWN)
      navigated();
    if (field.composing || (wide != VK_TAB && wide != VK_ESCAPE && (wide != VK_RETURN || many)))
      return {};
    const auto held = modifiers();
    Window::key({.name = keyName(wide, narrow), .repeat = repeats(narrow), .modifiers = held},
                [this, key, tab = wide == VK_TAB, shift = held.shift] {
                  if (tab)
                    declined(key, shift);
                });
    return 0;
  }
  case WM_CHAR:
    // Their keys went to the application.
    if (wide == VK_TAB || wide == VK_ESCAPE || (wide == VK_RETURN && !many))
      return 0;
    if (wide == VK_RETURN && limited(field)) {
      if (room(field) > 0)
        put(field, L"\n");
      return 0;
    }
    // Those below the space delete, select, copy and cut.
    if (field.closed && wide >= VK_SPACE && wide != 0x7F)
      return 0;
    // An emoji comes in two halves.
    if (!field.longest || (!IS_HIGH_SURROGATE(wide) && !IS_LOW_SURROGATE(wide)))
      return {};
    if (IS_HIGH_SURROGATE(wide))
      field.refused = room(field) < 2;
    return field.refused ? std::optional<LRESULT>(0) : std::nullopt;
  default:
    return {};
  }
}

void Win32Window::mouse(Pointer::Kind kind, int button, WPARAM wide, LPARAM narrow) {
  if (!inside_) {
    TRACKMOUSEEVENT track{};
    track.cbSize = sizeof(track);
    track.dwFlags = TME_LEAVE;
    track.hwndTrack = window_;
    inside_ = TrackMouseEvent(&track) != FALSE;
  }
  const auto buttons = ((wide & MK_LBUTTON) != 0 ? 1U : 0U) | ((wide & MK_RBUTTON) != 0 ? 2U : 0U) |
                       ((wide & MK_MBUTTON) != 0 ? 4U : 0U);
  if (kind == Pointer::down)
    SetCapture(window_);
  const double scale = accessScale();
  pointer({.kind = kind,
           .at = {GET_X_LPARAM(narrow) / scale, GET_Y_LPARAM(narrow) / scale},
           .button = button,
           .buttons = buttons,
           .modifiers = modifiers()});
  if (kind == Pointer::up && buttons == 0)
    ReleaseCapture();
  compose();
}

void Win32Window::turn(bool across, WPARAM wide, LPARAM narrow) {
  // Unlike other messages of the pointer, this one has a place on the screen.
  POINT at{GET_X_LPARAM(narrow), GET_Y_LPARAM(narrow)};
  ScreenToClient(window_, &at);
  const double scale = accessScale();
  const auto held = modifiers();
  compositor::WheelTurn turn{
      .at = {at.x / scale, at.y / scale}, .lines = true, .shift = held.shift, .control = held.control};
  UINT step = 3;
  SystemParametersInfoW(across ? SPI_GETWHEELSCROLLCHARS : SPI_GETWHEELSCROLLLINES, 0, &step, 0);
  if (step == WHEEL_PAGESCROLL)
    step = 3;
  const double notches = GET_WHEEL_DELTA_WPARAM(wide) / static_cast<double>(WHEEL_DELTA);
  (across ? turn.across : turn.down) = (across ? notches : -notches) * step;
  if (step != 0)
    wheel(turn, held);
}

bool Win32Window::pressed(WPARAM wide, LPARAM narrow) {
  const auto name = keyName(wide, narrow);
  return !name.empty() &&
         key({.name = name, .repeat = repeats(narrow), .modifiers = modifiers()});
}

void Win32Window::declined(std::uint32_t key, bool shift) {
  // The focus can have moved since.
  const auto found = fields_.find(key);
  if (found == fields_.end() || GetFocus() != found->second.handle)
    return;
  if ((found->second.style & ES_MULTILINE) != 0 && !shift)
    SendMessageW(found->second.handle, EM_REPLACESEL, TRUE, reinterpret_cast<LPARAM>(L"\t"));
  else if (auto *const next = GetNextDlgTabItem(window_, found->second.handle, shift ? TRUE : FALSE); next != nullptr)
    SetFocus(next);
}

void Win32Window::watchSize() {
  RECT box{};
  GetClientRect(window_, &box);
  const double scale = accessScale();
  // A minimized window has no size.
  if (box.right > 0 && box.bottom > 0)
    resized(box.right / scale, box.bottom / scale, scale);
}

void Win32Window::refresh() {
  const auto picture = root().take();
  if (!picture)
    return;
  width_ = picture->width;
  height_ = picture->height;
  picture_.resize(picture->pixels.size() / 4);
  // Windows wants blue first.
  for (std::size_t at = 0; at < picture_.size(); at++) {
    const auto *const pixel = picture->pixels.data() + (at * 4);
    picture_[at] = static_cast<std::uint32_t>(pixel[2]) | static_cast<std::uint32_t>(pixel[1]) << 8U |
                   static_cast<std::uint32_t>(pixel[0]) << 16U | static_cast<std::uint32_t>(pixel[3]) << 24U;
  }
  place();
  frame_.clear();
  compose();
}

/** Puts the scrollbars over the picture and shows both, again and again until the bars are gone. */
void Win32Window::compose() {
  const auto bars = root().model().bars(root().now());
  if (bars.empty() && frame_ == picture_) {
    KillTimer(window_, fading);
    return;
  }
  frame_ = picture_;
  const double scale = extent()->scale;
  for (const auto &[box, opacity] : bars) {
    const double radius = box.width * scale / 2, middle = (box.x + (box.width / 2)) * scale;
    const double top = (box.y * scale) + radius, bottom = ((box.y + box.height) * scale) - radius;
    const int lastX = std::min(width_, static_cast<int>(std::ceil((box.x + box.width) * scale)));
    const int lastY = std::min(height_, static_cast<int>(std::ceil((box.y + box.height) * scale)));
    for (int y = std::max(0, static_cast<int>(box.y * scale)); y < lastY; y++)
      for (int x = std::max(0, static_cast<int>(box.x * scale)); x < lastX; x++) {
        const double center = std::clamp(y + 0.5, std::min(top, bottom), std::max(top, bottom));
        const double inside = std::clamp(radius + 0.5 - std::hypot(x + 0.5 - middle, y + 0.5 - center), 0.0, 1.0);
        auto &pixel = frame_[(static_cast<std::size_t>(y) * static_cast<std::size_t>(width_)) +
                             static_cast<std::size_t>(x)];
        pixel = mix(pixel, 127.5, 0.45 * opacity * inside);
      }
  }
  if (bars.empty())
    KillTimer(window_, fading);
  else
    SetTimer(window_, fading, frameTime, nullptr);
  behind_.reset();
  if (!fields_.empty() && !frame_.empty()) {
    const std::unique_ptr<std::remove_pointer_t<HBITMAP>, decltype(&DeleteObject)> bitmap(
        CreateBitmap(width_, height_, 1, 32, frame_.data()), &DeleteObject);
    behind_.reset(CreatePatternBrush(bitmap.get()));
  }
  // The window and its fields in one step.
  RedrawWindow(window_, nullptr, nullptr, RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW);
}

void Win32Window::paint() {
  PAINTSTRUCT area{};
  auto *const dc = BeginPaint(window_, &area);
  RECT all{};
  GetClientRect(window_, &all);
  if (!frame_.empty()) {
    BITMAPINFO description{};
    description.bmiHeader.biSize = sizeof(description.bmiHeader);
    description.bmiHeader.biWidth = width_;
    // From the top.
    description.bmiHeader.biHeight = -height_;
    description.bmiHeader.biPlanes = 1;
    description.bmiHeader.biBitCount = 32;
    SetDIBitsToDevice(dc, 0, 0, static_cast<DWORD>(width_), static_cast<DWORD>(height_), 0, 0, 0,
                      static_cast<UINT>(height_), frame_.data(), &description, DIB_RGB_COLORS);
  }
  // What a growing window has before its next picture.
  SetDCBrushColor(dc, RGB((background >> 16U) & 0xFFU, (background >> 8U) & 0xFFU, background & 0xFFU));
  auto *const brush = static_cast<HBRUSH>(GetStockObject(DC_BRUSH));
  const int width = frame_.empty() ? 0 : width_, height = frame_.empty() ? 0 : height_;
  const RECT right{width, 0, all.right, all.bottom}, below{0, height, width, all.bottom};
  FillRect(dc, &right, brush);
  FillRect(dc, &below, brush);
  EndPaint(window_, &area);
}

void Win32Window::place() {
  const double scale = accessScale();
  for (const auto &node : nodes()) {
    const auto found = fields_.find(node.key());
    if (found == fields_.end())
      continue;
    const auto &field = found->second;
    const auto box = fieldBox(node);
    RECT area{pixels(box.x, scale), pixels(box.y, scale), pixels(box.x + box.width, scale),
              pixels(box.y + box.height, scale)};
    // Windows puts a single line at the top.
    if ((field.style & ES_MULTILINE) == 0) {
      const auto space = (area.bottom - area.top - field.line) / 2;
      area.top += space;
      area.bottom = area.top + field.line;
    }
    SetWindowPos(field.handle, nullptr, area.left, area.top, area.right - area.left, area.bottom - area.top,
                 SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOREDRAW);
    if (!node.has(tag::clipX)) {
      SetWindowRgn(field.handle, nullptr, FALSE);
      continue;
    }
    const double x = node.number(tag::clipX), y = node.number(tag::clipY);
    // The region belongs to the window from then on.
    SetWindowRgn(field.handle,
                 CreateRectRgn(pixels(x, scale) - area.left, pixels(y, scale) - area.top,
                               pixels(x + node.number(tag::clipW), scale) - area.left,
                               pixels(y + node.number(tag::clipH), scale) - area.top),
                 FALSE);
  }
}

void Win32Window::make(Field &field, const Node &node) {
  field.style = styleOf(node);
  field.handle = CreateWindowExW(0, L"EDIT", L"", WS_CHILD | WS_TABSTOP | field.style, 0, 0, 1, 1, window_, nullptr,
                                 GetModuleHandleW(nullptr), nullptr);
  if (field.handle == nullptr)
    fail("Cannot make a text field");
  SetWindowSubclass(field.handle, receiveField, node.key(), reinterpret_cast<DWORD_PTR>(this));
}

std::size_t Win32Window::room(const Field &field) {
  const auto text = rawText(field.handle);
  DWORD first = 0, last = 0;
  SendMessageW(field.handle, EM_GETSEL, reinterpret_cast<WPARAM>(&first), reinterpret_cast<LPARAM>(&last));
  std::size_t kept = 0;
  for (std::size_t at = 0; at < text.size(); at++)
    if (text[at] != L'\r' && (at < first || at >= last))
      kept++;
  const auto longest = field.longest.value_or(0);
  return longest - std::min(longest, kept);
}

bool Win32Window::limited(const Field &field) {
  return field.longest.has_value() &&
         (static_cast<DWORD>(GetWindowLongPtrW(field.handle, GWL_STYLE)) & ES_READONLY) == 0;
}

void Win32Window::put(Field &field, std::wstring_view text) {
  field.replacing = true;
  SendMessageW(field.handle, EM_LIMITTEXT, 0, 0);
  SendMessageW(field.handle, EM_REPLACESEL, TRUE, reinterpret_cast<LPARAM>(withReturns(text).c_str()));
  field.replacing = false;
  SendMessageW(window_, WM_COMMAND, MAKEWPARAM(0, EN_CHANGE), reinterpret_cast<LPARAM>(field.handle));
}

/** Windows would count two characters for the end of a line, and could cut a character in half. */
bool Win32Window::paste(Field &field) {
  if (!limited(field))
    return false;
  auto text = pasted(field.handle);
  if ((field.style & ES_MULTILINE) == 0)
    text.resize(std::min(text.size(), text.find(L'\n')));
  if (const auto most = room(field); text.size() > most)
    text.resize(most > 0 && IS_HIGH_SURROGATE(text[most - 1]) ? most - 1 : most);
  if (!text.empty())
    put(field, text);
  return true;
}

void Win32Window::limit(const Field &field) {
  if (!field.longest)
    return;
  const auto text = rawText(field.handle);
  const auto returns = static_cast<std::size_t>(std::ranges::count(text, L'\r'));
  // Windows takes a limit of zero for none. WM_CHAR and WM_PASTE let nothing in then.
  SendMessageW(field.handle, EM_LIMITTEXT, std::max<std::size_t>(1, *field.longest + returns), 0);
}

void Win32Window::fill(Field &field, const Node &node) {
  const double scale = accessScale();
  const auto family = fontOf(node.text(tag::editorTextStyleFontFamily));
  const int size = pixels(std::clamp(node.number(tag::editorTextStyleFontSize, 16), 1.0, 1000.0), scale);
  if (!field.font || field.family != family || field.size != size) {
    decltype(field.font) font(CreateFontW(-size, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET,
                                          OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY,
                                          static_cast<DWORD>(DEFAULT_PITCH) | static_cast<DWORD>(FF_DONTCARE),
                                          family.c_str()));
    SendMessageW(field.handle, WM_SETFONT, reinterpret_cast<WPARAM>(font.get()), FALSE);
    SendMessageW(field.handle, EM_SETMARGINS, EC_LEFTMARGIN | EC_RIGHTMARGIN, 0);
    auto *const dc = GetDC(field.handle);
    auto *const before = SelectObject(dc, font.get());
    TEXTMETRICW metrics{};
    GetTextMetricsW(dc, &metrics);
    SelectObject(dc, before);
    ReleaseDC(field.handle, dc);
    field.line = metrics.tmHeight;
    field.font = std::move(font);
    field.family = family;
    field.size = size;
  }
  const double alpha = node.number(tag::editorForeground3, 1);
  const auto channel = [&](std::uint32_t part) {
    const double value = node.has(tag::editorForeground3) ? node.number(part) : 1;
    return static_cast<BYTE>(alpha > 0 ? std::lround(std::clamp(value / alpha, 0.0, 1.0) * 255) : 0L);
  };
  field.color =
      RGB(channel(tag::editorForeground0), channel(tag::editorForeground1), channel(tag::editorForeground2));
  const bool enabled = !node.flag(tag::disabled) && !node.flag(tag::hidden);
  field.longest.reset();
  if (node.has(tag::editorMaxLength))
    field.longest = static_cast<std::size_t>(std::clamp(node.number(tag::editorMaxLength), 0.0, 1e9));
  EnableWindow(field.handle, enabled ? TRUE : FALSE);
  SendMessageW(field.handle, EM_SETREADONLY, !enabled || node.flag(tag::editorReadOnly) ? TRUE : FALSE, 0);
  // Where nothing can be written, no input method has work.
  if (const bool closed = field.longest == 0U; std::exchange(field.closed, closed) != closed)
    ImmAssociateContextEx(field.handle, nullptr, closed ? 0 : IACE_DEFAULT);
  if ((field.style & ES_MULTILINE) == 0)
    SendMessageW(field.handle, EM_SETCUEBANNER, TRUE,
                 reinterpret_cast<LPARAM>(wide(node.text(tag::editorPlaceholder)).c_str()));
  const auto &value = node.text(tag::editorValue);
  if (!field.composing && !ahead(node.key()) && textOf(field.handle) != value) {
    DWORD first = 0, last = 0;
    SendMessageW(field.handle, EM_GETSEL, reinterpret_cast<WPARAM>(&first), reinterpret_cast<LPARAM>(&last));
    SetWindowTextW(field.handle, withReturns(wide(value)).c_str());
    SendMessageW(field.handle, EM_SETSEL, first, last);
  }
  if (field.longest)
    limit(field);
  else
    SendMessageW(field.handle, EM_LIMITTEXT, 0, 0);
  ShowWindow(field.handle, node.flag(tag::hidden) ? SW_HIDE : SW_SHOWNA);
}

void Win32Window::show() {
  // A field can change its kind, and then another window takes its place.
  const auto replaced = fields_.find(Window::focused());
  const bool held = replaced != fields_.end() && GetFocus() == replaced->second.handle;
  std::set<std::uint32_t> live;
  for (const auto &node : nodes())
    if (node.editor())
      live.insert(node.key());
  for (auto each = fields_.begin(); each != fields_.end();) {
    const auto *const node = find(each->first);
    if (live.contains(each->first) && each->second.style == styleOf(*node)) {
      ++each;
      continue;
    }
    auto *const window = each->second.handle;
    RemoveWindowSubclass(window, receiveField, each->first);
    if (GetFocus() == window)
      SetFocus(window_);
    each = fields_.erase(each);
    DestroyWindow(window);
  }
  HWND before = HWND_TOP;
  for (const auto &node : nodes()) {
    if (!node.editor())
      continue;
    auto &field = fields_[node.key()];
    if (field.handle == nullptr)
      make(field, node);
    fill(field, node);
    // Tools find it by the application's name for it.
    if (const auto &label = node.text(tag::label); field.label != label) {
      AccessTree::name(field.handle, label);
      field.label = label;
    }
    // The order of the Tab key.
    SetWindowPos(field.handle, before, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOREDRAW);
    before = field.handle;
  }
  place();
  if (held && GetActiveWindow() == window_)
    focusField(Window::focused(), false);
  tree_->changed();
  // Also for a picture that does not change.
  frame_.clear();
  compose();
}

void Win32Window::focusField(std::uint32_t key, bool select) {
  const auto found = fields_.find(key);
  auto *const target = found == fields_.end() ? window_ : found->second.handle;
  if (GetFocus() != target)
    SetFocus(target);
  if (found == fields_.end())
    tree_->focused(key);
  else if (select)
    SendMessageW(target, EM_SETSEL, 0, -1);
}

bool Win32Window::accessChange(std::uint32_t key, double value) {
  const auto *const node = find(key);
  return node != nullptr && step(*node, value);
}

void Win32Window::cursor(const std::string &name) {
  static const std::map<std::string, LPWSTR, std::less<>> names{
      {"pointer", IDC_HAND},      {"text", IDC_IBEAM},       {"crosshair", IDC_CROSS},   {"wait", IDC_WAIT},
      {"progress", IDC_APPSTARTING}, {"not-allowed", IDC_NO}, {"move", IDC_SIZEALL},      {"grab", IDC_SIZEALL},
      {"grabbing", IDC_SIZEALL},  {"ew-resize", IDC_SIZEWE}, {"col-resize", IDC_SIZEWE}, {"ns-resize", IDC_SIZENS},
      {"row-resize", IDC_SIZENS}, {"help", IDC_HELP},
  };
  const auto found = names.find(name);
  cursor_ = name == "none" ? nullptr : LoadCursorW(nullptr, found == names.end() ? IDC_ARROW : found->second);
  POINT at{};
  GetCursorPos(&at);
  if (WindowFromPoint(at) == window_)
    SetCursor(cursor_);
}

void Win32Window::announce(const std::string &text) { tree_->announce(text); }

bool Win32Window::type(const std::string &text) {
  const auto found = fields_.find(Window::focused());
  if (found == fields_.end())
    return false;
  SendMessageW(found->second.handle, EM_REPLACESEL, TRUE, reinterpret_cast<LPARAM>(wide(text).c_str()));
  return true;
}

std::pair<compositor::Point, std::string> Win32Window::shownField() {
  for (const auto &node : nodes())
    if (const auto found = fields_.find(node.key()); found != fields_.end()) {
      POINT at{};
      MapWindowPoints(found->second.handle, window_, &at, 1);
      const double scale = accessScale();
      return {{at.x / scale, at.y / scale}, textOf(found->second.handle)};
    }
  throw std::runtime_error("No text field");
}
} // namespace lc::desktop
