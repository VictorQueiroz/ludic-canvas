#include "window.hpp"

#include <algorithm>
#include <cmath>
#include <format>
#include <iterator>
#include <string_view>
#include <utility>

namespace lc::desktop {
namespace {
GtkHostWindow &self(gpointer data) { return *static_cast<GtkHostWindow *>(data); }

std::string taken(char *text) {
  const std::unique_ptr<char, decltype(&g_free)> owned(text, g_free);
  return text == nullptr ? std::string() : std::string(text);
}

GtkAccessibleRole roleOf(const std::string &name) {
  static const std::map<std::string, GtkAccessibleRole, std::less<>> roles{
      {"text", GTK_ACCESSIBLE_ROLE_LABEL},        {"link", GTK_ACCESSIBLE_ROLE_LINK},
      {"heading", GTK_ACCESSIBLE_ROLE_HEADING},   {"button", GTK_ACCESSIBLE_ROLE_BUTTON},
      {"switch", GTK_ACCESSIBLE_ROLE_SWITCH},     {"checkbox", GTK_ACCESSIBLE_ROLE_CHECKBOX},
      {"slider", GTK_ACCESSIBLE_ROLE_SLIDER},     {"tab", GTK_ACCESSIBLE_ROLE_TAB},
      {"tablist", GTK_ACCESSIBLE_ROLE_TAB_LIST},  {"listbox", GTK_ACCESSIBLE_ROLE_LIST_BOX},
      {"option", GTK_ACCESSIBLE_ROLE_OPTION},     {"list", GTK_ACCESSIBLE_ROLE_LIST},
      {"listitem", GTK_ACCESSIBLE_ROLE_LIST_ITEM}, {"img", GTK_ACCESSIBLE_ROLE_IMG},
      {"dialog", GTK_ACCESSIBLE_ROLE_DIALOG},     {"table", GTK_ACCESSIBLE_ROLE_TABLE},
      {"row", GTK_ACCESSIBLE_ROLE_ROW},           {"cell", GTK_ACCESSIBLE_ROLE_CELL},
  };
  const auto found = roles.find(name);
  return found == roles.end() ? GTK_ACCESSIBLE_ROLE_GROUP : found->second;
}

bool pressable(GtkAccessibleRole role) {
  return role == GTK_ACCESSIBLE_ROLE_BUTTON || role == GTK_ACCESSIBLE_ROLE_LINK ||
         role == GTK_ACCESSIBLE_ROLE_CHECKBOX || role == GTK_ACCESSIBLE_ROLE_SWITCH || role == GTK_ACCESSIBLE_ROLE_TAB;
}

/** As `key` of a browser's event. Empty for a key that only changes others. */
std::string keyName(guint value) {
  switch (value) {
  case GDK_KEY_Tab:
  case GDK_KEY_ISO_Left_Tab:
  case GDK_KEY_KP_Tab:
    return "Tab";
  case GDK_KEY_Return:
  case GDK_KEY_KP_Enter:
  case GDK_KEY_ISO_Enter:
    return "Enter";
  case GDK_KEY_Escape:
    return "Escape";
  case GDK_KEY_BackSpace:
    return "Backspace";
  case GDK_KEY_Delete:
  case GDK_KEY_KP_Delete:
    return "Delete";
  case GDK_KEY_Home:
  case GDK_KEY_KP_Home:
    return "Home";
  case GDK_KEY_End:
  case GDK_KEY_KP_End:
    return "End";
  case GDK_KEY_Page_Up:
  case GDK_KEY_KP_Page_Up:
    return "PageUp";
  case GDK_KEY_Page_Down:
  case GDK_KEY_KP_Page_Down:
    return "PageDown";
  case GDK_KEY_Left:
  case GDK_KEY_KP_Left:
    return "ArrowLeft";
  case GDK_KEY_Right:
  case GDK_KEY_KP_Right:
    return "ArrowRight";
  case GDK_KEY_Up:
  case GDK_KEY_KP_Up:
    return "ArrowUp";
  case GDK_KEY_Down:
  case GDK_KEY_KP_Down:
    return "ArrowDown";
  default:
    break;
  }
  if (const gunichar code = gdk_keyval_to_unicode(value); code != 0) {
    std::array<char, 6> bytes{};
    return {bytes.data(), static_cast<std::size_t>(g_unichar_to_utf8(code, bytes.data()))};
  }
  if (value >= GDK_KEY_F1 && value <= GDK_KEY_F12)
    return std::format("F{}", value - GDK_KEY_F1 + 1);
  return {};
}

Modifiers modifiers(GdkModifierType state) {
  return {.shift = (state & GDK_SHIFT_MASK) != 0,
          .control = (state & GDK_CONTROL_MASK) != 0,
          .alt = (state & GDK_ALT_MASK) != 0,
          .meta = (state & GDK_META_MASK) != 0 || (state & GDK_SUPER_MASK) != 0};
}

/** GTK counts the middle button as the second. Browsers count from zero, and give the right one the second bit. */
int buttonOf(guint number) { return number >= 8 ? static_cast<int>(number) - 5 : static_cast<int>(number) - 1; }

unsigned bitOf(int button) { return button == 1 ? 4U : button == 2 ? 2U : 1U << static_cast<unsigned>(button); }

unsigned buttonsOf(GdkModifierType state) {
  return ((state & GDK_BUTTON1_MASK) != 0 ? 1U : 0U) | ((state & GDK_BUTTON3_MASK) != 0 ? 2U : 0U) |
         ((state & GDK_BUTTON2_MASK) != 0 ? 4U : 0U);
}

/** A list of font names for CSS. Names with the language's own characters are left out. */
std::string fonts(const std::string &names) {
  std::string result;
  for (std::size_t start = 0; start <= names.size();) {
    const auto end = std::min(names.find(',', start), names.size());
    auto name = names.substr(start, end - start);
    start = end + 1;
    std::erase_if(name, [](char each) { return each == '"' || each == '\''; });
    const auto first = name.find_first_not_of(' ');
    if (first == std::string::npos || name.find_first_of("\\{};\n") != std::string::npos)
      continue;
    std::format_to(std::back_inserter(result), "{}\"{}\"", result.empty() ? "" : ", ",
                   name.substr(first, name.find_last_not_of(' ') + 1 - first));
  }
  return result;
}

std::string textOf(GtkWidget *field) {
  if (GTK_IS_EDITABLE(field))
    return gtk_editable_get_text(GTK_EDITABLE(field));
  auto *const buffer = gtk_text_view_get_buffer(GTK_TEXT_VIEW(field));
  GtkTextIter start, end;
  gtk_text_buffer_get_bounds(buffer, &start, &end);
  return taken(gtk_text_buffer_get_text(buffer, &start, &end, TRUE));
}

/** How many UTF-16 units a byte of UTF-8 begins, which is how JavaScript counts. */
std::size_t unitsOf(char byte) {
  const auto value = static_cast<unsigned char>(byte);
  return value >= 0xF0 ? 2 : (value & 0xC0U) == 0x80 ? 0 : 1;
}

/** The first bytes of a text that a field has room for, or nothing if all of it fits. */
std::optional<int> fitting(GtkWidget *field, std::optional<std::size_t> longest, const char *text, int bytes) {
  if (!longest)
    return {};
  std::size_t used = 0;
  for (const char byte : textOf(field))
    used += unitsOf(byte);
  const std::string_view added = bytes < 0 ? std::string_view(text) : std::string_view(text, static_cast<std::size_t>(bytes));
  for (std::size_t at = 0; at < added.size(); at++) {
    used += unitsOf(added[at]);
    if (unitsOf(added[at]) > 0 && used > *longest)
      return static_cast<int>(at);
  }
  return {};
}
} // namespace

GtkHostWindow::GtkHostWindow(const Options &options)
    : Window(options), paint_{.draw = [this](GtkSnapshot *snapshot) { draw(snapshot); },
                              .arrange = [this](int width, int height) { arrange(width, height); }},
      window_(GTK_WINDOW(gtk_window_new())), surface_(newSurface(paint_)), styles_(gtk_css_provider_new()) {
  gtk_window_set_title(window_, options.title.c_str());
  gtk_window_set_default_size(window_, static_cast<int>(std::ceil(options.width)),
                              static_cast<int>(std::ceil(options.height)));
  gtk_accessible_update_property(GTK_ACCESSIBLE(surface_), GTK_ACCESSIBLE_PROPERTY_LABEL, options.title.c_str(), -1);
  gtk_style_context_add_provider_for_display(gtk_widget_get_display(surface_), GTK_STYLE_PROVIDER(styles_.get()),
                                             GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);

  // Everything of the pointer that no text field takes.
  auto *const pointer = gtk_event_controller_legacy_new();
  g_signal_connect(pointer, "event", G_CALLBACK(+[](GtkEventController *, GdkEvent *event, gpointer data) -> gboolean {
                     return self(data).handle(event) ? TRUE : FALSE;
                   }),
                   this);
  gtk_widget_add_controller(surface_, pointer);
  auto *const motion = gtk_event_controller_motion_new();
  g_signal_connect(motion, "leave",
                   G_CALLBACK(+[](GtkEventControllerMotion *, gpointer data) { self(data).left(); }), this);
  gtk_widget_add_controller(surface_, motion);
  // Before the text fields, as the application can take some of their keys.
  auto *const keys = gtk_event_controller_key_new();
  gtk_event_controller_set_propagation_phase(keys, GTK_PHASE_CAPTURE);
  g_signal_connect(keys, "key-pressed",
                   G_CALLBACK(+[](GtkEventControllerKey *, guint value, guint code, GdkModifierType state,
                                  gpointer data) -> gboolean {
                     return self(data).pressed(value, code, state) ? TRUE : FALSE;
                   }),
                   this);
  g_signal_connect(
      keys, "key-released",
      G_CALLBACK(+[](GtkEventControllerKey *, guint, guint code, GdkModifierType, gpointer data) {
        self(data).down_.erase(code);
      }),
      this);
  gtk_widget_add_controller(surface_, keys);

  g_signal_connect(window_, "close-request", G_CALLBACK(+[](GtkWindow *, gpointer data) -> gboolean {
                     self(data).closeRequested();
                     // The window goes when its surface does.
                     return TRUE;
                   }),
                   this);
  g_signal_connect(window_, "notify::is-active", G_CALLBACK(+[](GtkWindow *window, GParamSpec *, gpointer data) {
                     self(data).down_.clear();
                     self(data).activated(gtk_window_is_active(window) != FALSE);
                   }),
                   this);
  g_signal_connect(window_, "notify::focus-widget", G_CALLBACK(+[](GtkWindow *window, GParamSpec *, gpointer data) {
                     // Nothing that a user does takes the focus from every node. The application does that.
                     if (const auto key = self(data).keyOf(gtk_window_get_focus(window)); key != 0)
                       self(data).focusChanged(key);
                   }),
                   this);
  g_signal_connect(surface_, "notify::scale-factor",
                   G_CALLBACK(+[](GtkWidget *, GParamSpec *, gpointer data) { self(data).watchSize(); }), this);
  gtk_window_set_child(window_, surface_);
  gtk_window_set_focus(window_, surface_);
  resized(options.width, options.height, gtk_widget_get_scale_factor(surface_));
  gtk_window_present(window_);
  // Some displays have a scale between two whole numbers, and only tell a window that exists.
  if (auto *const native = gtk_native_get_surface(GTK_NATIVE(window_)))
    g_signal_connect(native, "notify::scale",
                     G_CALLBACK(+[](GdkSurface *, GParamSpec *, gpointer data) { self(data).watchSize(); }), this);
  watchSize();
}

GtkHostWindow::~GtkHostWindow() {
  if (fading_ != 0)
    gtk_widget_remove_tick_callback(surface_, fading_);
  if (waiting_ != 0)
    gtk_widget_remove_tick_callback(surface_, waiting_);
  forgetPaint(surface_);
  if (auto *const native = gtk_native_get_surface(GTK_NATIVE(window_)))
    g_signal_handlers_disconnect_by_data(native, this);
  g_signal_handlers_disconnect_by_data(window_, this);
  while (!items_.empty())
    drop(items_.begin()->first);
  gtk_style_context_remove_provider_for_display(gtk_widget_get_display(surface_), GTK_STYLE_PROVIDER(styles_.get()));
  // The surface goes with it, and its controllers with that.
  gtk_window_destroy(window_);
}

void GtkHostWindow::watchSize() {
  const int width = gtk_widget_get_width(surface_), height = gtk_widget_get_height(surface_);
  auto *const native = gtk_native_get_surface(GTK_NATIVE(window_));
  const double scale = native != nullptr ? gdk_surface_get_scale(native) : gtk_widget_get_scale_factor(surface_);
  if (width > 0 && height > 0)
    resized(width, height, scale);
}

void GtkHostWindow::refresh() {
  auto picture = root().take();
  if (!picture)
    return;
  const auto width = picture->width, height = picture->height;
  // The texture takes the pixels with it.
  auto pixels = std::make_unique<std::vector<std::uint8_t>>(std::move(picture->pixels));
  const auto size = pixels->size();
  auto *const data = pixels->data();
  GBytes *const bytes = g_bytes_new_with_free_func(
      data, size,
      [](gpointer owned) {
        const std::unique_ptr<std::vector<std::uint8_t>> gone(static_cast<std::vector<std::uint8_t> *>(owned));
      },
      pixels.release());
  picture_.reset(gdk_memory_texture_new(width, height, GDK_MEMORY_R8G8B8A8_PREMULTIPLIED, bytes,
                                        static_cast<gsize>(width) * 4));
  g_bytes_unref(bytes);
  // GTK places the fields and draws the picture in the same frame.
  gtk_widget_queue_allocate(surface_);
  gtk_widget_queue_draw(surface_);
  fade();
}

void GtkHostWindow::awaitRefresh() {
  if (waiting_ != 0)
    return;
  waiting_ = gtk_widget_add_tick_callback(
      surface_,
      [](GtkWidget *, GdkFrameClock *, gpointer data) -> gboolean {
        self(data).waiting_ = 0;
        self(data).root().refreshed();
        return G_SOURCE_REMOVE;
      },
      this, nullptr);
}

/** Draws again until the scrollbars are gone. */
void GtkHostWindow::fade() {
  if (fading_ != 0 || root().model().bars(root().now()).empty())
    return;
  fading_ = gtk_widget_add_tick_callback(
      surface_,
      [](GtkWidget *surface, GdkFrameClock *, gpointer data) -> gboolean {
        gtk_widget_queue_draw(surface);
        if (!self(data).root().model().bars(self(data).root().now()).empty())
          return G_SOURCE_CONTINUE;
        self(data).fading_ = 0;
        return G_SOURCE_REMOVE;
      },
      this, nullptr);
}

void GtkHostWindow::draw(GtkSnapshot *snapshot) {
  const auto rectangle = [](double x, double y, double width, double height) {
    return graphene_rect_t{{static_cast<float>(x), static_cast<float>(y)},
                           {static_cast<float>(width), static_cast<float>(height)}};
  };
  const auto all = rectangle(0, 0, gtk_widget_get_width(surface_), gtk_widget_get_height(surface_));
  const GdkRGBA background{16 / 255.0F, 22 / 255.0F, 32 / 255.0F, 1};
  gtk_snapshot_append_color(snapshot, &background, &all);
  if (picture_) {
    const double scale = extent()->scale;
    const auto shown = rectangle(0, 0, gdk_texture_get_width(picture_.get()) / scale,
                                 gdk_texture_get_height(picture_.get()) / scale);
    gtk_snapshot_append_texture(snapshot, picture_.get(), &shown);
  }
  for (auto *child = gtk_widget_get_first_child(surface_); child != nullptr;
       child = gtk_widget_get_next_sibling(child))
    gtk_widget_snapshot_child(surface_, child, snapshot);
  for (const auto &[box, opacity] : root().model().bars(root().now())) {
    const auto area = rectangle(box.x, box.y, box.width, box.height);
    GskRoundedRect outline;
    gsk_rounded_rect_init_from_rect(&outline, &area, static_cast<float>(box.width / 2));
    const GdkRGBA gray{0.5F, 0.5F, 0.5F, static_cast<float>(0.45 * opacity)};
    gtk_snapshot_push_rounded_clip(snapshot, &outline);
    gtk_snapshot_append_color(snapshot, &gray, &area);
    gtk_snapshot_pop(snapshot);
  }
}

void GtkHostWindow::arrange(int width, int height) {
  watchSize();
  // Every widget is placed from its parent, and every node from the surface.
  std::map<std::uint32_t, compositor::Point> origins;
  for (const auto &node : nodes()) {
    const auto found = items_.find(node.key());
    if (found == items_.end())
      continue;
    const auto &item = found->second;
    const auto parent = origins.find(node.parent());
    const auto from = parent == origins.end() ? compositor::Point{} : parent->second;
    if (item.field == nullptr) {
      const compositor::Point at{node.number(tag::x), node.number(tag::y)};
      origins[node.key()] = at;
      put(item.widget.get(), at.x - from.x, at.y - from.y, node.number(tag::width), node.number(tag::height));
      continue;
    }
    const compositor::Box all{0, 0, static_cast<double>(width), static_cast<double>(height)};
    const auto view = node.has(tag::clipX) ? compositor::Box{node.number(tag::clipX), node.number(tag::clipY),
                                                             node.number(tag::clipW), node.number(tag::clipH)}
                                           : all;
    put(item.widget.get(), view.x - from.x, view.y - from.y, view.width, view.height);
    const auto box = fieldBox(node);
    put(item.scroller != nullptr ? item.scroller : item.field, box.x - view.x, box.y - view.y, box.width, box.height);
  }
}

bool GtkHostWindow::fits(const Item &item, const Node &node) const {
  if (!node.editor())
    return item.field == nullptr && item.role == roleOf(node.text(tag::role));
  return item.field != nullptr && (item.scroller != nullptr) == node.flag(tag::editorMultiline);
}

GtkHostWindow::Item GtkHostWindow::makeNode(const Node &node) {
  const auto role = roleOf(node.text(tag::role));
  const auto key = node.key();
  Item item;
  item.role = role;
  item.widget = own(newNode(role, {.press = [this, key] { activate(key); },
                                   .change =
                                       [this, key](double value) {
                                         const auto *const slider = find(key);
                                         return slider != nullptr && step(*slider, value);
                                       }}));
  return item;
}

GtkHostWindow::Item GtkHostWindow::makeField(const Node &node) {
  Item item;
  item.widget = own(newClip());
  const auto name = std::format("ludic-{}-{}", reinterpret_cast<std::uintptr_t>(this), node.key());
  GObject *changes = nullptr;
  if (node.flag(tag::editorMultiline)) {
    item.scroller = gtk_scrolled_window_new();
    item.field = item.text = gtk_text_view_new();
    gtk_text_view_set_wrap_mode(GTK_TEXT_VIEW(item.field), GTK_WRAP_WORD_CHAR);
    gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(item.scroller), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(item.scroller), item.field);
    gtk_widget_set_parent(item.scroller, item.widget.get());
    changes = G_OBJECT(gtk_text_view_get_buffer(GTK_TEXT_VIEW(item.field)));
  } else {
    item.field = gtk_entry_new();
    item.text = GTK_WIDGET(gtk_editable_get_delegate(GTK_EDITABLE(item.field)));
    // Or it would want more room than it may have.
    gtk_editable_set_width_chars(GTK_EDITABLE(item.field), 1);
    gtk_widget_set_parent(item.field, item.widget.get());
    changes = G_OBJECT(item.field);
  }
  gtk_widget_set_name(item.field, name.c_str());
  // The signals find the node by its widget.
  g_signal_connect(changes, "changed", G_CALLBACK(+[](gpointer changed, gpointer data) {
                     for (const auto &[key, each] : self(data).items_)
                       if (each.field == changed ||
                           (each.scroller != nullptr &&
                            static_cast<gpointer>(gtk_text_view_get_buffer(GTK_TEXT_VIEW(each.field))) == changed)) {
                         self(data).edited(key, textOf(each.field), false);
                         return;
                       }
                   }),
                   this);
  // GTK's own limit counts characters and cuts what the application sets. This one is only for the user.
  if (item.scroller != nullptr)
    g_signal_connect(changes, "insert-text",
                     G_CALLBACK(+[](GtkTextBuffer *buffer, GtkTextIter *at, char *text, int bytes, gpointer data) {
                       for (const auto &[key, each] : self(data).items_)
                         if (each.scroller != nullptr && gtk_text_view_get_buffer(GTK_TEXT_VIEW(each.field)) == buffer)
                           if (const auto fits = fitting(each.field, each.longest, text, bytes)) {
                             if (*fits > 0)
                               gtk_text_buffer_insert(buffer, at, text, *fits);
                             g_signal_stop_emission_by_name(buffer, "insert-text");
                             return;
                           }
                     }),
                     this);
  else
    g_signal_connect(item.text, "insert-text",
                     G_CALLBACK(+[](GtkEditable *editable, char *text, int bytes, int *at, gpointer data) {
                       for (const auto &[key, each] : self(data).items_)
                         if (static_cast<gpointer>(each.text) == editable)
                           if (const auto fits = fitting(each.field, each.longest, text, bytes)) {
                             if (*fits > 0)
                               gtk_editable_insert_text(editable, text, *fits, at);
                             g_signal_stop_emission_by_name(editable, "insert-text");
                             return;
                           }
                     }),
                     this);
  g_signal_connect(item.text, "preedit-changed", G_CALLBACK(+[](GtkWidget *text, const char *written, gpointer data) {
                     if (const auto found = self(data).items_.find(self(data).keyOf(text));
                         found != self(data).items_.end())
                       found->second.composing = written != nullptr && *written != '\0';
                   }),
                   this);
  g_signal_connect(item.text, "move-cursor",
                   G_CALLBACK(+[](GtkWidget *, GtkMovementStep, int, gboolean, gpointer data) {
                     self(data).navigated();
                   }),
                   this);
  // A press moves the caret of a field that already has the focus.
  auto *const click = gtk_gesture_click_new();
  gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(click), GTK_PHASE_CAPTURE);
  g_signal_connect(click, "pressed", G_CALLBACK(+[](GtkGestureClick *gesture, int, double, double, gpointer data) {
                     auto *const widget = gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(gesture));
                     if (self(data).keyOf(widget) == self(data).focused())
                       self(data).navigated();
                   }),
                   this);
  gtk_widget_add_controller(item.field, GTK_EVENT_CONTROLLER(click));
  return item;
}

void GtkHostWindow::drop(std::uint32_t key) {
  const auto found = items_.find(key);
  if (found == items_.end())
    return;
  auto &item = found->second;
  // GTK would give the focus to the next widget, as if the user had moved it.
  if (auto *const focus = gtk_window_get_focus(window_);
      focus != nullptr && (focus == item.widget.get() || gtk_widget_is_ancestor(focus, item.widget.get()) != FALSE))
    gtk_window_set_focus(window_, surface_);
  if (item.field != nullptr) {
    g_signal_handlers_disconnect_by_data(item.field, this);
    g_signal_handlers_disconnect_by_data(item.text, this);
    if (item.scroller != nullptr)
      g_signal_handlers_disconnect_by_data(gtk_text_view_get_buffer(GTK_TEXT_VIEW(item.field)), this);
  }
  // Children that stay get another parent after this.
  while (item.field == nullptr) {
    auto *const child = gtk_widget_get_first_child(item.widget.get());
    if (child == nullptr)
      break;
    gtk_widget_unparent(child);
  }
  if (gtk_widget_get_parent(item.widget.get()) != nullptr)
    gtk_widget_unparent(item.widget.get());
  items_.erase(found);
}

void GtkHostWindow::describe(Item &item, const Node &node) {
  auto *const target = GTK_ACCESSIBLE(item.field != nullptr ? item.field : item.widget.get());
  gtk_widget_set_visible(item.widget.get(), node.flag(tag::hidden) ? FALSE : TRUE);
  const auto text = [&](std::uint32_t field, GtkAccessibleProperty property) {
    if (node.has(field))
      gtk_accessible_update_property(target, property, node.text(field).c_str(), -1);
    else
      gtk_accessible_reset_property(target, property);
  };
  const auto number = [&](std::uint32_t field, GtkAccessibleProperty property) {
    if (node.has(field))
      gtk_accessible_update_property(target, property, node.number(field), -1);
    else
      gtk_accessible_reset_property(target, property);
  };
  const auto state = [&](std::uint32_t field, GtkAccessibleState property, int on, int off) {
    if (node.has(field))
      gtk_accessible_update_state(target, property, node.flag(field) ? on : off, -1);
    else
      gtk_accessible_reset_state(target, property);
  };
  text(tag::label, GTK_ACCESSIBLE_PROPERTY_LABEL);
  state(tag::disabled, GTK_ACCESSIBLE_STATE_DISABLED, TRUE, FALSE);
  if (item.field != nullptr)
    return;
  text(tag::valueText, GTK_ACCESSIBLE_PROPERTY_VALUE_TEXT);
  number(tag::valueMin, GTK_ACCESSIBLE_PROPERTY_VALUE_MIN);
  number(tag::valueMax, GTK_ACCESSIBLE_PROPERTY_VALUE_MAX);
  number(tag::valueNow, GTK_ACCESSIBLE_PROPERTY_VALUE_NOW);
  if (node.has(tag::level))
    gtk_accessible_update_property(target, GTK_ACCESSIBLE_PROPERTY_LEVEL, static_cast<int>(node.number(tag::level)),
                                   -1);
  if (node.has(tag::modal))
    gtk_accessible_update_property(target, GTK_ACCESSIBLE_PROPERTY_MODAL, node.flag(tag::modal) ? TRUE : FALSE, -1);
  state(tag::checked, GTK_ACCESSIBLE_STATE_CHECKED, GTK_ACCESSIBLE_TRISTATE_TRUE, GTK_ACCESSIBLE_TRISTATE_FALSE);
  state(tag::selected, GTK_ACCESSIBLE_STATE_SELECTED, TRUE, FALSE);
  state(tag::expanded, GTK_ACCESSIBLE_STATE_EXPANDED, TRUE, FALSE);
  allowPress(item.widget.get(), pressable(item.role) && !node.flag(tag::disabled));
}

void GtkHostWindow::fill(Item &item, const Node &node) {
  const bool enabled = !node.flag(tag::disabled) && !node.flag(tag::hidden);
  item.longest.reset();
  if (node.has(tag::editorMaxLength))
    item.longest = static_cast<std::size_t>(std::clamp(node.number(tag::editorMaxLength), 0.0, 1e9));
  const bool writable = enabled && !node.flag(tag::editorReadOnly);
  const auto &value = node.text(tag::editorValue);
  const auto &align = node.text(tag::editorTextStyleTextAlign);
  const bool keep = item.composing || ahead(node.key()) || textOf(item.field) == value;
  gtk_widget_set_opacity(item.widget.get(), node.number(tag::opacity, 1));
  gtk_widget_set_sensitive(item.field, enabled ? TRUE : FALSE);
  if (item.scroller != nullptr) {
    auto *const view = GTK_TEXT_VIEW(item.field);
    gtk_text_view_set_editable(view, writable ? TRUE : FALSE);
    gtk_text_view_set_justification(view, align == "center"  ? GTK_JUSTIFY_CENTER
                                          : align == "right" ? GTK_JUSTIFY_RIGHT
                                                             : GTK_JUSTIFY_LEFT);
    if (keep)
      return;
    auto *const buffer = gtk_text_view_get_buffer(view);
    GtkTextIter start, end;
    gtk_text_buffer_get_selection_bounds(buffer, &start, &end);
    const int first = gtk_text_iter_get_offset(&start), last = gtk_text_iter_get_offset(&end);
    const auto longest = std::exchange(item.longest, std::nullopt);
    gtk_text_buffer_set_text(buffer, value.data(), static_cast<int>(value.size()));
    item.longest = longest;
    gtk_text_buffer_get_iter_at_offset(buffer, &start, first);
    gtk_text_buffer_get_iter_at_offset(buffer, &end, last);
    gtk_text_buffer_select_range(buffer, &start, &end);
    return;
  }
  auto *const entry = GTK_ENTRY(item.field);
  auto *const editable = GTK_EDITABLE(item.field);
  const bool secret = node.text(tag::editorType) == "password";
  gtk_entry_set_visibility(entry, secret ? FALSE : TRUE);
  gtk_entry_set_input_purpose(entry, secret ? GTK_INPUT_PURPOSE_PASSWORD : GTK_INPUT_PURPOSE_FREE_FORM);
  gtk_entry_set_placeholder_text(entry, node.has(tag::editorPlaceholder) ? node.text(tag::editorPlaceholder).c_str()
                                                                         : nullptr);
  gtk_editable_set_editable(editable, writable ? TRUE : FALSE);
  gtk_editable_set_alignment(editable, align == "center" ? 0.5F : align == "right" ? 1.0F : 0.0F);
  if (keep)
    return;
  int first = 0, last = 0;
  if (gtk_editable_get_selection_bounds(editable, &first, &last) == FALSE)
    first = last = gtk_editable_get_position(editable);
  const auto longest = std::exchange(item.longest, std::nullopt);
  gtk_editable_set_text(editable, value.c_str());
  item.longest = longest;
  const int length = static_cast<int>(g_utf8_strlen(value.c_str(), -1));
  gtk_editable_select_region(editable, std::min(first, length), std::min(last, length));
}

/** The fields show only text, because the picture below them shows the rest. */
void GtkHostWindow::style() {
  std::string css;
  for (const auto &node : nodes()) {
    const auto found = items_.find(node.key());
    if (found == items_.end() || found->second.field == nullptr)
      continue;
    const double alpha = node.number(tag::editorForeground3, 1);
    const auto channel = [&](std::uint32_t field) {
      const double value = node.has(tag::editorForeground3) ? node.number(field) : 1;
      return alpha > 0 ? std::lround(std::clamp(value / alpha, 0.0, 1.0) * 255) : 0L;
    };
    const auto family = fonts(node.text(tag::editorTextStyleFontFamily));
    const std::string name = gtk_widget_get_name(found->second.field);
    std::format_to(std::back_inserter(css),
                   "#{0}, #{0} text {{ background: none; border: none; outline: none; box-shadow: none; padding: 0;"
                   " margin: 0; min-height: 0; min-width: 0; border-radius: 0; font-size: {1}px;"
                   " color: rgba({2}, {3}, {4}, {5}); caret-color: rgba({2}, {3}, {4}, {5});{6} }}\n",
                   name, std::clamp(node.number(tag::editorTextStyleFontSize, 16), 1.0, 1000.0),
                   channel(tag::editorForeground0), channel(tag::editorForeground1), channel(tag::editorForeground2),
                   std::clamp(alpha, 0.0, 1.0), family.empty() ? "" : std::format(" font-family: {};", family));
  }
  if (css == css_)
    return;
  css_ = std::move(css);
  gtk_css_provider_load_from_string(styles_.get(), css_.c_str());
}

void GtkHostWindow::show() {
  // A field can change its kind, and then another widget takes its place.
  const auto replaced = focused() != 0 && items_.contains(focused()) ? focused() : 0;
  const auto *const focus = gtk_window_get_focus(window_);
  const bool held = replaced != 0 && focus != nullptr && focus == items_.at(replaced).text;
  std::set<std::uint32_t> live;
  for (const auto &node : nodes()) {
    live.insert(node.key());
    if (const auto found = items_.find(node.key()); found != items_.end() && !fits(found->second, node))
      drop(node.key());
    if (!items_.contains(node.key()))
      items_.emplace(node.key(), node.editor() ? makeField(node) : makeNode(node));
  }
  std::vector<std::uint32_t> gone;
  for (const auto &[key, item] : items_)
    if (!live.contains(key))
      gone.push_back(key);
  for (const auto key : gone)
    drop(key);
  // Brothers in the order of the nodes, which tools read them in.
  std::map<GtkWidget *, GtkWidget *> last;
  for (const auto &node : nodes()) {
    auto &item = items_.at(node.key());
    auto *const widget = item.widget.get();
    const auto above = items_.find(node.parent());
    auto *const parent =
        above != items_.end() && above->second.field == nullptr && node.parent() != node.key() &&
                gtk_widget_is_ancestor(above->second.widget.get(), widget) == FALSE
            ? above->second.widget.get()
            : surface_;
    auto *const before = last[parent];
    last[parent] = widget;
    if (gtk_widget_get_parent(widget) != parent || gtk_widget_get_prev_sibling(widget) != before) {
      if (gtk_widget_get_parent(widget) != nullptr && gtk_widget_get_parent(widget) != parent)
        gtk_widget_unparent(widget);
      gtk_widget_insert_after(widget, parent, before);
    }
    describe(item, node);
    if (item.field != nullptr)
      fill(item, node);
  }
  style();
  if (held && items_.contains(replaced) && gtk_window_get_focus(window_) != items_.at(replaced).text)
    focusField(replaced, false);
  gtk_widget_queue_allocate(surface_);
}

void GtkHostWindow::focusField(std::uint32_t key, bool select) {
  const auto found = items_.find(key);
  if (found == items_.end()) {
    gtk_widget_grab_focus(surface_);
    return;
  }
  const auto &item = found->second;
  if (item.field == nullptr) {
    gtk_widget_grab_focus(item.widget.get());
    return;
  }
  if (gtk_window_get_focus(window_) != item.text) {
    if (item.scroller != nullptr)
      gtk_widget_grab_focus(item.text);
    else
      gtk_entry_grab_focus_without_selecting(GTK_ENTRY(item.field));
  }
  if (!select)
    return;
  if (item.scroller == nullptr) {
    gtk_editable_select_region(GTK_EDITABLE(item.field), 0, -1);
    return;
  }
  auto *const buffer = gtk_text_view_get_buffer(GTK_TEXT_VIEW(item.field));
  GtkTextIter start, end;
  gtk_text_buffer_get_bounds(buffer, &start, &end);
  gtk_text_buffer_select_range(buffer, &start, &end);
}

std::uint32_t GtkHostWindow::keyOf(GtkWidget *widget) const {
  if (widget == nullptr)
    return 0;
  for (const auto &[key, item] : items_)
    if (widget == item.widget.get() || widget == item.field || widget == item.text)
      return key;
  return 0;
}

std::optional<compositor::Point> GtkHostWindow::place(GdkEvent *event) const {
  double x = 0, y = 0;
  // Only the pointer knows where a wheel turned: GTK's scroll events have no position.
  // X answers for the seat's pointer, and not for the mouse that the event names.
  const bool known =
      gdk_event_get_event_type(event) == GDK_SCROLL
          ? gdk_surface_get_device_position(gdk_event_get_surface(event), gdk_seat_get_pointer(gdk_event_get_seat(event)),
                                            &x, &y, nullptr) != FALSE
          : gdk_event_get_position(event, &x, &y) != FALSE;
  if (!known)
    return {};
  // From the system's window, which can have shadows around it, to the widget.
  double left = 0, top = 0;
  gtk_native_get_surface_transform(GTK_NATIVE(window_), &left, &top);
  const graphene_point_t from{static_cast<float>(x - left), static_cast<float>(y - top)};
  graphene_point_t at{};
  if (gtk_widget_compute_point(GTK_WIDGET(window_), surface_, &from, &at) == FALSE)
    return {};
  return compositor::Point{at.x, at.y};
}

bool GtkHostWindow::handle(GdkEvent *event) {
  const auto kind = gdk_event_get_event_type(event);
  if (kind != GDK_BUTTON_PRESS && kind != GDK_BUTTON_RELEASE && kind != GDK_MOTION_NOTIFY && kind != GDK_SCROLL)
    return false;
  const auto at = place(event);
  if (!at)
    return false;
  const auto state = gdk_event_get_modifier_state(event);
  const auto held = modifiers(state);
  if (kind == GDK_SCROLL) {
    compositor::WheelTurn turn{.at = *at, .shift = held.shift, .control = held.control};
    switch (gdk_scroll_event_get_direction(event)) {
    case GDK_SCROLL_SMOOTH:
      gdk_scroll_event_get_deltas(event, &turn.across, &turn.down);
      turn.lines = gdk_scroll_event_get_unit(event) == GDK_SCROLL_UNIT_WHEEL;
      break;
    case GDK_SCROLL_UP:
      turn.down = -1;
      turn.lines = true;
      break;
    case GDK_SCROLL_DOWN:
      turn.down = 1;
      turn.lines = true;
      break;
    case GDK_SCROLL_LEFT:
      turn.across = -1;
      turn.lines = true;
      break;
    case GDK_SCROLL_RIGHT:
      turn.across = 1;
      turn.lines = true;
      break;
    }
    // One notch of a wheel is three lines, as in browsers.
    if (turn.lines) {
      turn.across *= 3;
      turn.down *= 3;
    }
    if (turn.across != 0 || turn.down != 0)
      wheel(turn, held);
    return true;
  }
  Pointer action{.at = *at, .buttons = buttonsOf(state), .modifiers = held};
  if (kind != GDK_MOTION_NOTIFY) {
    // The state is from before the event.
    action.kind = kind == GDK_BUTTON_PRESS ? Pointer::down : Pointer::up;
    action.button = buttonOf(gdk_button_event_get_button(event));
    const auto bit = bitOf(action.button);
    action.buttons = kind == GDK_BUTTON_PRESS ? action.buttons | bit : action.buttons & ~bit;
  }
  pointer(action);
  fade();
  return kind != GDK_MOTION_NOTIFY;
}

bool GtkHostWindow::pressed(guint value, guint code, GdkModifierType state) {
  const auto name = keyName(value);
  const bool repeat = !down_.insert(code).second;
  if (name.empty())
    return false;
  const auto held = modifiers(state);
  const auto focus = keyOf(gtk_window_get_focus(window_));
  const auto found = items_.find(focus);
  if (found == items_.end() || found->second.field == nullptr)
    return key({.name = name, .repeat = repeat, .modifiers = held});
  const auto &item = found->second;
  // The field and its input method have every other key for themselves.
  if (item.composing || (name != "Tab" && name != "Escape" && (name != "Enter" || item.scroller != nullptr)))
    return false;
  return key({.name = name, .repeat = repeat, .modifiers = held},
             [this, focus, name, shift = held.shift] { declined(focus, name, shift); });
}

void GtkHostWindow::declined(std::uint32_t key, const std::string &name, bool shift) {
  // The focus can have moved since.
  const auto found = items_.find(key);
  if (name != "Tab" || found == items_.end() || gtk_window_get_focus(window_) != found->second.text)
    return;
  if (found->second.scroller != nullptr && !shift)
    g_signal_emit_by_name(found->second.text, "insert-at-cursor", "\t");
  else
    gtk_widget_child_focus(GTK_WIDGET(window_), shift ? GTK_DIR_TAB_BACKWARD : GTK_DIR_TAB_FORWARD);
}

void GtkHostWindow::cursor(const std::string &name) { gtk_widget_set_cursor_from_name(surface_, name.c_str()); }

void GtkHostWindow::announce(const std::string &text) {
  gtk_accessible_announce(GTK_ACCESSIBLE(surface_), text.c_str(), GTK_ACCESSIBLE_ANNOUNCEMENT_PRIORITY_MEDIUM);
}

bool GtkHostWindow::type(const std::string &text) {
  const auto found = items_.find(focused());
  if (found == items_.end() || found->second.field == nullptr)
    return false;
  g_signal_emit_by_name(found->second.text, "insert-at-cursor", text.c_str());
  return true;
}

std::pair<compositor::Point, std::string> GtkHostWindow::shownField() {
  for (const auto &node : nodes())
    if (const auto found = items_.find(node.key()); found != items_.end() && found->second.field != nullptr) {
      graphene_rect_t bounds{};
      if (gtk_widget_compute_bounds(found->second.field, surface_, &bounds) == FALSE)
        throw std::runtime_error("The text field has no place");
      return {{bounds.origin.x, bounds.origin.y}, textOf(found->second.field)};
    }
  throw std::runtime_error("No text field");
}
} // namespace lc::desktop
