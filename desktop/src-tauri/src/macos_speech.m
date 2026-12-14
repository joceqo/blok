#import <AVFoundation/AVFoundation.h>
#import <Speech/Speech.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import "macos_speech_palette.h"
#import "macos_speech_mp3.h"
#include <stdatomic.h>
#include <math.h>
#import <objc/runtime.h>
#import <os/log.h>

static os_log_t speechLog(void) {
    static os_log_t log;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ log = os_log_create("dev.notiooon.blok", "transcription"); });
    return log;
}

// Look at every packed sample, including secondary and interleaved channels.
// Map peaks in the speech range (-60 to -6 dBFS) onto the UI scale.
static unsigned speechLevel(AVAudioPCMBuffer *buffer) {
    const AudioBufferList *list = buffer.audioBufferList;
    AVAudioCommonFormat format = buffer.format.commonFormat;
    double peak = 0;
    for (UInt32 channel = 0; channel < list->mNumberBuffers; channel++) {
        AudioBuffer data = list->mBuffers[channel];
        if (!data.mData) continue;
        NSUInteger count = (NSUInteger)buffer.frameLength * data.mNumberChannels;
        for (NSUInteger i = 0; i < count; i++) {
            double sample;
            switch (format) {
                case AVAudioPCMFormatFloat32: sample = ((const float *)data.mData)[i]; break;
                case AVAudioPCMFormatFloat64: sample = ((const double *)data.mData)[i]; break;
                case AVAudioPCMFormatInt16: sample = ((const int16_t *)data.mData)[i] / 32768.; break;
                case AVAudioPCMFormatInt32: sample = ((const int32_t *)data.mData)[i] / 2147483648.; break;
                default: return 0;
            }
            peak = fmax(peak, fabs(sample));
        }
    }
    if (peak <= 0.001) return 0;
    return (unsigned)lround(100 * fmin(1, (20 * log10(peak) + 60) / 54));
}

static NSString *speechWords(NSString *text) {
    NSArray *words = [text.lowercaseString componentsSeparatedByCharactersInSet:
                      NSCharacterSet.alphanumericCharacterSet.invertedSet];
    return [[words filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"length > 0"]] componentsJoinedByString:@" "];
}

// Only the audio tap touches the level off the main queue.
@interface BlokSpeech : NSObject <SFSpeechRecognitionTaskDelegate> {
    atomic_uint peakLevel, audioBufferCount;
}
@property(copy) NSString *key, *phase, *text, *message;
@property(strong) AVAudioEngine *engine;
@property(strong) BlokSpeechMP3 *writer;
@property BOOL audioSaved;
@property(strong) SFSpeechRecognizer *recognizer;
@property(strong) SFSpeechAudioBufferRecognitionRequest *request;
@property(strong) SFSpeechRecognitionTask *task;
@property(strong) NSTimer *watchdog;
@property NSTimeInterval lastPoll, lastMeterLog;
@property unsigned level, logPeak;
@property(copy) NSString *lastSavedWords;
@property BOOL hasTap, stoppedByUser, abandoned;
@property NSUInteger attempt;
@property NSTimeInterval segmentAt, requestAt, draftEnd, committedThrough;
@property(copy) NSString *language;
@property(weak) NSWindow *owner;
@property(strong) BlokSpeechPalette *palette;
@property(strong) NSTimer *displayTimer;
@property(strong) NSMutableArray<NSDictionary *> *segments;
- (void)start:(NSString *)language;
- (void)listen;
- (void)endSegment:(BOOL)pause;
@end

// Window identity comes from the webview that requested the microphone.
static NSWindow *ownerWindow(const void *handle) {
    for (NSWindow *window in NSApp.windows) if ((__bridge void *)window == handle) return window;
    return nil;
}

@implementation BlokSpeech
- (void)attachOwner:(NSWindow *)owner {
    self.owner = owner;
    self.segments = [NSMutableArray new];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(ownerClosed:) name:NSWindowWillCloseNotification object:owner];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(becameActive:) name:NSApplicationDidBecomeActiveNotification object:NSApp];
}
- (void)ownerClosed:(NSNotification *)note {
    self.abandoned = YES;
    [self finish:nil];
}
- (void)becameActive:(NSNotification *)note { self.lastPoll = NSProcessInfo.processInfo.systemUptime; }

- (void)showControls {
    if (!self.palette) {
        __weak BlokSpeech *weakSelf = self;
        self.palette = [[BlokSpeechPalette alloc] initWithOwner:self.owner toggle:^{
            BlokSpeech *speech = weakSelf;
            if ([speech.phase isEqual:@"paused"]) [speech start:speech.language];
            else [speech endSegment:YES];
        } stop:^{
            BlokSpeech *speech = weakSelf;
            speech.stoppedByUser = YES;
            [speech endSegment:NO];
        }];
        self.displayTimer = [NSTimer timerWithTimeInterval:0.12 repeats:YES block:^(NSTimer *timer) {
            BlokSpeech *speech = weakSelf;
            [speech refreshMeter];
        }];
        [NSRunLoop.mainRunLoop addTimer:self.displayTimer forMode:NSRunLoopCommonModes];
    }
    [self.palette updatePhase:self.phase level:self.level];
}
- (void)refreshMeter {
    unsigned peak = atomic_exchange_explicit(&peakLevel, 0, memory_order_relaxed);
    self.level = MAX(peak, self.level > 12 ? self.level - 12 : 0);
    [self.palette updatePhase:self.phase level:self.level];
    self.logPeak = MAX(self.logPeak, peak);
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    if (now - self.lastMeterLog >= 5 && [self.phase isEqual:@"listening"]) {
        unsigned buffers = atomic_exchange_explicit(&audioBufferCount, 0, memory_order_relaxed);
        os_log_info(speechLog(), "microphone buffers=%u peak=%u/100 displayed=%u/100", buffers, self.logPeak, self.level);
        self.lastMeterLog = now;
        self.logPeak = 0;
    }
}
- (void)closeInput {
    if (self.engine) {
        [self.engine stop];
        if (self.hasTap) [self.engine.inputNode removeTapOnBus:0];
        self.hasTap = NO;
        self.engine = nil;
    }
    [self.request endAudio];
    self.request = nil;
    atomic_store(&peakLevel, 0);
    self.level = 0;
}
- (void)finish:(NSString *)message {
    self.attempt++;
    self.phase = message ? @"error" : @"done";
    self.message = message;
    [self closeInput];
    SFSpeechRecognitionTask *previousTask = self.task;
    self.task = nil;
    [previousTask cancel];
    if (self.writer) {
        NSError *error = nil;
        self.audioSaved = [self.writer finishWithError:&error];
        self.writer = nil;
        if (error) {
            self.phase = @"error";
            self.message = message ? [NSString stringWithFormat:@"%@ %@", message, error.localizedDescription] : error.localizedDescription;
        }
    }
    [self.watchdog invalidate];
    self.watchdog = nil;
    [self.displayTimer invalidate];
    self.displayTimer = nil;
    [self.palette close];
    self.palette = nil;
    [NSNotificationCenter.defaultCenter removeObserver:self];
}
- (void)saveUtterance {
    if (!self.text.length) return;
    [self.segments addObject:@{@"text": self.text, @"at": @(self.segmentAt)}];
    self.lastSavedWords = speechWords(self.text);
    os_log_info(speechLog(), "commit task=%lu end=%.2fs", (unsigned long)self.attempt, self.draftEnd);
    self.text = nil;
    self.committedThrough = MAX(self.committedThrough, self.draftEnd);
    self.segmentAt = NSDate.date.timeIntervalSince1970 * 1000;
}
- (void)completeSegment {
    BOOL pause = [self.phase isEqual:@"pausing"];
    BOOL keepListening = [self.phase isEqual:@"listening"];
    [self saveUtterance];
    if (!pause && !keepListening) { [self finish:nil]; return; }
    self.attempt++;
    [self closeInput];
    SFSpeechRecognitionTask *previousTask = self.task;
    self.task = nil;
    [previousTask cancel];
    self.phase = pause ? @"paused" : @"starting";
    if (pause) [self.palette updatePhase:self.phase level:0];
    else [self listenSafely];
}
- (BOOL)updateUtterance:(SFTranscription *)transcription final:(BOOL)final {
    NSString *text = transcription.formattedString;
    if (!text.length) return final && self.text.length; // An empty final can seal the last hypothesis.
    SFTranscriptionSegment *first = transcription.segments.firstObject;
    SFTranscriptionSegment *last = transcription.segments.lastObject;
    if (last.duration > 0) {
        if (self.committedThrough > 0) {
            first = nil;
            for (SFTranscriptionSegment *word in transcription.segments) {
                if (word.timestamp + word.duration > self.committedThrough + 0.01) { first = word; break; }
            }
            if (!first || first.substringRange.location >= text.length) {
                if (final) os_log_info(speechLog(), "ignored final inside committed range task=%lu", (unsigned long)self.attempt);
                return NO;
            }
            text = [text substringFromIndex:first.substringRange.location];
        }
        // Apple may retime the same provisional words when producing its final.
        // Only a *new hypothesis* after silence can displace an unsealed draft.
        if (!final && self.text.length && self.draftEnd > 0 && first.timestamp > self.draftEnd + 0.25) {
            NSString *oldWords = speechWords(self.text), *newWords = speechWords(text);
            if (![newWords isEqualToString:oldWords] &&
                ![newWords hasPrefix:[oldWords stringByAppendingString:@" "]]) [self saveUtterance];
        }
        self.segmentAt = self.requestAt + first.timestamp * 1000;
        self.draftEnd = last.timestamp + last.duration;
    } else if (!self.text.length && self.lastSavedWords && [speechWords(text) isEqual:self.lastSavedWords]) {
        // A replay without timing carries no evidence of a new utterance.
        return NO;
    }
    self.text = text;
    return YES;
}
- (void)speechRecognitionTask:(SFSpeechRecognitionTask *)task didHypothesizeTranscription:(SFTranscription *)transcription {
    if (task == self.task) [self updateUtterance:transcription final:NO];
}
- (void)speechRecognitionTask:(SFSpeechRecognitionTask *)task didFinishRecognition:(SFSpeechRecognitionResult *)result {
    if (task != self.task) return;
    if ([self updateUtterance:result.bestTranscription final:YES]) [self saveUtterance];
}
- (void)speechRecognitionTask:(SFSpeechRecognitionTask *)task didFinishSuccessfully:(BOOL)success {
    if (task != self.task) return;
    NSError *error = task.error;
    BOOL silence = [error.domain isEqualToString:@"kAFAssistantErrorDomain"] && error.code == 1110;
    if (success || silence || [self.phase isEqual:@"pausing"] || [self.phase isEqual:@"finishing"])
        [self completeSegment];
    else [self finish:error.localizedDescription ?: @"Transcription interrompue."];
}
- (void)speechRecognitionTaskWasCancelled:(SFSpeechRecognitionTask *)task {
    if (task != self.task) return;
    if ([self.phase isEqual:@"pausing"] || [self.phase isEqual:@"finishing"]) [self completeSegment];
    else [self finish:@"Transcription interrompue."];
}
- (void)listenSafely {
    @try { [self listen]; }
    @catch (NSException *exception) { [self finish:@"Impossible d’ouvrir le microphone sélectionné."]; }
}
- (void)listen {
    if (![self.phase isEqual:@"starting"]) return;
    AVAudioEngine *engine = [AVAudioEngine new];
    AVAudioFormat *format = [engine.inputNode outputFormatForBus:0];
    if (!format.channelCount || !format.sampleRate) { [self finish:@"Microphone indisponible."]; return; }
    SFSpeechAudioBufferRecognitionRequest *request = [SFSpeechAudioBufferRecognitionRequest new];
    request.requiresOnDeviceRecognition = YES;
    request.shouldReportPartialResults = YES;
    request.taskHint = SFSpeechRecognitionTaskHintDictation;
    if (@available(macOS 13.0, *)) request.addsPunctuation = YES;
    self.request = request;
    self.engine = engine;
    BlokSpeechMP3 *writer = self.writer;
    [engine.inputNode installTapOnBus:0 bufferSize:1024 format:format block:^(AVAudioPCMBuffer *buffer, AVAudioTime *time) {
        [request appendAudioPCMBuffer:buffer];
        [writer append:buffer];
        unsigned peak = speechLevel(buffer);
        unsigned previous = atomic_load_explicit(&self->peakLevel, memory_order_relaxed);
        while (previous < peak && !atomic_compare_exchange_weak_explicit(&self->peakLevel, &previous, peak,
                   memory_order_relaxed, memory_order_relaxed)) {}
        atomic_fetch_add_explicit(&self->audioBufferCount, 1, memory_order_relaxed);
    }];
    self.hasTap = YES;
    NSError *error = nil;
    if (![engine startAndReturnError:&error]) { [self finish:error.localizedDescription]; return; }
    self.phase = @"listening";
    self.requestAt = self.segmentAt = NSDate.date.timeIntervalSince1970 * 1000;
    self.draftEnd = self.committedThrough = 0;
    self.lastSavedWords = nil;
    os_log_info(speechLog(), "input format=%lu channels=%u sampleRate=%.0f interleaved=%d",
                (unsigned long)format.commonFormat, format.channelCount, format.sampleRate, format.isInterleaved);
    [self showControls];
    self.attempt++;
    self.recognizer.queue = NSOperationQueue.mainQueue;
    self.task = [self.recognizer recognitionTaskWithRequest:request delegate:self];
}
- (void)start:(NSString *)language {
    self.phase = @"starting";
    self.language = language;
    self.recognizer = [[SFSpeechRecognizer alloc] initWithLocale:[NSLocale localeWithLocaleIdentifier:language]];
    if (!self.recognizer.supportsOnDeviceRecognition || !self.recognizer.available) {
        [self finish:@"Reconnaissance locale indisponible pour cette langue dans macOS."]; return;
    }
    if (!self.watchdog) self.watchdog = [NSTimer scheduledTimerWithTimeInterval:5 repeats:YES block:^(NSTimer *timer) {
        // WebKit can suspend timers while another app is in front. The native
        // palette controls capture there; closing the owner window still stops it.
        if ((NSApp.isActive || !self.palette) && NSProcessInfo.processInfo.systemUptime - self.lastPoll > 30)
            [self finish:@"Transcription interrompue."];
    }];
    [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (![self.phase isEqual:@"starting"]) return;
            if (status != SFSpeechRecognizerAuthorizationStatusAuthorized) { [self finish:@"Autorisez la reconnaissance vocale pour Blok dans les réglages de macOS."]; return; }
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (![self.phase isEqual:@"starting"]) return;
                    if (!granted) { [self finish:@"Autorisez le microphone pour Blok dans les réglages de macOS."]; return; }
                    [self listenSafely];
                });
            }];
        });
    }];
}
- (void)endSegment:(BOOL)pause {
    if ([self.phase isEqual:@"finishing"]) return;
    if ([self.phase isEqual:@"pausing"]) {
        if (!pause) self.phase = @"finishing";
        return;
    }
    if (![self.phase isEqual:@"listening"]) {
        if (!pause && ![self.phase isEqual:@"error"]) [self finish:nil];
        return;
    }
    self.phase = pause ? @"pausing" : @"finishing";
    [self.palette updatePhase:self.phase level:0];
    [self closeInput];
    NSUInteger attempt = self.attempt;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 5*NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (self.attempt == attempt && ([self.phase isEqual:@"finishing"] || [self.phase isEqual:@"pausing"]))
            [self completeSegment];
    });
}

- (NSDictionary *)snapshot {
    NSDictionary *value = @{@"phase": self.phase, @"text": self.text ?: @"", @"level": @(self.level),
        @"audioSaved": @(self.audioSaved), @"message": self.message ?: @"", @"segments": [self.segments copy], @"segmentAt": @(self.segmentAt), @"stoppedByUser": @(self.stoppedByUser)};
    [self.segments removeAllObjects];
    return value;
}
@end

// Wait only on the calling worker. The sheet and the active microphone keep
// processing main-queue events until the user chooses a destination.
int blok_choose_mp3_export(const void *ownerHandle, char **destination) {
    dispatch_semaphore_t finished = dispatch_semaphore_create(0);
    __block int choice = -1;
    dispatch_async(dispatch_get_main_queue(), ^{
        NSWindow *owner = ownerWindow(ownerHandle);
        if (!owner) { dispatch_semaphore_signal(finished); return; }
        NSSavePanel *panel = NSSavePanel.savePanel;
        panel.nameFieldStringValue = @"Blok.mp3";
        panel.allowedContentTypes = @[[UTType typeWithFilenameExtension:@"mp3"]];
        [panel beginSheetModalForWindow:owner completionHandler:^(NSModalResponse response) {
            if (response == NSModalResponseOK && panel.URL.isFileURL) {
                *destination = strdup(panel.URL.fileSystemRepresentation);
                choice = *destination ? 1 : -1;
            } else choice = 0;
            dispatch_semaphore_signal(finished);
        }];
    });
    dispatch_semaphore_wait(finished, DISPATCH_TIME_FOREVER);
    return choice;
}

// Called from a Rust worker. All session changes, including permission callbacks, run on main.
char *blok_speech(const char *operation, const char *key, const char *language, const void *ownerHandle, const char *recordingPath) {
    static BlokSpeech *session;
    // A stopped background window may read its final words after another starts.
    static char pendingSnapshotKey;
    __block char *json = NULL;
    dispatch_sync(dispatch_get_main_queue(), ^{
        NSString *op = @(operation), *identifier = @(key);
        NSDictionary *result = nil;
        NSURL *url = recordingPath ? [NSURL fileURLWithFileSystemRepresentation:recordingPath isDirectory:NO relativeToURL:nil] : nil;
        if ([op isEqual:@"delete-mp3"]) {
            NSError *error = nil;
            BOOL trashed = url && [NSFileManager.defaultManager trashItemAtURL:url resultingItemURL:NULL error:&error];
            BOOL absent = [error.domain isEqual:NSCocoaErrorDomain] && error.code == NSFileNoSuchFileError;
            result = trashed || absent ? @{@"phase": @"done"} :
                @{@"phase": @"error", @"message": error.localizedDescription ?: @"Impossible de supprimer le MP3."};
        } else if ([op isEqual:@"reveal-mp3"]) {
            if (url && [NSFileManager.defaultManager fileExistsAtPath:url.path]) {
                [NSWorkspace.sharedWorkspace activateFileViewerSelectingURLs:@[url]];
                result = @{@"phase": @"done"};
            } else result = @{@"phase": @"error", @"message": @"Fichier MP3 introuvable sur ce Mac."};
        } else if ([op isEqual:@"start"] || [op isEqual:@"start-mp3"]) {
            if (session && !([session.phase isEqual:@"done"] || [session.phase isEqual:@"error"])) {
                result = @{@"phase":@"error", @"message":@"Une transcription est déjà en cours."};
            } else if ([op isEqual:@"start-mp3"] && !url) {
                result = @{@"phase":@"error", @"message":@"Identifiant d’enregistrement invalide."};
            } else if (!ownerWindow(ownerHandle)) {
                result = @{@"phase":@"error", @"message":@"La fenêtre de transcription a été fermée."};
            } else {
                NSWindow *previous = session.owner;
                if (previous && !session.abandoned) {
                    NSMutableDictionary *pending = objc_getAssociatedObject(previous, &pendingSnapshotKey);
                    if (!pending) {
                        pending = [NSMutableDictionary new];
                        objc_setAssociatedObject(previous, &pendingSnapshotKey, pending, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
                    }
                    pending[session.key] = [session snapshot];
                }
                session = [BlokSpeech new];
                [session attachOwner:ownerWindow(ownerHandle)];
                session.key = identifier;
                if ([op isEqual:@"start-mp3"])
                    session.writer = [[BlokSpeechMP3 alloc] initWithURL:url];
                session.lastPoll = NSProcessInfo.processInfo.systemUptime;
                [session start:@(language)];
            }
        }
        if (!result && ![session.key isEqual:identifier]) {
            for (NSWindow *window in NSApp.windows) {
                NSMutableDictionary *pending = objc_getAssociatedObject(window, &pendingSnapshotKey);
                result = pending[identifier];
                if (result) { [pending removeObjectForKey:identifier]; break; }
            }
            if (!result) result = @{@"phase":@"done", @"stoppedByUser":@YES};
        }
        if (!result) {
            session.lastPoll = NSProcessInfo.processInfo.systemUptime;
            if ([op isEqual:@"stop"]) [session endSegment:NO];
            if ([op isEqual:@"pause"]) [session endSegment:YES];
            if ([op isEqual:@"resume"] && [session.phase isEqual:@"paused"]) [session start:@(language)];
            if ([op isEqual:@"cancel"]) [session finish:nil];
            result = [session snapshot];
            if ([session.phase isEqual:@"done"] || [session.phase isEqual:@"error"]) session = nil;
        }
        NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
        json = strndup(data.bytes, data.length);
    });
    return json;
}
