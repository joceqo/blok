#import "macos_speech_palette.h"

// A click operates the recorder while the foreground app keeps the keyboard.
@interface BlokSpeechButton : NSButton
@end
@implementation BlokSpeechButton
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
@end

@interface BlokSpeechMeter : NSView
@property unsigned level;
@property BOOL listening;
@end
@implementation BlokSpeechMeter
- (void)drawRect:(NSRect)dirty {
    for (NSInteger i = 0; i < 5; i++) {
        NSColor *color = self.listening && self.level > i * 20 ? NSColor.systemGreenColor : NSColor.tertiaryLabelColor;
        [color setFill];
        [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(4, 1 + i * 6, 12, 3) xRadius:1.5 yRadius:1.5] fill];
    }
}
@end

@interface BlokSpeechPalette ()
@property(strong) NSPanel *panel;
@property(weak) NSWindow *owner;
@property(strong) BlokSpeechMeter *meter;
@property(strong) NSButton *toggleButton;
@property(copy) void (^toggleAction)(void);
@property(copy) void (^stopAction)(void);
@property(copy) NSString *phase;
@end

@implementation BlokSpeechPalette
- (NSButton *)button:(NSString *)symbol label:(NSString *)label action:(SEL)action {
    NSButton *button = [BlokSpeechButton buttonWithImage:[NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil]
                                         target:self action:action];
    button.bordered = NO;
    button.imageScaling = NSImageScaleProportionallyDown;
    button.wantsLayer = YES;
    button.layer.cornerRadius = 13;
    button.toolTip = label;
    [button setAccessibilityLabel:label];
    [button.widthAnchor constraintEqualToConstant:26].active = YES;
    [button.heightAnchor constraintEqualToConstant:26].active = YES;
    return button;
}
- (instancetype)initWithOwner:(NSWindow *)owner toggle:(void (^)(void))toggle stop:(void (^)(void))stop {
    if (!(self = [super init])) return nil;
    _owner = owner;
    _toggleAction = [toggle copy];
    _stopAction = [stop copy];
    NSRect bounds = NSMakeRect(0, 0, 42, 151);
    _panel = [[NSPanel alloc] initWithContentRect:bounds
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:YES];
    _panel.title = @"Transcription Blok";
    _panel.level = NSFloatingWindowLevel;
    _panel.hidesOnDeactivate = NO;
    _panel.canHide = NO;
    _panel.releasedWhenClosed = NO;
    _panel.opaque = NO;
    _panel.backgroundColor = NSColor.clearColor;
    _panel.hasShadow = YES;
    _panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary |
                                NSWindowCollectionBehaviorIgnoresCycle;

    NSVisualEffectView *surface = [[NSVisualEffectView alloc] initWithFrame:bounds];
    surface.material = NSVisualEffectMaterialHUDWindow;
    surface.state = NSVisualEffectStateActive;
    surface.wantsLayer = YES;
    surface.layer.cornerRadius = 20;
    surface.layer.masksToBounds = YES;
    _panel.contentView = surface;
    NSImageView *mark = [NSImageView imageViewWithImage:NSApp.applicationIconImage];
    [mark.widthAnchor constraintEqualToConstant:24].active = YES;
    [mark.heightAnchor constraintEqualToConstant:24].active = YES;
    _meter = [BlokSpeechMeter new];
    [_meter.widthAnchor constraintEqualToConstant:20].active = YES;
    [_meter.heightAnchor constraintEqualToConstant:28].active = YES;
    _toggleButton = [self button:@"pause.fill" label:@"Mettre la transcription en pause" action:@selector(toggle:)];
    NSButton *end = [self button:@"stop.fill" label:@"Terminer la transcription" action:@selector(stop:)];
    end.contentTintColor = NSColor.systemRedColor;
    end.layer.backgroundColor = [NSColor.systemRedColor colorWithAlphaComponent:0.16].CGColor;
    NSStackView *stack = [NSStackView stackViewWithViews:@[mark, _meter, _toggleButton, end]];
    stack.orientation = NSUserInterfaceLayoutOrientationVertical;
    stack.spacing = 6;
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    [surface addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[[stack.centerXAnchor constraintEqualToAnchor:surface.centerXAnchor],
                                               [stack.centerYAnchor constraintEqualToAnchor:surface.centerYAnchor]]];
    NSNotificationCenter *events = NSNotificationCenter.defaultCenter;
    for (NSString *name in @[NSApplicationDidBecomeActiveNotification, NSApplicationDidResignActiveNotification,
                             NSApplicationDidChangeScreenParametersNotification]) {
        [events addObserver:self selector:@selector(visibilityChanged:) name:name object:NSApp];
    }
    return self;
}
- (void)toggle:(id)sender { self.toggleAction(); }
- (void)stop:(id)sender { self.stopAction(); }

- (void)visibilityChanged:(NSNotification *)notification {
    if (NSApp.isActive || !self.phase) { [self.panel orderOut:nil]; return; }
    NSScreen *screen = self.owner.screen ?: NSScreen.mainScreen;
    if (!screen) return;
    NSRect available = screen.visibleFrame;
    NSSize size = self.panel.frame.size;
    [self.panel setFrameOrigin:NSMakePoint(NSMaxX(available) - size.width - 12, round(NSMidY(available) - size.height / 2))];
    [self.panel orderFrontRegardless];
}
- (void)updatePhase:(NSString *)phase level:(unsigned)level {
    BOOL listening = [phase isEqual:@"listening"];
    if (![phase isEqual:self.phase]) {
        self.phase = phase;
        BOOL paused = [phase isEqual:@"paused"];
        NSString *label = paused ? @"Reprendre la transcription" : @"Mettre la transcription en pause";
        self.toggleButton.image = [NSImage imageWithSystemSymbolName:(paused ? @"play.fill" : @"pause.fill") accessibilityDescription:nil];
        self.toggleButton.toolTip = label;
        [self.toggleButton setAccessibilityLabel:label];
        self.toggleButton.enabled = paused || listening;
        [self.meter setAccessibilityElement:YES];
        [self.meter setAccessibilityRole:NSAccessibilityLevelIndicatorRole];
        [self.meter setAccessibilityLabel:listening ? @"Microphone actif" : @"Microphone inactif"];
        self.meter.listening = listening;
        self.meter.needsDisplay = YES;
        [self visibilityChanged:nil];
    }
    if (self.panel.visible && level != self.meter.level) {
        self.meter.level = level;
        self.meter.needsDisplay = YES;
    }
}
- (void)close {
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [self.panel orderOut:nil];
    [self.panel close];
}
@end
