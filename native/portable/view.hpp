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
- (BOOL)emit:(NSDictionary *)event;
// For hosts that place their editors another way.
- (void)mountEditor:(NSView *)editor key:(NSNumber *)key;
- (void)unmountEditor:(NSView *)editor key:(NSNumber *)key;
- (void)placeEditor:(NSView *)editor node:(NSDictionary *)node frame:(NSRect)frame;
- (void)sync:(NSArray *)nodes;
- (BOOL)focusKey:(NSInteger)key;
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

NSArray *applySemanticDelta(NSArray *prior, std::span<const uint8_t> packet);
