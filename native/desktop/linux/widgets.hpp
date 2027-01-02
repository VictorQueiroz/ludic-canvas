// The widgets that GTK does not have: a surface that C++ draws, and the nodes of an accessibility tree.
#pragma once

#include <gtk/gtk.h>

#include <functional>
#include <memory>

namespace lc::desktop {
/** Lets go of a reference. */
struct Unref {
  void operator()(gpointer object) const { g_object_unref(object); }
};
template <class Object> using Owned = std::unique_ptr<Object, Unref>;
/** Takes the floating reference of a new widget. */
template <class Object> Owned<Object> own(Object *object) {
  g_object_ref_sink(object);
  return Owned<Object>(object);
}

struct Paint {
  /** Draws everything, children included. */
  std::function<void(GtkSnapshot *snapshot)> draw;
  /** Gives each child its place. */
  std::function<void(int width, int height)> arrange;
};
/** A widget that fills its parent and can have the focus. `paint` must outlive it, or be taken away. */
GtkWidget *newSurface(const Paint &paint);
/** From now on it draws nothing. */
void forgetPaint(GtkWidget *surface);

struct NodeActions {
  std::function<void()> press;
  /** False if the value stays as it is. */
  std::function<bool(double value)> change;
};
/** A node for accessibility tools. It shows nothing, and the pointer goes through it. Its children can be real
 * controls. */
GtkWidget *newNode(GtkAccessibleRole role, NodeActions actions);
/** Whether tools can press it. */
void allowPress(GtkWidget *node, bool allowed);
/** A rectangle that cuts off its only child. The pointer goes through the rest of it. */
GtkWidget *newClip();
/** Puts a child somewhere in its parent, from the parent's allocation. */
void put(GtkWidget *child, double x, double y, double width, double height);
} // namespace lc::desktop
