#include "widgets.hpp"

#include <algorithm>
#include <cmath>

namespace lc::desktop {
namespace {
// GTK's objects are C structs that begin with their parent's. GTK allocates and clears them.
struct Surface {
  GtkWidget parent;
  const Paint *paint;
};
struct NodeWidget {
  GtkWidget parent;
  NodeActions *actions;
};
constexpr const char *pressAction = "node.press";

template <class Type> Type &as(gpointer object) { return *static_cast<Type *>(object); }

/** What GtkWidget itself does, for every type here. */
GObjectClass &original() { return as<GObjectClass>(g_type_class_peek(GTK_TYPE_WIDGET)); }

void dispose(GObject *self) {
  while (GtkWidget *child = gtk_widget_get_first_child(GTK_WIDGET(self)))
    gtk_widget_unparent(child);
  original().dispose(self);
}

/** The window gives every widget its size. */
void measure(GtkWidget * /*widget*/, GtkOrientation /*orientation*/, int /*across*/, int *least, int *natural,
             int *leastBaseline, int *naturalBaseline) {
  *least = *natural = 0;
  *leastBaseline = *naturalBaseline = -1;
}

/** The window places the children too. */
void leaveChildren(GtkWidget * /*widget*/, int /*width*/, int /*height*/, int /*baseline*/) {}

gboolean containsNothing(GtkWidget * /*widget*/, double /*x*/, double /*y*/) { return FALSE; }

GType define(const char *name, gsize size, GClassInitFunc start) {
  return g_type_register_static_simple(GTK_TYPE_WIDGET, name, sizeof(GtkWidgetClass), start,
                                       static_cast<guint>(size), nullptr, G_TYPE_FLAG_NONE);
}

void drawSurface(GtkWidget *self, GtkSnapshot *snapshot) {
  if (const auto *paint = as<Surface>(self).paint)
    paint->draw(snapshot);
}

void arrangeSurface(GtkWidget *self, int width, int height, int /*baseline*/) {
  if (const auto *paint = as<Surface>(self).paint)
    paint->arrange(width, height);
}

void startSurface(gpointer table, gpointer /*data*/) {
  auto &widget = as<GtkWidgetClass>(table);
  widget.measure = measure;
  widget.snapshot = drawSurface;
  widget.size_allocate = arrangeSurface;
  as<GObjectClass>(table).dispose = dispose;
}

GType surfaceType() {
  static const GType type = define("LudicSurface", sizeof(Surface), startSurface);
  return type;
}

void startClip(gpointer table, gpointer /*data*/) {
  auto &widget = as<GtkWidgetClass>(table);
  widget.measure = measure;
  widget.size_allocate = leaveChildren;
  widget.contains = containsNothing;
  as<GObjectClass>(table).dispose = dispose;
}

GType clipType() {
  static const GType type = define("LudicClip", sizeof(GtkWidget), startClip);
  return type;
}

void press(GtkWidget *self, const char * /*name*/, GVariant * /*parameter*/) {
  if (const auto *actions = as<NodeWidget>(self).actions)
    actions->press();
}

void finalizeNode(GObject *self) {
  // GTK made the object, so this is its member's owner.
  const std::unique_ptr<NodeActions> actions(as<NodeWidget>(self).actions);
  original().finalize(self);
}

void startNode(gpointer table, gpointer data) {
  startClip(table, data);
  gtk_widget_class_install_action(&as<GtkWidgetClass>(table), pressAction, nullptr, press);
  as<GObjectClass>(table).finalize = finalizeNode;
}

GType nodeType() {
  static const GType type = define("LudicNode", sizeof(NodeWidget), startNode);
  return type;
}

gboolean change(GtkAccessibleRange *self, double value) {
  const auto *actions = as<NodeWidget>(self).actions;
  return actions != nullptr && actions->change(value) ? TRUE : FALSE;
}

/** Only a slider has a value that tools can set. */
GType sliderType() {
  static const GType type = [] {
    const GType made = define("LudicSlider", sizeof(NodeWidget), startNode);
    const GInterfaceInfo range{
        .interface_init = [](gpointer table, gpointer) {
          as<GtkAccessibleRangeInterface>(table).set_current_value = change;
        },
        .interface_finalize = nullptr,
        .interface_data = nullptr,
    };
    g_type_add_interface_static(made, GTK_TYPE_ACCESSIBLE_RANGE, &range);
    return made;
  }();
  return type;
}
} // namespace

GtkWidget *newSurface(const Paint &paint) {
  auto *const widget = GTK_WIDGET(g_object_new(surfaceType(), "accessible-role", GTK_ACCESSIBLE_ROLE_GROUP, nullptr));
  as<Surface>(widget).paint = &paint;
  gtk_widget_set_focusable(widget, TRUE);
  gtk_widget_set_hexpand(widget, TRUE);
  gtk_widget_set_vexpand(widget, TRUE);
  gtk_widget_set_overflow(widget, GTK_OVERFLOW_HIDDEN);
  return widget;
}

void forgetPaint(GtkWidget *surface) { as<Surface>(surface).paint = nullptr; }

GtkWidget *newNode(GtkAccessibleRole role, NodeActions actions) {
  auto *const widget = GTK_WIDGET(
      g_object_new(role == GTK_ACCESSIBLE_ROLE_SLIDER ? sliderType() : nodeType(), "accessible-role", role, nullptr));
  as<NodeWidget>(widget).actions = std::make_unique<NodeActions>(std::move(actions)).release();
  gtk_widget_set_focusable(widget, TRUE);
  return widget;
}

void allowPress(GtkWidget *node, bool allowed) {
  gtk_widget_action_set_enabled(node, pressAction, allowed ? TRUE : FALSE);
}

GtkWidget *newClip() {
  auto *const widget = GTK_WIDGET(g_object_new(clipType(), "accessible-role", GTK_ACCESSIBLE_ROLE_GENERIC, nullptr));
  gtk_widget_set_overflow(widget, GTK_OVERFLOW_HIDDEN);
  return widget;
}

void put(GtkWidget *child, double x, double y, double width, double height) {
  // GTK complains about less than a child needs, and about a child that was not asked.
  int leastWidth = 0, leastHeight = 0;
  gtk_widget_measure(child, GTK_ORIENTATION_HORIZONTAL, -1, &leastWidth, nullptr, nullptr, nullptr);
  const int across = std::max(leastWidth, static_cast<int>(std::lround(width)));
  gtk_widget_measure(child, GTK_ORIENTATION_VERTICAL, across, &leastHeight, nullptr, nullptr, nullptr);
  const graphene_point_t at{static_cast<float>(x), static_cast<float>(y)};
  gtk_widget_allocate(child, across, std::max(leastHeight, static_cast<int>(std::lround(height))), -1,
                      gsk_transform_translate(nullptr, &at));
}
} // namespace lc::desktop
