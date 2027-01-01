#include "app.hpp"
#include "view.hpp"
#import <QuartzCore/CAShapeLayer.h>
#include <algorithm>
#include <cstring>
#include <iostream>

#include "semantic-delta.hpp"
using namespace lc;
struct SemanticField {
  NSString *group;
  NSString *name;
};
static SemanticField semanticField(uint32_t tag) {
#include "semantic-fields.inc"
}

static id semanticValue(uint32_t type, std::span<const uint8_t> data) {
  using namespace lc::wire;
  switch (type) {
    case Value::String: {
      // A boolean record can leave the next UTF-16 payload unaligned.
      std::vector<unichar> text(data.size() / 2);
      if (text.empty()) return @"";
      std::memcpy(text.data(), data.data(), data.size());
      return [[NSString alloc] initWithCharacters:text.data() length:text.size()];
    }
    case Value::Boolean: return @(bool(data.front()));
    case Value::Number: {
      double number = 0;
      std::memcpy(&number, data.data(), sizeof number);
      if (!std::isfinite(number)) throw std::runtime_error("Invalid semantic number");
      return @(number);
    }
    default: return nil;
  }
}

// Stage changes separately. Even a malformed final record must not mutate
// an existing editor or accessibility dictionary.
NSArray *applySemanticDelta(NSArray *prior, std::span<const uint8_t> packet) {
  using namespace lc::wire;
  NSMutableDictionary<NSNumber *, NSDictionary *> *rows = [NSMutableDictionary dictionary];
  NSMutableDictionary<NSNumber *, NSNumber *> *positions = [NSMutableDictionary dictionary];
  for (NSDictionary *row in prior) {
    positions[row[@"key"]] = @(positions.count);
    rows[row[@"key"]] = row;
  }
  NSMutableDictionary<NSNumber *, NSMutableDictionary *> *changed = [NSMutableDictionary dictionary];
  readSemanticDelta(packet, [&](auto kind, auto node, auto key, auto type, auto payload) {
    NSNumber *identifier = @(node);
    if (kind == Kind::SemanticReset) {
      [rows removeAllObjects];
      [positions removeAllObjects];
    } else if (kind == Kind::Remove) {
      [changed removeObjectForKey:identifier];
      [rows removeObjectForKey:identifier];
      [positions removeObjectForKey:identifier];
    } else if (kind == Kind::Insert) {
      positions[identifier] = @(key);
      if (!rows[identifier]) rows[identifier] = @{@"key": identifier};
    } else {
      if (!rows[identifier]) throw std::runtime_error("Unknown semantic node");
      auto field = semanticField(key);
      id value = semanticValue(type, payload);
      NSMutableDictionary *row = changed[identifier];
      if (!row) {
        row = [rows[identifier] mutableCopy];
        changed[identifier] = row;
      }
      if (!field.group.length) {
        row[field.name] = value;
      } else if ([field.group isEqual:@"clip"]) {
        NSMutableDictionary *clip = [row[@"clip"] mutableCopy] ?: [NSMutableDictionary dictionary];
        clip[field.name] = value;
        row[@"clip"] = clip.count ? clip : nil;
      } else {
        NSMutableDictionary *editor = [row[@"editor"] mutableCopy] ?: [NSMutableDictionary dictionary];
        if ([field.group isEqual:@"editor.textStyle"]) {
          NSMutableDictionary *style = [editor[@"textStyle"] mutableCopy] ?: [NSMutableDictionary dictionary];
          style[field.name] = value;
          editor[@"textStyle"] = style.count ? style : nil;
        } else if ([field.group isEqual:@"editor.foreground"]) {
          NSMutableArray *rgba = [editor[@"foreground"] mutableCopy] ?: [@[@0,@0,@0,@0] mutableCopy];
          if (value) rgba[field.name.integerValue] = value;
          editor[@"foreground"] = value ? rgba : nil;
        } else editor[field.name] = value;
        row[@"editor"] = editor.count ? editor : nil;
      }
      rows[identifier] = row;
    }
  });
  NSMutableArray *result = [NSMutableArray arrayWithCapacity:rows.count];
  for (NSUInteger i = 0; i < rows.count; ++i) [result addObject:NSNull.null];
  for (NSNumber *key in rows) {
    const auto i = positions[key].unsignedIntegerValue;
    if (i >= rows.count || result[i] != NSNull.null || !rows[key][@"role"])
      throw std::runtime_error("Invalid semantic order");
    result[i] = rows[key];
  }
  return result;
}


// The AppKit event is already a flat PlatformEvent. Construct that object
// directly; never stringify it or look up a user-replaceable global parser.
jsi::Object inputEvent(jsi::Runtime &rt, NSDictionary *event) {
  jsi::Object result(rt);
  for (NSString *field in event) {
    const char *name = field.UTF8String; // Only static ASCII host field names.
    id value = event[field];
    if (value == NSNull.null) {
      result.setProperty(rt, name, jsi::Value::null());
    } else if ([value isKindOfClass:NSString.class]) {
      NSString *text = value;
      std::u16string units(text.length, 0);
      if (!units.empty())
        [text getCharacters:reinterpret_cast<unichar *>(units.data()) range:NSMakeRange(0, text.length)];
      result.setProperty(rt, name, jsi::String::createFromUtf16(rt, units));
    } else if ([value isKindOfClass:NSNumber.class]) {
      if (CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID())
        result.setProperty(rt, name, bool([value boolValue]));
      else
        result.setProperty(rt, name, [value doubleValue]);
    } else {
      throw std::runtime_error("Unsupported native input field");
    }
  }
  return result;
}

static NSString *wheelPhase(NSEventPhase phase) {
  if (phase & NSEventPhaseCancelled)
    return @"cancelled";
  if (phase & NSEventPhaseEnded)
    return @"ended";
  if (phase & NSEventPhaseBegan)
    return @"began";
  if (phase & (NSEventPhaseChanged | NSEventPhaseStationary))
    return @"changed";
  if (phase & NSEventPhaseMayBegin)
    return @"mayBegin";
  return @"none";
}

static NSString *role(NSString *value) {
  return (@{
    @"text" : NSAccessibilityStaticTextRole,
    @"link" : NSAccessibilityLinkRole,
    @"heading" : @"AXHeading",
    @"button" : NSAccessibilityButtonRole,
    @"switch" : NSAccessibilityCheckBoxRole,
    @"checkbox" : NSAccessibilityCheckBoxRole,
    @"slider" : NSAccessibilitySliderRole,
    @"tab" : NSAccessibilityRadioButtonRole,
    @"tablist" : NSAccessibilityTabGroupRole,
    @"listbox" : NSAccessibilityListRole
  }[value]
              ?: NSAccessibilityGroupRole);
}
@implementation LCElement
- (NSString *)accessibilityRole {
  return role(self.nodeInfo[@"role"]);
}
- (NSString *)accessibilityLabel {
  return self.nodeInfo[@"label"];
}
- (NSURL *)accessibilityURL {
  NSString *href = self.nodeInfo[@"href"];
  return href ? [NSURL URLWithString:href] : nil;
}
- (BOOL)isAccessibilityEnabled {
  return ![self.nodeInfo[@"disabled"] boolValue] && ![self.nodeInfo[@"hidden"] boolValue];
}
- (BOOL)isAccessibilityFocused {
  return self.owner.focusedKey == [self.nodeInfo[@"key"] integerValue];
}
- (void)setAccessibilityFocused:(BOOL)value {
  if (value)
    [self.owner focusKey:[self.nodeInfo[@"key"] integerValue]];
}
- (id)accessibilityValue {
  // AppKit reports a heading's level as its value.
  if ([self.nodeInfo[@"role"] isEqual:@"heading"])
    return self.nodeInfo[@"level"];
  return self.nodeInfo[@"valueText"] ?: self.nodeInfo[@"valueNow"] ?: self.nodeInfo[@"checked"] ?: self.nodeInfo[@"selected"];
}
- (id)accessibilityParent {
  return self.owner.elements[self.nodeInfo[@"parent"]] ?: self.owner;
}
- (NSArray *)accessibilityChildren {
  NSMutableArray *children = [NSMutableArray array];
  for (NSDictionary *n in self.owner.semantics)
    if ([n[@"parent"] isEqual:self.nodeInfo[@"key"]] && ![n[@"hidden"] boolValue]) {
      id element = self.owner.editors[n[@"key"]] ?: self.owner.elements[n[@"key"]];
      if (element)
        [children addObject:element];
    }
  return children;
}
- (NSRect)accessibilityFrame {
  NSDictionary *n = self.nodeInfo;
  NSRect rect = NSMakeRect([n[@"x"] doubleValue], [n[@"y"] doubleValue], [n[@"width"] doubleValue],
                           [n[@"height"] doubleValue]);
  return [self.owner.window convertRectToScreen:[self.owner convertRect:rect toView:nil]];
}
- (BOOL)isAccessibilitySelectorAllowed:(SEL)selector {
  NSString *r = self.nodeInfo[@"role"];
  if (selector == @selector(accessibilityPerformIncrement) ||
      selector == @selector(accessibilityPerformDecrement))
    return [r isEqual:@"slider"];
  if (selector == @selector(accessibilityPerformPress))
    return [@[ @"button", @"link", @"checkbox", @"switch", @"tab" ] containsObject:r];
  return [super isAccessibilitySelectorAllowed:selector];
}
- (BOOL)accessibilityPerformPress {
  if (![self isAccessibilityEnabled])
    return NO;
  [self.owner emit:@{@"type" : @"activate", @"key" : self.nodeInfo[@"key"]}];
  return YES;
}
- (BOOL)accessibilityPerformIncrement {
  [self.owner focusKey:[self.nodeInfo[@"key"] integerValue]];
  [self.owner emit:@{@"type" : @"keydown", @"key" : @"ArrowRight", @"code" : @"ArrowRight"}];
  return YES;
}
- (BOOL)accessibilityPerformDecrement {
  [self.owner focusKey:[self.nodeInfo[@"key"] integerValue]];
  [self.owner emit:@{@"type" : @"keydown", @"key" : @"ArrowLeft", @"code" : @"ArrowLeft"}];
  return YES;
}
@end

@implementation LCSurfaceWindow
- (void)sendEvent:(NSEvent *)event {
  LCView *surface = self.contentView;
  if (event.type == NSEventTypeLeftMouseDown && [surface isKindOfClass:LCView.class])
    [surface observeEditorPress:event.locationInWindow];
  [super sendEvent:event];
}
@end

@implementation LCView
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (self) {
    self.wantsLayer = YES;
    self.elements = [NSMutableDictionary dictionary];
    self.editors = [NSMutableDictionary dictionary];
    self.semantics = @[];
  }
  return self;
}
- (BOOL)isFlipped {
  return YES;
}
// AppKit expects screen points. The view is flipped, so conversion handles
// the top-left logical origin without applying the display scale a second time.
- (NSRect)firstRectForCharacterRange:(NSRange)range actualRange:(NSRangePointer)actual {
  if (actual)
    *actual = NSMakeRange(self.caretRect ? range.location : NSNotFound, 0);
  if (!self.caretRect || !self.window)
    return NSZeroRect;
  return [self.window convertRectToScreen:[self convertRect:self.caretRect.rectValue toView:nil]];
}
- (BOOL)acceptsFirstResponder {
  return YES;
}
- (BOOL)isAccessibilityElement {
  return YES;
}
- (NSString *)accessibilityRole {
  return NSAccessibilityGroupRole;
}
- (NSString *)accessibilityLabel {
  return self.window.title;
}
- (id)accessibilityFocusedUIElement {
  return self.editors[@(self.focusedKey)] ?: self.elements[@(self.focusedKey)] ?: self;
}
- (NSArray *)accessibilityChildren {
  NSMutableArray *children = [NSMutableArray array];
  for (NSDictionary *n in self.semantics)
    if (![n[@"hidden"] boolValue] && !self.elements[n[@"parent"]]) {
      id element = self.editors[n[@"key"]] ?: self.elements[n[@"key"]];
      if (element)
        [children addObject:element];
    }
  return children;
}
- (BOOL)emit:(NSDictionary *)event {
  if (!listener || !engine)
    return NO;
  // The callback may destroy this surface before throwing. The application owns
  // the engine for the whole event dispatch, even after dispose clears our link.
  Engine *eventEngine = engine;
  try {
    auto &rt = eventEngine->runtime();
    auto value = inputEvent(rt, event);
    auto callback = listener;
    auto result = callback->call(rt, value);
    rt.drainMicrotasks();
    return result.isBool() && result.getBool();
  } catch (const std::exception &error) {
    eventEngine->errors.emplace_back(error.what());
    std::cerr << error.what() << '\n';
    return NO;
  }
}
- (BOOL)emit:(NSDictionary *)event otherwise:(dispatch_block_t)fallback {
  return [self emit:event];
}
- (BOOL)listens {
  return listener != nullptr;
}
- (BOOL)isAhead:(NSNumber *)key {
  return NO;
}
- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if (self.tracking)
    [self removeTrackingArea:self.tracking];
  self.tracking =
      [[NSTrackingArea alloc] initWithRect:self.bounds
                                   options:NSTrackingMouseMoved | NSTrackingMouseEnteredAndExited |
                                           NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect
                                     owner:self
                                  userInfo:nil];
  [self addTrackingArea:self.tracking];
}
- (NSDictionary *)pointer:(NSEvent *)event type:(NSString *)type {
  NSPoint p = [self convertPoint:event.locationInWindow fromView:nil];
  return @{
    @"type" : type,
    @"x" : @(p.x),
    @"y" : @(p.y),
    @"buttons" : @(NSEvent.pressedMouseButtons),
    @"button" : @(event.buttonNumber),
    @"pointerId" : @1,
    @"pointerType" : @"mouse",
    @"timeStamp" : @(event.timestamp * 1000.0),
    @"shiftKey" : @((event.modifierFlags & NSEventModifierFlagShift) != 0),
    @"ctrlKey" : @((event.modifierFlags & NSEventModifierFlagControl) != 0),
    @"altKey" : @((event.modifierFlags & NSEventModifierFlagOption) != 0),
    @"metaKey" : @((event.modifierFlags & NSEventModifierFlagCommand) != 0)
  };
}
- (void)mouseDown:(NSEvent *)e {
  [self emit:[self pointer:e type:@"pointerdown"]];
}
- (void)mouseUp:(NSEvent *)e {
  [self emit:[self pointer:e type:@"pointerup"]];
}
- (void)mouseDragged:(NSEvent *)e {
  [self emit:[self pointer:e type:@"pointermove"]];
}
- (void)mouseMoved:(NSEvent *)e {
  [self emit:[self pointer:e type:@"pointermove"]];
}
- (void)mouseExited:(NSEvent *)e {
  [self emit:@{@"type" : @"leave"}];
}
- (void)scrollWheel:(NSEvent *)e {
  NSPoint p = [self convertPoint:e.locationInWindow fromView:nil];
  [self emit:@{
    @"type" : @"wheel",
    @"phase" : wheelPhase(e.phase),
    @"momentumPhase" : wheelPhase(e.momentumPhase),
    @"x" : @(p.x),
    @"y" : @(p.y),
    @"deltaX" : @(-e.scrollingDeltaX),
    @"deltaY" : @(-e.scrollingDeltaY),
    @"deltaZ" : @0,
    @"deltaMode" : @(e.hasPreciseScrollingDeltas ? 0 : 1),
    @"shiftKey" : @((e.modifierFlags & NSEventModifierFlagShift) != 0),
    @"ctrlKey" : @((e.modifierFlags & NSEventModifierFlagControl) != 0),
    @"altKey" : @((e.modifierFlags & NSEventModifierFlagOption) != 0),
    @"metaKey" : @((e.modifierFlags & NSEventModifierFlagCommand) != 0)
  }];
}
- (NSString *)key:(NSEvent *)e {
  switch (e.keyCode) {
  case 48:
    return @"Tab";
  case 53:
    return @"Escape";
  case 36:
  case 76:
    return @"Enter";
  case 49:
    return @" ";
  case 115:
    return @"Home";
  case 116:
    return @"PageUp";
  case 119:
    return @"End";
  case 121:
    return @"PageDown";
  case 123:
    return @"ArrowLeft";
  case 124:
    return @"ArrowRight";
  case 125:
    return @"ArrowDown";
  case 126:
    return @"ArrowUp";
  default:
    return e.charactersIgnoringModifiers ?: @"";
  }
}
- (BOOL)sendKey:(NSEvent *)e otherwise:(dispatch_block_t)fallback {
  NSString *key = [self key:e];
  NSDictionary *event = @{
    @"type" : @"keydown",
    @"key" : key,
    @"code" : key,
    @"repeat" : @(e.isARepeat),
    @"shiftKey" : @((e.modifierFlags & NSEventModifierFlagShift) != 0),
    @"ctrlKey" : @((e.modifierFlags & NSEventModifierFlagControl) != 0),
    @"altKey" : @((e.modifierFlags & NSEventModifierFlagOption) != 0),
    @"metaKey" : @((e.modifierFlags & NSEventModifierFlagCommand) != 0)
  };
  return [self emit:event otherwise:fallback];
}
- (void)declineKey:(NSEvent *)e {
  [super keyDown:e];
}
- (void)keyDown:(NSEvent *)e {
  if (![self sendKey:e otherwise:^{ [self declineKey:e]; }])
    [self declineKey:e];
}
- (BOOL)sendCommand:(SEL)selector of:(NSTextView *)text {
  return [self sendKey:NSApp.currentEvent
             otherwise:^{
               // The focus can have moved since.
               if (self.window.firstResponder != text)
                 return;
               self.replaying = YES;
               [text doCommandBySelector:selector];
               self.replaying = NO;
             }];
}
- (BOOL)moveFocus:(NSInteger)key {
  NSView *editor = self.editors[@(key)];
  if (editor.hidden)
    return NO;
  if (editor) {
    if ([editor isKindOfClass:NSScrollView.class])
      [self.window makeFirstResponder:((NSScrollView *)editor).documentView];
    else
      [self.window makeFirstResponder:editor];
  } else
    [self.window makeFirstResponder:self];
  self.focusedKey = key;
  return YES;
}
- (void)announceFocus:(NSInteger)key {
  NSAccessibilityPostNotification(self.editors[@(key)] ?: self.elements[@(key)] ?: self,
                                  NSAccessibilityFocusedUIElementChangedNotification);
}
- (BOOL)focusKey:(NSInteger)key {
  if (![self moveFocus:key])
    return NO;
  [self emit:@{@"type" : @"focus", @"key" : key ? @(key) : NSNull.null}];
  [self announceFocus:key];
  return YES;
}
- (BOOL)selectEditor:(NSInteger)key {
  [self focusKey:key];
  return [self selectText:key];
}
- (BOOL)selectText:(NSInteger)key {
  NSView *editor = self.editors[@(key)];
  if ([editor isKindOfClass:NSTextField.class])
    [(NSTextField *)editor selectText:nil];
  else if ([editor isKindOfClass:NSScrollView.class])
    [((NSScrollView *)editor).documentView selectAll:nil];
  return editor != nil;
}
- (void)controlTextDidBeginEditing:(NSNotification *)notification {
  if (self.syncing)
    return;
  NSInteger key = [((NSControl *)notification.object).identifier integerValue];
  self.focusedKey = key;
  [self emit:@{@"type" : @"focus", @"key" : @(key)}];
}
- (void)controlTextDidChange:(NSNotification *)notification {
  [self editChanged:notification.object];
}
- (void)textDidChange:(NSNotification *)notification {
  [self editChanged:notification.object];
}
- (void)textDidBeginEditing:(NSNotification *)notification {
  if (self.syncing)
    return;
  NSInteger key = [((NSTextView *)notification.object).identifier integerValue];
  self.focusedKey = key;
  [self emit:@{@"type" : @"focus", @"key" : @(key)}];
}
- (void)editChanged:(id)sender {
  if (self.syncing)
    return;
  NSInteger key = [[sender identifier] integerValue];
  NSString *value;
  NSTextView *text;
  if ([sender isKindOfClass:NSTextField.class]) {
    value = [sender stringValue];
    text = (NSTextView *)[sender currentEditor];
  } else {
    text = sender;
    value = text.string;
  }
  [self emit:@{
    @"type" : @"edit",
    @"key" : @(key),
    @"value" : value ?: @"",
    @"composing" : @(text.hasMarkedText)
  }];
}
- (void)observeEditorPress:(NSPoint)windowPoint {
  NSNumber *key = @(self.focusedKey);
  NSView *editor = self.editors[key];
  if (self.syncing || !editor || editor.hidden)
    return;
  // hitTest: expects coordinates in the receiver's superview.
  NSView *hit = [self hitTest:[self.superview convertPoint:windowPoint fromView:nil]];
  NSView *field = [editor isKindOfClass:NSTextField.class] ? [(NSTextField *)editor currentEditor] : nil;
  if (hit && ([hit isDescendantOf:editor] || (field && [hit isDescendantOf:field])))
    [self emit:@{@"type" : @"editorNavigation", @"key" : key}];
}
- (void)notifyEditorNavigation:(SEL)selector identifier:(NSString *)identifier {
  // AppKit resolves keyboard bindings to commands, including modified and
  // selection-extending moves. Observe ownership without replaying a key or
  // consuming the command, even if the portable listener handles the event.
  NSInteger key = identifier.integerValue;
  if (self.syncing || !key || key != self.focusedKey)
    return;
  NSString *name = NSStringFromSelector(selector);
  if ([name hasPrefix:@"move"] || [name hasPrefix:@"pageUp"] || [name hasPrefix:@"pageDown"] ||
      [name hasPrefix:@"scroll"] || [name hasPrefix:@"select"])
    [self emit:@{@"type" : @"editorNavigation", @"key" : @(key)}];
}
- (BOOL)control:(NSControl *)control textView:(NSTextView *)text doCommandBySelector:(SEL)selector {
  if (self.replaying)
    return NO;
  [self notifyEditorNavigation:selector identifier:control.identifier];
  if (text.hasMarkedText)
    return NO;
  if (selector == @selector(insertTab:) || selector == @selector(insertBacktab:) ||
      selector == @selector(cancelOperation:) || selector == @selector(insertNewline:))
    return [self sendCommand:selector of:text];
  return NO;
}
- (BOOL)textView:(NSTextView *)text doCommandBySelector:(SEL)selector {
  if (self.replaying)
    return NO;
  [self notifyEditorNavigation:selector identifier:text.identifier];
  if (text.hasMarkedText)
    return NO;
  if (selector == @selector(insertTab:) || selector == @selector(insertBacktab:) ||
      selector == @selector(cancelOperation:))
    return [self sendCommand:selector of:text];
  return NO;
}
- (BOOL)textView:(NSTextView *)text
    shouldChangeTextInRange:(NSRange)range
          replacementString:(NSString *)replacement {
  if (text.hasMarkedText)
    return YES;
  NSNumber *key = @([text.identifier integerValue] ?: self.focusedKey);
  NSDictionary *description = nil;
  for (NSDictionary *n in self.semantics)
    if ([n[@"key"] isEqual:key]) {
      description = n[@"editor"];
      break;
    }
  NSNumber *max = description[@"maxLength"];
  return !max || text.string.length - range.length + replacement.length <= max.unsignedIntegerValue;
}
- (void)mountEditor:(NSView *)editor key:(NSNumber *)key {
  [self addSubview:editor];
}
- (void)unmountEditor:(NSView *)editor key:(NSNumber *)key {
  [editor removeFromSuperview];
}
// Clip native editors to the same rectangular ancestor intersection as canvas content.
- (void)placeEditor:(NSView *)editor node:(NSDictionary *)node frame:(NSRect)frame {
  editor.frame = frame;
  NSDictionary *clip = node[@"clip"];
  if (!clip) {
    editor.layer.mask = nil;
    return;
  }
  NSRect intersection =
      NSIntersectionRect(frame, NSMakeRect([clip[@"x"] doubleValue], [clip[@"y"] doubleValue],
                                           [clip[@"w"] doubleValue], [clip[@"h"] doubleValue]));
  CAShapeLayer *mask = [CAShapeLayer layer];
  CGPathRef path = CGPathCreateWithRect(CGRectMake(intersection.origin.x - frame.origin.x,
                                                   intersection.origin.y - frame.origin.y,
                                                   intersection.size.width, intersection.size.height),
                                        nullptr);
  mask.path = path;
  editor.layer.mask = mask;
  CGPathRelease(path);
}
- (void)sync:(NSArray *)nodes {
  self.syncing = YES;
  @try {
    self.semantics = nodes;
    NSMutableSet *live = [NSMutableSet set];
    for (NSDictionary *n in nodes) {
      NSNumber *key = n[@"key"];
      [live addObject:key];
      NSDictionary *description = n[@"editor"];
      if (description) {
        [self.elements removeObjectForKey:key];
        NSView *native = self.editors[key];
        BOOL multiline = [description[@"multiline"] boolValue];
        BOOL secure = !multiline && [description[@"type"] isEqual:@"password"];
        BOOL restoreFocus = NO;
        NSRange selection = NSMakeRange(0, 0);
        if (native &&
            (multiline != [native isKindOfClass:NSScrollView.class] ||
             (!multiline && secure != [native isKindOfClass:NSSecureTextField.class]))) {
          NSTextView *text = [native isKindOfClass:NSScrollView.class]
                                ? (NSTextView *)((NSScrollView *)native).documentView
                                : (NSTextView *)((NSTextField *)native).currentEditor;
          restoreFocus = text && self.window.firstResponder == text;
          if (restoreFocus)
            selection = text.selectedRange;
          // Finish the old editor without emitting a user edit or focus change.
          // The replacement is synchronized from the controlled description below.
          if ([native isKindOfClass:NSTextField.class])
            ((NSTextField *)native).delegate = nil;
          else
            text.delegate = nil;
          if (restoreFocus)
            [self.window makeFirstResponder:self];
          [self unmountEditor:native key:key];
          [self.editors removeObjectForKey:key];
          native = nil;
        }
        if (!native) {
          if (multiline) {
            NSScrollView *scroll = [[NSScrollView alloc] initWithFrame:NSZeroRect];
            scroll.drawsBackground = NO;
            scroll.hasVerticalScroller = YES;
            NSTextView *text = [[NSTextView alloc] initWithFrame:NSZeroRect];
            text.drawsBackground = NO;
            text.delegate = self;
            text.allowsUndo = YES;
            text.identifier = key.stringValue;
            text.verticallyResizable = YES;
            text.autoresizingMask = NSViewWidthSizable;
            scroll.documentView = text;
            native = scroll;
          } else {
            NSTextField *field = secure
                                     ? [[NSSecureTextField alloc] initWithFrame:NSZeroRect]
                                     : [[NSTextField alloc] initWithFrame:NSZeroRect];
            field.bordered = NO;
            field.bezeled = NO;
            field.drawsBackground = NO;
            field.delegate = self;
            field.identifier = key.stringValue;
            field.focusRingType = NSFocusRingTypeNone;
            native = field;
          }
          self.editors[key] = native;
          [self mountEditor:native key:key];
        }
        const CGFloat padding =
            description[@"textStyle"][@"padding"] ? [description[@"textStyle"][@"padding"] doubleValue] : 10;
        native.wantsLayer = YES;
        native.hidden = [n[@"hidden"] boolValue];
        native.alphaValue = [n[@"opacity"] doubleValue];
        [self placeEditor:native
                     node:n
                    frame:NSMakeRect([n[@"x"] doubleValue] + padding, [n[@"y"] doubleValue] + padding,
                                     std::max(0.0, [n[@"width"] doubleValue] - padding * 2),
                                     std::max(0.0, [n[@"height"] doubleValue] - padding * 2))];
        NSDictionary *style = description[@"textStyle"] ?: @{};
        CGFloat fontSize = style[@"fontSize"] ? [style[@"fontSize"] doubleValue] : 16;
        NSFont *font = [NSFont fontWithName:style[@"fontFamily"] ?: @"" size:fontSize]
                           ?: [NSFont systemFontOfSize:fontSize];
        NSArray *rgba = description[@"foreground"];
        CGFloat alpha = rgba.count == 4 ? [rgba[3] doubleValue] : 1;
        NSColor *foreground = rgba.count == 4
                                  ? [NSColor colorWithSRGBRed:alpha != 0 ? [rgba[0] doubleValue] / alpha : 0
                                                        green:alpha != 0 ? [rgba[1] doubleValue] / alpha : 0
                                                         blue:alpha != 0 ? [rgba[2] doubleValue] / alpha : 0
                                                        alpha:alpha]
                                  : NSColor.whiteColor;
        NSTextAlignment alignment = [style[@"textAlign"] isEqual:@"center"]  ? NSTextAlignmentCenter
                                    : [style[@"textAlign"] isEqual:@"right"] ? NSTextAlignmentRight
                                                                             : NSTextAlignmentLeft;
        NSString *value = description[@"value"] ?: @"";
        BOOL enabled = ![n[@"disabled"] boolValue] && !native.hidden;
        if ([native isKindOfClass:NSTextField.class]) {
          auto *field = (NSTextField *)native;
          field.font = font;
          field.textColor = foreground;
          field.alignment = alignment;
          field.enabled = enabled;
          field.editable = enabled && ![description[@"readOnly"] boolValue];
          field.selectable = enabled;
          field.placeholderString = description[@"placeholder"];
          field.accessibilityLabel = n[@"label"];
          NSTextView *text = (NSTextView *)field.currentEditor;
          if (![field.stringValue isEqual:value] && !text.hasMarkedText && ![self isAhead:key]) {
            NSRange selection = text.selectedRange;
            field.stringValue = value;
            if (text)
              [text setSelectedRange:NSMakeRange(std::min(selection.location, value.length),
                                                 std::min(selection.length,
                                                     value.length - std::min(selection.location, value.length)))];
          }
        } else {
          NSTextView *text = (NSTextView *)((NSScrollView *)native).documentView;
          text.font = font;
          text.textColor = foreground;
          text.alignment = alignment;
          text.automaticSpellingCorrectionEnabled = [description[@"spellCheck"] boolValue];
          text.continuousSpellCheckingEnabled = [description[@"spellCheck"] boolValue];
          text.editable = enabled && ![description[@"readOnly"] boolValue];
          text.selectable = enabled;
          text.accessibilityLabel = n[@"label"];
          text.textContainer.containerSize = NSMakeSize(native.bounds.size.width, CGFLOAT_MAX);
          text.textContainer.widthTracksTextView = YES;
          if (![text.string isEqual:value] && !text.hasMarkedText && ![self isAhead:key]) {
            NSRange selection = text.selectedRange;
            text.string = value;
            text.selectedRange =
                NSMakeRange(std::min(selection.location, value.length),
                            std::min(selection.length, value.length - std::min(selection.location, value.length)));
          }
        }
        if (restoreFocus && enabled) {
          NSView *responder = [native isKindOfClass:NSScrollView.class]
                                  ? ((NSScrollView *)native).documentView
                                  : native;
          [self.window makeFirstResponder:responder];
          NSTextView *text = [native isKindOfClass:NSScrollView.class]
                                ? (NSTextView *)responder
                                : (NSTextView *)((NSTextField *)native).currentEditor;
          const NSUInteger start = std::min(selection.location, value.length);
          text.selectedRange = NSMakeRange(start, std::min(selection.length, value.length - start));
        }
      } else {
        LCElement *element = self.elements[key];
        if (!element) {
          element = [[LCElement alloc] init];
          element.owner = self;
          self.elements[key] = element;
        }
        element.nodeInfo = n;
      }
    }
    for (NSNumber *key in self.elements.allKeys)
      if (![live containsObject:key])
        [self.elements removeObjectForKey:key];
    for (NSNumber *key in self.editors.allKeys)
      if (![live containsObject:key]) {
        [self unmountEditor:self.editors[key] key:key];
        [self.editors removeObjectForKey:key];
      }
  } @finally {
    self.syncing = NO;
  }
}
- (void)dispose {
  listener.reset();
  [self sync:@[]];
  self.caretRect = nil;
  engine = nullptr;
}
@end

@implementation LCDelegate
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
  return YES;
}
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
  if (!self.terminating) {
    self.terminating = YES;
    for (NSWindow *window in [sender.windows copy]) {
      LCView *view = window.contentView;
      if ([view isKindOfClass:LCView.class])
        [view emit:@{@"type" : @"close"}];
    }
  }
  lc::stopApplication();
  return NSTerminateCancel;
}
- (BOOL)windowShouldClose:(NSWindow *)window {
  LCView *v = window.contentView;
  if ([v isKindOfClass:LCView.class] && [v listens]) {
    [v emit:@{@"type" : @"close"}];
    return NO;
  }
  return YES;
}
- (void)windowDidResignKey:(NSNotification *)notification {
  LCView *view = ((NSWindow *)notification.object).contentView;
  if ([view isKindOfClass:LCView.class])
    [view emit:@{@"type" : @"blur"}];
}
- (void)windowDidBecomeKey:(NSNotification *)notification {
  LCView *view = ((NSWindow *)notification.object).contentView;
  if (![view isKindOfClass:LCView.class])
    return;
  // AppKit keeps its first responder across deactivation; portable input clears
  // focus on blur. Restore only a still-visible, enabled semantic target.
  NSNumber *key = nil;
  for (NSDictionary *node in view.semantics)
    if ([node[@"key"] integerValue] == view.focusedKey &&
        ![node[@"hidden"] boolValue] && ![node[@"disabled"] boolValue]) {
      key = node[@"key"];
      break;
    }
  view.focusedKey = key.integerValue;
  [view emit:@{@"type" : @"focus", @"key" : key ?: NSNull.null}];
}
@end
