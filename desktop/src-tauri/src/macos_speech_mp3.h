#import <AVFoundation/AVFoundation.h>

@interface BlokSpeechMP3 : NSObject
- (instancetype)initWithURL:(NSURL *)url;
- (void)append:(AVAudioPCMBuffer *)buffer;
- (BOOL)finishWithError:(NSError **)error;
@end
