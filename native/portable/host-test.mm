#include "app.hpp"
#include "view.hpp"
#include <cstdlib>
#include <iostream>
#include "semantic-delta.hpp"
#include <array>

// Observe the native event boundary without adding inspection APIs to the host.
@interface LCRecordingView : LCView
@property(nonatomic, strong) NSMutableArray<NSDictionary *> *events;
@end
@implementation LCRecordingView
- (BOOL)emit:(NSDictionary *)event {
  [self.events addObject:event];
  return YES;
}
@end

static int failures = 0;
static void check(bool passed, const char *message) {
  if (!passed) {
    ++failures;
    std::cerr << "FAIL: " << message << '\n';
  }
}
static NSDictionary *editor(NSString *type, NSString *value) {
  return @{@"key": @1, @"role": @"textbox", @"x": @0, @"y": @0,
           @"width": @240, @"height": @40, @"opacity": @1,
           @"editor": @{@"type": type, @"value": value}};
}
int main() try {
  @autoreleasepool {
    {
      using namespace lc::wire;
      std::array<uint8_t, Batch::size + Record::size + 6> packet{};
      Batch::write(packet.data(), semanticVersion, packet.size(), 1);
      auto *update = packet.data() + Batch::size;
      Record::write(update, Record::size + 6, Kind::Update, 1, 60, Value::String);
      update[Record::size] = 'A';
      update[Record::size + 4] = 'B';
      NSArray *prior = @[editor(@"text", @"old")];
      NSArray *next = applySemanticDelta(prior, packet);
      NSString *value = next[0][@"editor"][@"value"];
      check(value.length == 3 && [value characterAtIndex:1] == 0 && [value characterAtIndex:2] == 'B',
            "binary editor update preserves embedded NUL");
      check([prior[0][@"editor"][@"value"] isEqual:@"old"], "updates must not mutate previous trees");
      bool rejected = false;
      try {
        applySemanticDelta(next, std::span(packet).first(packet.size() - 1));
      } catch (const std::runtime_error &) {
        rejected = true;
      }
      check(rejected, "truncated accessibility updates must be rejected");
      std::array<uint8_t, Batch::size + Record::size + 8> wrongType{};
      Batch::write(wrongType.data(), semanticVersion, wrongType.size(), 1);
      Record::write(wrongType.data() + Batch::size, Record::size + 8, Kind::Update, 1, 60, Value::Number);
      rejected = false;
      try {
        applySemanticDelta(next, wrongType);
      } catch (const std::runtime_error &) {
        rejected = true;
      }
      check(rejected && [next[0][@"editor"][@"value"] isEqual:value],
            "well-sized numeric textbox value must not replace accepted text");
    }
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    {
      LCElement *heading = [LCElement new];
      heading.nodeInfo = @{@"role" : @"heading", @"label" : @"Results", @"level" : @3};
      check([heading.accessibilityRole isEqual:@"AXHeading"] && [heading.accessibilityValue isEqual:@3],
            "a heading reports its level");
    }
    {
      Engine host;
      auto &rt = host.runtime();
      LCView *surface = [[LCView alloc] initWithFrame:NSMakeRect(0, 0, 40, 40)];
      surface->engine = &host;
      host.evaluate(R"(
        JSON.parse = function () { throw new Error("input must not parse JSON"); };
        this.acceptInput = function (event) {
          if (event.type === 'focus') return event.key === null;
          if (event.type === 'wheel') return event.deltaX === -0.5 && event.shiftKey === false;
          return event.type === 'edit' && event.key === 1 && event.composing === true &&
            event.value.length === 3 && event.value.charCodeAt(1) === 0 && event.value.charCodeAt(2) === 0xd800;
        };
      )", "native-input");
      surface->listener = std::make_shared<jsi::Function>(rt.global().getPropertyAsFunction(rt, "acceptInput"));
      const std::array<unichar, 3> units{'A', 0, 0xd800};
      NSString *value = [NSString stringWithCharacters:units.data() length:units.size()];
      check([surface emit:@{@"type": @"edit", @"key": @1, @"value": value, @"composing": @YES}],
            "input preserves UTF-16 code units and scalar types without JSON");
      check([surface emit:@{@"type": @"focus", @"key": NSNull.null}], "null focus key");
      check([surface emit:@{@"type": @"wheel", @"deltaX": @(-0.5), @"shiftKey": @NO}], "wheel scalar types");
      [surface dispose];
      check(![surface emit:@{@"type": @"blur"}] && host.errors.empty(), "disposal detaches input");
    }
    LCDelegate *delegate = [[LCDelegate alloc] init];
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 300, 150)
        styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
    window.releasedWhenClosed = NO;
    LCRecordingView *view = [[LCRecordingView alloc] initWithFrame:window.contentView.bounds];
    view.events = [NSMutableArray array];
    window.contentView = view;
    window.delegate = delegate;
    [window makeKeyAndOrderFront:nil];

    NSDictionary<NSNumber *, NSString *> *navigation = @{
      @115: @"Home", @116: @"PageUp", @119: @"End", @121: @"PageDown"
    };
    for (NSNumber *code in navigation) {
      NSEvent *event = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
          modifierFlags:0 timestamp:0 windowNumber:window.windowNumber context:nil
          characters:@"" charactersIgnoringModifiers:@"" isARepeat:NO keyCode:code.unsignedShortValue];
      check(event != nil, "synthesized a key event");
      if (!event)
        continue;
      [view keyDown:event];
      check([view.events.lastObject[@"key"] isEqual:navigation[code]], "navigation key reaches the portable host");
    }
    [view.events removeAllObjects];

    const NSRect caret = NSMakeRect(12, 18, 1, 15);
    view.caretRect = [NSValue valueWithRect:caret];
    const NSRect screen = [view firstRectForCharacterRange:NSMakeRange(4, 0) actualRange:nullptr];
    check(NSEqualRects([view convertRect:[window convertRectFromScreen:screen] fromView:nil], caret),
          "custom caret returns logical coordinates converted to screen points");
    view.caretRect = nil;
    check(NSEqualRects([view firstRectForCharacterRange:NSMakeRange(4, 0) actualRange:nullptr], NSZeroRect),
          "custom caret clears");

    [view sync:@[editor(@"text", @"controlled value")]];
    [view focusKey:1];
    NSTextField *field = (NSTextField *)view.editors[@1];
    NSTextView *fieldEditor = (NSTextView *)field.currentEditor;
    check(fieldEditor != nil, "text field acquired native focus");
    [view.events removeAllObjects];
    check(fieldEditor && ![view control:field textView:fieldEditor doCommandBySelector:@selector(moveLeft:)],
          "caret movement remains owned by the field editor");
    check([view.events.lastObject[@"type"] isEqual:@"editorNavigation"] &&
          [view.events.lastObject[@"key"] isEqual:@1], "field command interrupts its own scroll route");
    [view.events removeAllObjects];
    [view observeEditorPress:[view convertPoint:NSMakePoint(280, 100) toView:nil]];
    check(view.events.count == 0, "press outside the field is not an editor gesture");
    [view observeEditorPress:[field convertPoint:NSMakePoint(12, 8) toView:nil]];
    check(view.events.count == 1 && [view.events.lastObject[@"type"] isEqual:@"editorNavigation"] &&
          [view.events.lastObject[@"key"] isEqual:@1], "press in an already focused field claims scrolling");
    [(NSTextView *)field.currentEditor setSelectedRange:NSMakeRange(2, 4)];
    [view.events removeAllObjects];
    [view sync:@[editor(@"password", @"controlled value")]];
    field = (NSTextField *)view.editors[@1];
    check([field isKindOfClass:NSSecureTextField.class], "text to password masks mounted editor");
    check([field.stringValue isEqual:@"controlled value"], "password toggle preserves controlled value");
    check(field.currentEditor != nil, "password toggle preserves first responder");
    check(NSEqualRanges([(NSTextView *)field.currentEditor selectedRange], NSMakeRange(2, 4)),
          "password toggle preserves selection");
    check(view.events.count == 0, "controlled replacement emits no user edit or focus event");

    [view sync:@[editor(@"text", @"new")]];
    field = (NSTextField *)view.editors[@1];
    check(![field isKindOfClass:NSSecureTextField.class], "password to text reveals mounted editor");
    check([field.stringValue isEqual:@"new"], "replacement uses latest controlled value");
    check(NSEqualRanges([(NSTextView *)field.currentEditor selectedRange], NSMakeRange(2, 1)),
          "replacement clamps selection to controlled value");

    NSMutableDictionary *multiline = [editor(@"text", @"first\nsecond") mutableCopy];
    multiline[@"editor"] = @{@"multiline": @YES, @"value": @"first\nsecond"};
    [view sync:@[multiline]];
    [view focusKey:1];
    NSTextView *area = (NSTextView *)((NSScrollView *)view.editors[@1]).documentView;
    [view.events removeAllObjects];
    check(area && ![view textView:area doCommandBySelector:@selector(moveToEndOfDocumentAndModifySelection:)],
          "text area retains native selection extension");
    check([view.events.lastObject[@"type"] isEqual:@"editorNavigation"] &&
          [view.events.lastObject[@"key"] isEqual:@1], "text area reports the focused editor without an edit");
    if (area)
      [view textView:area doCommandBySelector:@selector(insertNewline:)];
    check(view.events.count == 1, "ordinary text commands are not caret notifications");
    NSView *viewport = view.editors[@1];
    [view observeEditorPress:[viewport convertPoint:NSMakePoint(12, 8) toView:nil]];
    check(view.events.count == 2 && [view.events.lastObject[@"type"] isEqual:@"editorNavigation"] &&
          [view.events.lastObject[@"key"] isEqual:@1], "press in a text area claims scrolling");

    {
      using namespace lc::wire;
      [view sync:@[multiline, @{@"key": @2, @"role": @"button", @"label": @"Action"}]];
      check(window.firstResponder == area && view.elements[@2], "focused editor and accessibility button mounted");
      LCRecordingView *other = [[LCRecordingView alloc] initWithFrame:view.bounds];
      NSMutableDictionary *peer = [multiline mutableCopy];
      peer[@"editor"] = @{@"multiline": @YES, @"value": @"peer text"};
      [other sync:@[peer]];
      NSScrollView *otherViewport = (NSScrollView *)other.editors[@1];
      NSTextView *otherArea = (NSTextView *)otherViewport.documentView;
      otherArea.selectedRange = NSMakeRange(2, 4);

      std::array<uint8_t, Batch::size + 2 * Record::size> packet{};
      Batch::write(packet.data(), semanticVersion, packet.size(), 2);
      auto *removal = packet.data() + Batch::size;
      for (const unsigned key : {1U, 2U}) {
        Record::write(removal, Record::size, Kind::Remove, key, 0, 0);
        removal += Record::size;
      }
      [view sync:applySemanticDelta(view.semantics, packet)];
      check(!view.editors[@1] && !viewport.superview && !view.elements[@2] && !view.accessibilityChildren.count,
            "removal detaches the editor and retires the accessibility button");
      check(other.editors[@1] == otherViewport && otherViewport.documentView == otherArea &&
            [otherArea.string isEqual:@"peer text"] && NSEqualRanges(otherArea.selectedRange, NSMakeRange(2, 4)),
            "removal preserves the other surface's editor, text and selection");
      [other dispose];
    }

    // Start secure too: cover the inverse transition independently of the first.
    [view sync:@[editor(@"password", @"secret")]];
    [view focusKey:0];
    [view sync:@[editor(@"text", @"secret")]];
    check(![view.editors[@1] isKindOfClass:NSSecureTextField.class],
          "initial password field can reveal its value");
    check(window.firstResponder == view, "unfocused replacement does not steal focus");

    for (NSNumber *key in @[@1, @2]) {
      [view sync:@[editor(@"text", @"value"),
                  @{@"key": @2, @"role": @"button", @"label": @"Action"}]];
      [view focusKey:key.integerValue];
      [view.events removeAllObjects];
      [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidResignKeyNotification object:window];
      check([view.events.lastObject[@"type"] isEqual:@"blur"], "window deactivation emits blur");
      [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidBecomeKeyNotification object:window];
      NSDictionary *event = view.events.lastObject;
      check([event[@"type"] isEqual:@"focus"] && [event[@"key"] isEqual:key],
            "window reactivation restores editor or button focus event");
    }
    for (NSDictionary *node in @[@{@"key": @2, @"role": @"button", @"disabled": @YES},
                                 @{@"key": @2, @"role": @"button", @"hidden": @YES},
                                 @{@"key": @3, @"role": @"button"}]) {
      [view focusKey:2];
      [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidResignKeyNotification object:window];
      [view sync:@[node]];
      [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidBecomeKeyNotification object:window];
      check(view.focusedKey == 0 && view.events.lastObject[@"key"] == NSNull.null,
            "reactivation clears disabled, hidden or removed focus targets");
    }
    [view dispose];
    window.delegate = nil;
    [window close];

    // As after the last window has closed: nobody touches the application any more.
    __block bool ended = false;
    LCDelegate *last = [[LCDelegate alloc] init];
    [NSTimer scheduledTimerWithTimeInterval:0.5
                                    repeats:NO
                                      block:^(NSTimer *) {
                                        [last applicationShouldTerminate:NSApp];
                                      }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
      if (ended)
        return;
      std::cerr << "FAIL: the application does not end without another event\n";
      std::_Exit(1);
    });
    [NSApp run];
    ended = true;
    if (!failures)
      std::cout << "AppKit editor replacement and window focus contracts passed.\n";
    return failures ? 1 : 0;
  }
} catch (const std::exception &error) {
  std::cerr << "FAIL: " << error.what() << '\n';
  return 1;
}
