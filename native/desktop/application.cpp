// The application of a desktop host: a thread of its own, with the JavaScript engine and its bridge.
#include "desktop.hpp"

#include "portable/compositor-bindings.hpp"
#include "portable/script-thread.hpp"

#include <iostream>

namespace lc::desktop {
namespace {
constexpr std::size_t largestAsset = std::size_t{32} * 1024 * 1024;
/** How long an application that is asked to end may stay busy before it is interrupted, each time. */
constexpr std::chrono::milliseconds patience{5000};

/** A surface as the application's thread knows it. */
struct Surface {
  /** Shared with the window, which its user can close before the application knows. */
  std::shared_ptr<compositor::PictureRoot> root;
  std::shared_ptr<Extent> extent;
  std::shared_ptr<jsi::Function> listener;
  std::shared_ptr<const Nodes> nodes = std::make_shared<Nodes>();
  /** The edits that the application has been told of. */
  Edits edits;
  std::uint32_t images = 0;
};

jsi::Object object(jsi::Runtime &rt, const Event &event) {
  jsi::Object result(rt);
  for (const auto &[name, value] : event) {
    if (const auto *const text = std::get_if<std::string>(&value))
      result.setProperty(rt, name, jsi::String::createFromUtf8(rt, *text));
    else if (const auto *const number = std::get_if<double>(&value))
      result.setProperty(rt, name, *number);
    else if (const auto *const flag = std::get_if<bool>(&value))
      result.setProperty(rt, name, *flag);
    else
      result.setProperty(rt, name, jsi::Value::null());
  }
  return result;
}

/** Everything of the application's thread. */
class Application {
public:
  Application(Desktop &desktop, std::filesystem::path bundle, bool test)
      : desktop_(desktop), bundle_(std::move(bundle)), test_(test) {}
  /** Brings work from the main thread to this one. Set it before the thread starts. */
  std::function<void(ScriptThread::Task)> post;

  void open(Engine &engine);
  void close(Engine &engine);
  /** Lets every root end as if its window was closed. */
  void quit(Engine &engine);

private:
  Desktop &desktop_;
  std::filesystem::path bundle_;
  bool test_ = false, started_ = false;
  std::map<std::uint32_t, Surface> surfaces_;
  std::uint32_t last_ = 0;

  static std::uint32_t id(const jsi::Value &value) { return checkedUnsigned(value.asNumber()); }
  Surface &surface(const jsi::Value &value) {
    const auto found = surfaces_.find(id(value));
    if (found == surfaces_.end())
      throw std::runtime_error("Surface destroyed or unknown");
    return found->second;
  }
  [[nodiscard]] std::string asset(const std::string &name) const;
  bool deliver(Engine &engine, std::uint32_t id, const Event &event);
  void receive(Engine &engine, std::uint32_t id, const Event &event, std::uint64_t edit,
               const std::function<void()> &declined);
  /** The user has closed a window that nobody listened to. */
  void closed(Engine &engine, std::uint32_t id);
  bool focus(Engine &engine, const jsi::Value &target, const jsi::Value &node, bool select);
  template <class Function> static void bind(Engine &engine, const char *name, unsigned count, Function function) {
    engine.bind(name, count, [function](auto &rt, const auto &, const auto *args, std::size_t) -> jsi::Value {
      return function(rt, args);
    });
  }
  void bindWindow(Engine &engine);
  void bindContent(Engine &engine);
  void bindTest(Engine &engine);
};

std::string Application::asset(const std::string &name) const {
  auto bytes = readFile(assetPath(bundle_.parent_path(), name));
  if (bytes.size() > largestAsset)
    throw std::runtime_error("Asset exceeds 32 MiB input limit");
  return bytes;
}

bool Application::deliver(Engine &engine, std::uint32_t id, const Event &event) {
  const auto found = surfaces_.find(id);
  if (found == surfaces_.end() || !found->second.listener)
    return false;
  // The callback may destroy the surface.
  const auto listener = found->second.listener;
  auto &rt = engine.runtime();
  try {
    const auto result = listener->call(rt, object(rt, event));
    rt.drainMicrotasks();
    return result.isBool() && result.getBool();
  } catch (const std::exception &error) {
    engine.errors.emplace_back(error.what());
    std::cerr << error.what() << '\n';
    return false;
  }
}

void Application::receive(Engine &engine, std::uint32_t id, const Event &event, std::uint64_t edit,
                          const std::function<void()> &declined) {
  const auto found = surfaces_.find(id);
  if (found == surfaces_.end())
    return;
  if (edit != 0)
    for (const auto &[name, value] : event)
      if (const auto *const key = std::get_if<double>(&value); key != nullptr && std::string_view(name) == "key")
        found->second.edits[checkedUnsigned(*key)] = edit;
  if (!deliver(engine, id, event) && declined)
    // The window may be gone by then, and what declining does belongs to it.
    desktop_.with(id, [declined](Window &) { declined(); });
}

void Application::closed(Engine &engine, std::uint32_t id) {
  // It may listen by now.
  deliver(engine, id, {{"type", "close"}});
  surfaces_.erase(id);
}

void Application::quit(Engine &engine) {
  std::vector<std::uint32_t> ids;
  ids.reserve(surfaces_.size());
  for (const auto &[id, surface] : surfaces_)
    ids.push_back(id);
  for (const auto id : ids)
    deliver(engine, id, {{"type", "close"}});
}

/** The application learns of its focus at once. The window follows. */
bool Application::focus(Engine &engine, const jsi::Value &target, const jsi::Value &node, bool select) {
  const auto &nodes = *surface(target).nodes;
  const auto key = checkedUnsigned(node.asNumber());
  const auto found = std::ranges::find(nodes, key, &Node::key);
  const bool editor = found != nodes.end() && found->editor();
  if (editor && found->flag(tag::hidden))
    return false;
  const auto number = id(target);
  desktop_.with(number, [key, select](Window &window) { window.moveFocus(key, select); });
  deliver(engine, number, {{"type", "focus"}, {"key", nodeKey(key)}});
  return !select || editor;
}

void Application::bindWindow(Engine &engine) {
  bind(engine, "createSurface", 3, [this, &engine](auto &rt, const auto *args) {
    const double width = args[1].asNumber(), height = args[2].asNumber();
    if (!(width > 0 && width <= 8192) || !(height > 0 && height <= 8192))
      throw std::runtime_error("Invalid window dimensions");
    const auto id = ++last_;
    const auto [egl, gles] = desktop_.graphics();
    const Window::Options options{
        .title = args[0].asString(rt).utf8(rt),
        .width = width,
        .height = height,
        .pictures = {.egl = egl, .gles = gles, .clock = engine.clock()},
        .send =
            [this, id](Event event, std::uint64_t edit, std::function<void()> declined) {
              post([this, id, edit, event = std::move(event), declined = std::move(declined)](Engine &engine) {
                receive(engine, id, event, edit, declined);
              });
            },
        .closed = [this, id] { post([this, id](Engine &engine) { closed(engine, id); }); },
    };
    Surface made;
    desktop_.call([&] {
      auto &window = desktop_.open(id, options);
      made.root = window.sharedRoot();
      made.extent = window.extent();
    });
    surfaces_.emplace(id, std::move(made));
    return jsi::Value(static_cast<double>(id));
  });
  bind(engine, "destroySurface", 1, [this](auto &, const auto *args) {
    surface(args[0]);
    const auto number = id(args[0]);
    surfaces_.erase(number);
    desktop_.post([this, number] { desktop_.close(number); });
    return jsi::Value::undefined();
  });
  bind(engine, "size", 1, [this](auto &rt, const auto *args) {
    auto &extent = *surface(args[0]).extent;
    const std::scoped_lock lock(extent.mutex);
    jsi::Object size(rt);
    size.setProperty(rt, "width", extent.width);
    size.setProperty(rt, "height", extent.height);
    size.setProperty(rt, "scale", extent.scale);
    return jsi::Value(std::move(size));
  });
  bind(engine, "listen", 2, [this](auto &rt, const auto *args) {
    auto &target = surface(args[0]);
    target.listener =
        args[1].isNull() ? nullptr : std::make_shared<jsi::Function>(args[1].asObject(rt).asFunction(rt));
    desktop_.with(id(args[0]), [listens = target.listener != nullptr](Window &window) { window.listen(listens); });
    return jsi::Value::undefined();
  });
  bind(engine, "semantics", 2, [this](auto &rt, const auto *args) {
    auto &target = surface(args[0]);
    auto buffer = args[1].asObject(rt).getArrayBuffer(rt);
    target.nodes = apply(*target.nodes, {buffer.data(rt), buffer.size(rt)});
    desktop_.with(id(args[0]), [nodes = target.nodes, edits = target.edits](Window &window) {
      window.sync(nodes, edits);
    });
    return jsi::Value::undefined();
  });
  bind(engine, "focus", 2, [this, &engine](auto &, const auto *args) {
    return jsi::Value(focus(engine, args[0], args[1], false));
  });
  bind(engine, "selectEditor", 2, [this, &engine](auto &, const auto *args) {
    return jsi::Value(focus(engine, args[0], args[1], true));
  });
  bind(engine, "cursor", 2, [this](auto &rt, const auto *args) {
    surface(args[0]);
    desktop_.with(id(args[0]), [name = args[1].asString(rt).utf8(rt)](Window &window) { window.cursor(name); });
    return jsi::Value::undefined();
  });
  bind(engine, "announce", 2, [this](auto &rt, const auto *args) {
    surface(args[0]);
    desktop_.with(id(args[0]), [text = args[1].asString(rt).utf8(rt)](Window &window) { window.announce(text); });
    return jsi::Value::undefined();
  });
}

void Application::bindContent(Engine &engine) {
  bind(engine, "readAsset", 1, [this](auto &rt, const auto *args) {
    return jsi::Value(jsi::String::createFromUtf8(rt, asset(args[0].asString(rt).utf8(rt))));
  });
  bind(engine, "loadImage", 2, [this](auto &rt, const auto *args) {
    auto &target = surface(args[0]);
    auto bitmap = desktop_.decode(asset(args[1].asString(rt).utf8(rt)));
    const auto handle = ++target.images;
    jsi::Object result(rt);
    result.setProperty(rt, "handle", static_cast<double>(handle));
    result.setProperty(rt, "width", bitmap.width);
    result.setProperty(rt, "height", bitmap.height);
    result.setProperty(rt, "bytes", static_cast<double>(bitmap.width) * bitmap.height * 4);
    target.root->send(compositor::AddImage{handle, bitmap.width, bitmap.height, std::move(bitmap.pixels)});
    return jsi::Value(std::move(result));
  });
  bindMessages(engine, [this](const jsi::Value &id) -> auto & { return *surface(id).root; });
  bind(engine, "compositorRegions", 2, [this](auto &rt, const auto *args) {
    std::vector<compositor::ScrollArea> regions;
    for (const auto row : rows<7>(numbers<double>(rt, args[1])))
      regions.push_back({.layer = checkedUnsigned(row[0]),
                         .viewport = {row[1], row[2], row[3], row[4]},
                         .content = row[5],
                         .sideways = row[6] != 0});
    surface(args[0]).root->model().regions(std::move(regions));
    return jsi::Value::undefined();
  });
  bind(engine, "compositorFields", 3, [this](auto &rt, const auto *args) {
    std::vector<compositor::FieldSpot> fields;
    for (const auto row : rows<4>(numbers<double>(rt, args[2])))
      fields.push_back({.key = checkedUnsigned(row[0]), .layer = checkedUnsigned(row[1]), .at = {row[2], row[3]}});
    surface(args[0]).root->model().place(static_cast<std::uint64_t>(args[1].asNumber()), std::move(fields));
    return jsi::Value::undefined();
  });
}

void Application::bindTest(Engine &engine) {
  bind(engine, "inspectNative", 0, [this, &engine](auto &rt, const auto *) {
    jsi::Object info(rt);
    info.setProperty(rt, "layouts", static_cast<double>(engine.layoutCount()));
    info.setProperty(rt, "nodes", static_cast<double>(engine.nodeCount()));
    info.setProperty(rt, "surfaces", static_cast<double>(surfaces_.size()));
    return jsi::Value(std::move(info));
  });
  bind(engine, "testInput", 6, [this](auto &rt, const auto *args) {
    surface(args[0]);
    const auto number = id(args[0]);
    const compositor::Point at{args[2].asNumber(), args[3].asNumber()};
    const double value = args[4].asNumber(), delay = args[5].asNumber();
    bool taken = true;
    const auto act = std::make_shared<std::function<bool()>>([this, number, name = args[1].asString(rt).utf8(rt), at, value] {
      auto *const window = desktop_.find(number);
      return window != nullptr && window->act(name, at, value);
    });
    if (delay > 0)
      desktop_.post([this, act, delay] {
        desktop_.after(std::chrono::milliseconds(static_cast<int>(delay)), [act] { (*act)(); });
      });
    else
      desktop_.call([&] { taken = (*act)(); });
    return jsi::Value(taken);
  });
  bind(engine, "testField", 1, [this](auto &rt, const auto *args) {
    surface(args[0]);
    std::pair<compositor::Point, std::string> field;
    double pictures = 0;
    desktop_.call([&] {
      if (auto *const window = desktop_.find(id(args[0]))) {
        field = window->shownField();
        pictures = static_cast<double>(window->root().taken());
      }
    });
    jsi::Object result(rt);
    result.setProperty(rt, "x", field.first.x);
    result.setProperty(rt, "y", field.first.y);
    result.setProperty(rt, "text", jsi::String::createFromUtf8(rt, field.second));
    result.setProperty(rt, "pictures", pictures);
    return jsi::Value(std::move(result));
  });
  bind(engine, "testQuit", 0, [this](auto &, const auto *) {
    desktop_.post([this] { desktop_.quit(); });
    return jsi::Value::undefined();
  });
}

void Application::open(Engine &engine) {
  auto &rt = engine.runtime();
  auto bridge = rt.global().getPropertyAsObject(rt, "__ludicNative");
  bridge.setProperty(rt, "version", 1);
  bridge.setProperty(rt, "compositorVersion", 1);
  bindWindow(engine);
  bindContent(engine);
  // Only installed for explicit qualification runs.
  if (test_)
    bindTest(engine);
  engine.load(bundle_);
  started_ = true;
}

void Application::close(Engine &engine) {
  if (started_ && (engine.layoutCount() != 0 || engine.nodeCount() != 0 || !surfaces_.empty()))
    engine.errors.emplace_back("Native root was not released before runtime shutdown");
  if (test_)
    std::cout << "Native app teardown: layouts=" << engine.layoutCount() << " nodes=" << engine.nodeCount()
              << " surfaces=" << surfaces_.size() << '\n'
              << std::flush;
  // Their listeners belong to the runtime. The main thread closes the windows that are left.
  surfaces_.clear();
}
} // namespace

int run(Desktop &desktop, const std::filesystem::path &program, std::span<const std::string> arguments) {
  const bool test = arguments.size() > 1 && arguments[1] == "--test";
  Application application(desktop,
                          arguments.empty() ? program.parent_path() / "app.hbc" : std::filesystem::path(arguments[0]),
                          test);
  std::vector<std::string> errors;
  std::unique_ptr<ScriptThread> thread;
  // Only windows use it, and so only this thread.
  application.post = [&](ScriptThread::Task task) {
    if (thread)
      thread->post(std::move(task));
  };
  const std::function<void()> interrupt = [&] {
    if (thread)
      thread->interrupt();
    // Until its thread has ended: what runs after one interruption can be stuck as well.
    desktop.after(patience, interrupt);
  };
  desktop.quitting = [&] {
    thread->post([&](Engine &engine) { application.quit(engine); });
    thread->stop();
    desktop.after(patience, interrupt);
  };
  thread = std::make_unique<ScriptThread>(ScriptThread::Options{
      .open = [&](Engine &engine) { application.open(engine); },
      .close = [&](Engine &engine) { application.close(engine); },
      .ended =
          [&](std::vector<std::string> all) {
            errors = std::move(all);
            desktop.post([&] { desktop.stop(); });
          },
  });
  desktop.run();
  // The application has ended, so nothing uses the windows that it left.
  thread.reset();
  const auto left = desktop.closeAll();
  if (test)
    std::cout << "Native host cleanup: closed " << left << " windows\n" << std::flush;
  return errors.empty() ? 0 : 1;
}
} // namespace lc::desktop
