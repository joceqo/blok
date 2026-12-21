#import <AppKit/AppKit.h>

// Non-activating controls for the microphone session owned by an editor window.
@interface BlokSpeechPalette : NSObject
- (instancetype)initWithOwner:(NSWindow *)owner
                      toggle:(void (^)(void))toggle
                        stop:(void (^)(void))stop;
- (void)updatePhase:(NSString *)phase level:(unsigned)level;
- (void)close;
@end
