// Isolated regression checks for AudioEngine metering and Apple's delegate sequence.
// Run on macOS with the speech palette, MP3 writer and their usual link libraries.
#import "../src/macos_speech.m"
#include <assert.h>

// SFTranscription has no public initializer for synthetic recognition results.
@interface TestWordRange : NSObject
@property NSTimeInterval timestamp, duration;
@property NSRange substringRange;
@end
@implementation TestWordRange
@end

@interface TestTranscript : NSObject
@property(copy) NSString *formattedString;
@property(copy) NSArray *segments;
@end
@implementation TestTranscript
@end

static SFTranscription *phrase(NSString *text, double start, double duration) {
    TestWordRange *word = [TestWordRange new];
    word.timestamp = start;
    word.duration = duration;
    word.substringRange = NSMakeRange(0, text.length);
    TestTranscript *result = [TestTranscript new];
    result.formattedString = text;
    result.segments = @[word];
    return (SFTranscription *)result;
}

static void testTranscript(void) {
    BlokSpeech *speech = [BlokSpeech new];
    speech.phase = @"listening";
    speech.segments = [NSMutableArray new];
    [speech updateUtterance:phrase(@"C’est plutôt un test", 0, 0.2) final:NO];
    // A later hypothesis and the punctuated final both refine the audio timing.
    [speech updateUtterance:phrase(@"C’est plutôt un test", 1, 0.4) final:NO];
    assert([speech updateUtterance:phrase(@"C’est plutôt un test.", 2, 0.6) final:YES]);
    [speech saveUtterance];
    assert(![speech updateUtterance:phrase(@"C’est plutôt un test.", 2, 0.6) final:YES]);
    assert(![speech updateUtterance:phrase(@"C’est plutôt un test", 0, 0) final:NO]);
    NSArray *first = [speech snapshot][@"segments"];
    assert(first.count == 1 && [first[0][@"text"] isEqual:@"C’est plutôt un test."]);
    // The same phrase spoken again has its own audio interval.
    assert([speech updateUtterance:phrase(@"C’est plutôt un test.", 6, 0.6) final:YES]);
    [speech saveUtterance];
    assert([[speech snapshot][@"segments"] count] == 1);
    assert([[speech snapshot][@"segments"] count] == 0);
    // A distinct partial after a pause survives even if Apple never finalized it.
    [speech updateUtterance:phrase(@"Bonjour", 9, 0.5) final:NO];
    [speech updateUtterance:phrase(@"Au revoir", 11, 0.4) final:NO];
    assert([[speech snapshot][@"segments"][0][@"text"] isEqual:@"Bonjour"]);
    assert([speech.text isEqual:@"Au revoir"]);
}

static void testMeter(BOOL interleaved) {
    AVAudioFormat *format = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatFloat32
        sampleRate:48000 channels:2 interleaved:interleaved];
    AVAudioPCMBuffer *pcm = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:128];
    pcm.frameLength = 128;
    for (unsigned i = 0; i < pcm.frameLength; i++) {
        pcm.floatChannelData[0][i * pcm.stride] = 0;
        pcm.floatChannelData[1][i * pcm.stride] = 0;
    }
    assert(speechLevel(pcm) == 0);
    pcm.floatChannelData[1][16 * pcm.stride] = 0.01;
    unsigned quiet = speechLevel(pcm);
    pcm.floatChannelData[1][16 * pcm.stride] = -0.25;
    assert(quiet > 0 && quiet < 50 && speechLevel(pcm) > 80);
}

int main(void) {
    @autoreleasepool {
        testTranscript();
        testMeter(NO);
        testMeter(YES);
    }
    return 0;
}
