#include "app.hpp"
#include "engine.hpp"
#import <ImageIO/ImageIO.h>

namespace lc {
NSString *ns(const std::string &s) {
  return [[NSString alloc] initWithBytes:s.data() length:s.size() encoding:NSUTF8StringEncoding] ?: @"";
}

Bitmap decodeImage(const std::filesystem::path &path) {
  auto bytes = readFile(path);
  if (bytes.size() > size_t{32} * 1024 * 1024)
    throw std::runtime_error("Image exceeds 32 MiB input limit");
  NSData *data = [NSData dataWithBytes:bytes.data() length:bytes.size()];
  CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, nullptr);
  if (!source)
    throw std::runtime_error("Cannot decode image");
  CGImageRef image = CGImageSourceCreateImageAtIndex(source, 0, nullptr);
  CFRelease(source);
  if (!image)
    throw std::runtime_error("Cannot decode image");
  const auto w = CGImageGetWidth(image), h = CGImageGetHeight(image);
  if (!w || !h || w > 8192 || h > 8192 || w * h > size_t{16} * 1024 * 1024) {
    CGImageRelease(image);
    throw std::runtime_error("Image exceeds native resource limit");
  }
  std::vector<uint8_t> pixels(w * h * 4);
  CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
  CGContextRef bitmap =
      CGBitmapContextCreate(pixels.data(), w, h, 8, w * 4, space,
                            CGBitmapInfo(kCGImageAlphaPremultipliedLast) | kCGBitmapByteOrder32Big);
  CGColorSpaceRelease(space);
  if (!bitmap) {
    CGImageRelease(image);
    throw std::runtime_error("Cannot allocate image decode buffer");
  }
  CGContextDrawImage(bitmap, CGRectMake(0, 0, static_cast<CGFloat>(w), static_cast<CGFloat>(h)), image);
  CGContextRelease(bitmap);
  CGImageRelease(image);
  return {static_cast<int>(w), static_cast<int>(h), std::move(pixels)};
}

NSWindow *makeWindow(NSString *title, LCView *surface, LCDelegate *delegate) {
  NSWindow *window = [[LCSurfaceWindow alloc]
      initWithContentRect:surface.frame
                styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable |
                          NSWindowStyleMaskResizable
                  backing:NSBackingStoreBuffered
                    defer:NO];
  window.title = title;
  window.delegate = delegate;
  window.releasedWhenClosed = NO;
  surface.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  window.contentView = surface;
  window.acceptsMouseMovedEvents = YES;
  return window;
}

void setCursor(const std::string &name) {
  [(name == "pointer"      ? NSCursor.pointingHandCursor
    : name == "text"       ? NSCursor.IBeamCursor
    : name == "col-resize" ? NSCursor.resizeLeftRightCursor
    : name == "row-resize" ? NSCursor.resizeUpDownCursor
                           : NSCursor.arrowCursor) set];
}

void announce(LCView *surface, NSString *text) {
  NSAccessibilityPostNotificationWithUserInfo(surface, NSAccessibilityAnnouncementRequestedNotification, @{
    NSAccessibilityAnnouncementKey : text,
    NSAccessibilityPriorityKey : @(NSAccessibilityPriorityMedium)
  });
}

void installMenu() {
  NSMenu *menu = [[NSMenu alloc] init];
  NSMenuItem *item = [[NSMenuItem alloc] init];
  [menu addItem:item];
  NSMenu *appMenu = [[NSMenu alloc] init];
  [appMenu addItemWithTitle:@"Quit Ludic Native" action:@selector(terminate:) keyEquivalent:@"q"];
  item.submenu = appMenu;
  NSApp.mainMenu = menu;
  NSMenuItem *editItem = [[NSMenuItem alloc] init];
  [menu addItem:editItem];
  NSMenu *edit = [[NSMenu alloc] initWithTitle:@"Edit"];
  editItem.submenu = edit;
  [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
  NSMenuItem *redo = [edit addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"z"];
  redo.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
  [edit addItem:NSMenuItem.separatorItem];
  [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
  [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
  [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
  [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
}

void stopApplication() {
  [NSApp stop:nil];
  // It looks only after the next event, and a timer or a closed window is none. Without a pointer over it, an
  // application may never get another.
  NSEvent *last = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                     location:NSZeroPoint
                                modifierFlags:0
                                    timestamp:0
                                 windowNumber:0
                                      context:nil
                                      subtype:0
                                        data1:0
                                        data2:0];
  if (last != nil)
    [NSApp postEvent:last atStart:YES];
}
} // namespace lc
