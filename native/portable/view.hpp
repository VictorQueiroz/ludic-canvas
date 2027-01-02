#pragma once
#include "engine.hpp"
#include <span>
#import <AppKit/AppKit.h>

using namespace lc;
@class LCView;

@interface LCElement : NSAccessibilityElement
@property(nonatomic, weak) LCView *owner;
@property(nonatomic, strong) NSDictionary *nodeInfo;
@end

// A root's view without its pixels: input, text editors and accessibility.
@interface LCView : NSView <NSTextFieldDelegate, NSTextViewDelegate> {
@public
  Engine *engine;
  std::shared_ptr<jsi::Function> listener;
}
@property(nonatomic, strong) NSMutableDictionary<NSNumber *, LCElement *> *elements;
@property(nonatomic, strong) NSMutableDictionary<NSNumber *, NSView *> *editors;
@property(nonatomic, strong) NSArray<NSDictionary *> *semantics;
@property(nonatomic, strong) NSTrackingArea *tracking;
@property(nonatomic, strong) NSValue *caretRect;
- (NSRect)firstRectForCharacterRange:(NSRange)range actualRange:(NSRangePointer)actual;
@property(nonatomic) NSInteger focusedKey;
@property(nonatomic) BOOL syncing;
@property(nonatomic) BOOL replaying;
- (BOOL)emit:(NSDictionary *)event;
// Whether the event is settled: the application took it, or `fallback` runs once it has declined it.
- (BOOL)emit:(NSDictionary *)event otherwise:(dispatch_block_t)fallback;
- (BOOL)listens;
// The user has typed what the application has yet to see, so its value for this editor is out of date.
- (BOOL)isAhead:(NSNumber *)key;
// For hosts that place their editors another way.
- (void)mountEditor:(NSView *)editor key:(NSNumber *)key;
- (void)unmountEditor:(NSView *)editor key:(NSNumber *)key;
- (void)placeEditor:(NSView *)editor node:(NSDictionary *)node frame:(NSRect)frame;
- (void)sync:(NSArray *)nodes;
- (BOOL)focusKey:(NSInteger)key;
// As focusKey:, without telling the application.
- (BOOL)moveFocus:(NSInteger)key;
- (void)announceFocus:(NSInteger)key;
- (BOOL)selectText:(NSInteger)key;
- (BOOL)selectEditor:(NSInteger)key;
- (void)observeEditorPress:(NSPoint)windowPoint;
- (void)editChanged:(id)sender;
- (void)dispose;
@end

// A focused NSTextField may route presses straight to AppKit's shared
// field editor. Observe the window dispatch, never replace its responder.
@interface LCSurfaceWindow : NSWindow
@end

@interface LCDelegate : NSObject <NSApplicationDelegate, NSWindowDelegate>
@property(nonatomic) Engine *engine;
@property(nonatomic) BOOL terminating;
@end

jsi::Object inputEvent(jsi::Runtime &rt, NSDictionary *event);
NSArray *applySemanticDelta(NSArray *prior, std::span<const uint8_t> packet);
