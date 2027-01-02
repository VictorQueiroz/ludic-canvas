// The Windows host: windows, input and text fields from Windows itself, accessibility through UI Automation, and
// pictures from the compositor through the ANGLE beside the program.
//
//   ludic-desktop                     runs app.hbc beside the program
//   ludic-desktop <bundle> [--test]   another application, with functions for its tests
#include "desktop/desktop.hpp"
#include "display-clock.hpp"
#include "text.hpp"
#include "window.hpp"

#include <objbase.h>
#include <shlwapi.h>
#include <wincodec.h>
#include <wrl/client.h>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <deque>
#include <map>
#include <mutex>
#include <system_error>

namespace {
using namespace lc::desktop;
using Microsoft::WRL::ComPtr;

void check(HRESULT result, const char *what) {
  if (FAILED(result))
    throw std::system_error(static_cast<int>(result), std::system_category(), what);
}

/** COM for one thread, as long as this lives. */
class Com {
public:
  explicit Com(DWORD kind) : result_(CoInitializeEx(nullptr, kind)) { check(result_, "Cannot start COM"); }
  Com(const Com &) = delete;
  Com &operator=(const Com &) = delete;
  ~Com() { CoUninitialize(); }

private:
  HRESULT result_;
};

std::filesystem::path programPath() {
  std::wstring path(32768, L'\0');
  path.resize(GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size())));
  return path;
}

class Win32Desktop final : public Desktop {
public:
  explicit Win32Desktop(const std::filesystem::path &program) : directory_(program.parent_path()) {
    constexpr const wchar_t *name = L"LudicWork";
    WNDCLASSEXW description{};
    description.cbSize = sizeof(description);
    description.lpfnWndProc = receive;
    description.hInstance = GetModuleHandleW(nullptr);
    description.lpszClassName = name;
    RegisterClassExW(&description);
    // It only takes messages. They also come while Windows moves or resizes a window.
    work_ = CreateWindowExW(0, name, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, description.hInstance, nullptr);
    if (work_ == nullptr)
      throw std::system_error(static_cast<int>(GetLastError()), std::system_category(), "Cannot wait for work");
    SetWindowLongPtrW(work_, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(this));
  }
  Win32Desktop(const Win32Desktop &) = delete;
  Win32Desktop &operator=(const Win32Desktop &) = delete;
  ~Win32Desktop() override { DestroyWindow(work_); }

  Bitmap decode(const std::string &bytes) override {
    const Com com(COINIT_MULTITHREADED);
    void *made = nullptr;
    check(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_IWICImagingFactory, &made),
          "Cannot decode images");
    ComPtr<IWICImagingFactory> factory;
    factory.Attach(static_cast<IWICImagingFactory *>(made));
    ComPtr<IStream> stream;
    stream.Attach(
        SHCreateMemStream(reinterpret_cast<const BYTE *>(bytes.data()), static_cast<UINT>(bytes.size())));
    ComPtr<IWICBitmapDecoder> decoder;
    check(factory->CreateDecoderFromStream(stream.Get(), nullptr, WICDecodeMetadataCacheOnDemand, &decoder),
          "Cannot decode image");
    ComPtr<IWICBitmapFrameDecode> frame;
    check(decoder->GetFrame(0, &frame), "Cannot decode image");
    ComPtr<IWICFormatConverter> converter;
    check(factory->CreateFormatConverter(&converter), "Cannot decode images");
    check(converter->Initialize(frame.Get(), GUID_WICPixelFormat32bppPRGBA, WICBitmapDitherTypeNone, nullptr, 0,
                                WICBitmapPaletteTypeCustom),
          "Cannot decode image");
    UINT width = 0, height = 0;
    check(converter->GetSize(&width, &height), "Cannot decode image");
    if (width > 8192 || height > 8192)
      throw std::runtime_error("Image exceeds 8192 pixels");
    Bitmap result{.width = static_cast<int>(width), .height = static_cast<int>(height), .pixels = {}};
    result.pixels.resize(std::size_t{4} * width * height);
    check(converter->CopyPixels(nullptr, width * 4, static_cast<UINT>(result.pixels.size()), result.pixels.data()),
          "Cannot decode image");
    return result;
  }
  [[nodiscard]] std::pair<std::string, std::string> graphics() const override {
    // The program's code page is UTF-8.
    return {(directory_ / "libEGL.dll").string(), (directory_ / "libGLESv2.dll").string()};
  }
  void run() override {
    MSG message{};
    while (GetMessageW(&message, nullptr, 0, 0) > 0) {
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
  }
  void stop() override { PostQuitMessage(0); }

protected:
  void queue(std::function<void()> work) override {
    const std::scoped_lock lock(mutex_);
    waiting_.push_back(std::move(work));
    // One message brings all that waits.
    if (waiting_.size() == 1)
      PostMessageW(work_, WM_APP, 0, 0);
  }
  void schedule(std::chrono::milliseconds time, std::function<void()> work) override {
    later_.emplace(std::chrono::steady_clock::now() + time, std::move(work));
    wake();
  }
  std::unique_ptr<Window> make(const Window::Options &options) override {
    return std::make_unique<Win32Window>(options);
  }
  // Not through the main thread, which may be busy with the last picture.
  void awaitRefresh(std::uint32_t /*id*/, std::weak_ptr<lc::compositor::PictureRoot> root) override {
    clock_.ask(std::move(root));
  }

private:
  std::filesystem::path directory_;
  DisplayClock clock_;
  HWND work_ = nullptr;
  std::mutex mutex_;
  std::deque<std::function<void()>> waiting_;
  // Only for the main thread.
  /** By when they are due. Windows has no order for several timers that end together, so there is one for all. */
  std::multimap<std::chrono::steady_clock::time_point, std::function<void()>> later_;

  static LRESULT CALLBACK receive(HWND window, UINT message, WPARAM wide, LPARAM narrow) {
    auto *const self = from<Win32Desktop *>(GetWindowLongPtrW(window, GWLP_USERDATA));
    if (self != nullptr && message == WM_APP) {
      self->work();
      return 0;
    }
    if (self != nullptr && message == WM_TIMER) {
      self->due();
      return 0;
    }
    return DefWindowProcW(window, message, wide, narrow);
  }
  /** Sets the timer for what is due first. */
  void wake() {
    if (later_.empty()) {
      KillTimer(work_, 1);
      return;
    }
    const auto left = std::chrono::ceil<std::chrono::milliseconds>(later_.begin()->first - std::chrono::steady_clock::now());
    SetTimer(work_, 1, static_cast<UINT>(std::max(left.count(), std::chrono::milliseconds::rep{0})), nullptr);
  }
  void due() {
    const auto now = std::chrono::steady_clock::now();
    while (!later_.empty() && later_.begin()->first <= now) {
      // It can schedule more.
      const auto first = later_.extract(later_.begin());
      first.mapped()();
    }
    wake();
  }
  void work() {
    std::deque<std::function<void()>> all;
    {
      const std::scoped_lock lock(mutex_);
      all.swap(waiting_);
    }
    for (const auto &each : all)
      each();
  }
};

int start(const std::vector<std::string> &arguments) {
  // Text fields, input methods and UI Automation want an apartment of its own for the windows' thread.
  const Com com(COINIT_APARTMENTTHREADED);
  const auto program = programPath();
  Win32Desktop desktop(program);
  return run(desktop, program, arguments);
}
} // namespace

int main(int argc, char **argv) {
  try {
    return start({argv + 1, argv + argc});
  } catch (const std::exception &error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);
    return 1;
  }
}
