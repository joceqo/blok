#import "macos_speech_mp3.h"
#include <stdatomic.h>
#include <stdio.h>
#include <fcntl.h>
#include <unistd.h>
#include <math.h>

// Encoder ABI provided by the bundled mp3lame-sys dependency.
typedef struct lame_global_struct *lame_t;
extern lame_t lame_init(void);
extern int lame_set_in_samplerate(lame_t, int);
extern int lame_set_out_samplerate(lame_t, int);
extern int lame_set_num_channels(lame_t, int);
extern int lame_set_brate(lame_t, int);
extern int lame_set_bWriteVbrTag(lame_t, int);
extern int lame_init_params(lame_t);
extern int lame_encode_buffer_ieee_float(lame_t, const float *, const float *, int, unsigned char *, int);
extern int lame_encode_flush(lame_t, unsigned char *, int);
extern int lame_close(lame_t);

@implementation BlokSpeechMP3 {
    NSURL *_destination;
    NSURL *_partial;
    dispatch_queue_t _queue;
    dispatch_semaphore_t _slots;
    atomic_bool _failed;
    lame_t _encoder;
    int _rate;
    BOOL _finished;
    FILE *_file;
}
- (instancetype)initWithURL:(NSURL *)url {
    if ((self = [super init])) {
        _destination = url;
        _partial = [url.URLByDeletingLastPathComponent URLByAppendingPathComponent:
            [NSString stringWithFormat:@".%@.part", NSUUID.UUID.UUIDString]];
        _queue = dispatch_queue_create("blok.speech.mp3", DISPATCH_QUEUE_SERIAL);
        _slots = dispatch_semaphore_create(64);
    }
    return self;
}
- (void)writeBytes:(unsigned char *)bytes count:(int)count {
    if (count < 0 || (count && fwrite(bytes, 1, count, _file) != (size_t)count))
        atomic_store(&_failed, true);
}
- (void)closeEncoder {
    if (!_encoder) return;
    unsigned char tail[7200];
    if (!atomic_load(&_failed)) [self writeBytes:tail count:lame_encode_flush(_encoder, tail, sizeof(tail))];
    lame_close(_encoder);
    _encoder = NULL;
}
- (void)encode:(NSData *)samples rate:(int)rate {
    if (_finished || atomic_load(&_failed)) return;
    if (!_file) {
        NSFileManager *files = NSFileManager.defaultManager;
        if (![files createDirectoryAtURL:_destination.URLByDeletingLastPathComponent withIntermediateDirectories:YES
                               attributes:@{NSFilePosixPermissions: @0700} error:NULL]) { atomic_store(&_failed, true); return; }
        int fd = open(_partial.fileSystemRepresentation, O_CREAT | O_EXCL | O_WRONLY, 0600);
        if (fd >= 0) { _file = fdopen(fd, "wb"); if (!_file) close(fd); }
        if (!_file) { atomic_store(&_failed, true); return; }
    }
    if (!_encoder || _rate != rate) {
        [self closeEncoder];
        _rate = rate;
        _encoder = lame_init();
        if (!_encoder || lame_set_in_samplerate(_encoder, rate) < 0 || lame_set_num_channels(_encoder, 1) < 0 ||
            lame_set_out_samplerate(_encoder, 32000) < 0 || lame_set_brate(_encoder, 64) < 0 ||
            lame_set_bWriteVbrTag(_encoder, 0) < 0 || lame_init_params(_encoder) < 0) {
            atomic_store(&_failed, true);
            return;
        }
    }
    int frames = (int)(samples.length / sizeof(float));
    // LAME's documented worst case, including expansion for low-rate headset microphones.
    int size = 7200 + (int)ceil(1.25 * frames * MAX(1., 32000. / rate));
    NSMutableData *encoded = [NSMutableData dataWithLength:size];
    int count = lame_encode_buffer_ieee_float(_encoder, samples.bytes, NULL, frames, encoded.mutableBytes, size);
    [self writeBytes:encoded.mutableBytes count:count];
}
- (void)append:(AVAudioPCMBuffer *)buffer {
    if (!buffer.frameLength || atomic_load(&_failed)) return;
    float *input = buffer.floatChannelData ? buffer.floatChannelData[0] : NULL;
    if (!input || dispatch_semaphore_wait(_slots, DISPATCH_TIME_NOW) != 0) { atomic_store(&_failed, true); return; }
    // The tap owns the PCM only until it returns. Never encode or wait for disk here.
    NSUInteger frames = buffer.frameLength;
    NSMutableData *samples = [NSMutableData dataWithLength:frames * sizeof(float)];
    float *mono = samples.mutableBytes;
    NSUInteger stride = buffer.stride;
    for (NSUInteger i = 0; i < frames; i++) mono[i] = input[i * stride];
    int rate = (int)buffer.format.sampleRate;
    dispatch_async(_queue, ^{
        [self encode:samples rate:rate];
        dispatch_semaphore_signal(self->_slots);
    });
}
- (BOOL)finishWithError:(NSError **)error {
    __block BOOL saved = NO;
    __block NSError *failure = nil;
    dispatch_sync(_queue, ^{
        self->_finished = YES;
        [self closeEncoder];
        if (self->_file) {
            if (fclose(self->_file) != 0) atomic_store(&self->_failed, true);
            self->_file = NULL;
            if (!atomic_load(&self->_failed))
                saved = [NSFileManager.defaultManager moveItemAtURL:self->_partial toURL:self->_destination error:&failure];
        }
        if (!saved) [NSFileManager.defaultManager removeItemAtURL:self->_partial error:NULL];
    });
    if (!saved && error && (failure || atomic_load(&_failed))) {
        *error = failure ?: [NSError errorWithDomain:@"BlokSpeechMP3" code:1 userInfo:@{
            NSLocalizedDescriptionKey: @"Impossible d’enregistrer le fichier MP3."}];
    }
    return saved;
}
@end
