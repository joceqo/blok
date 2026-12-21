#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>

// Asks the Mac's owner to confirm with Touch ID, Face ID or the session
// password. Blocks until they answer, so it must never run on the main thread.
// 1 approved, 0 refused or cancelled, -1 no way to authenticate on this Mac.
int blok_authenticate_owner(const char *reason) {
  @autoreleasepool {
    LAContext *context = [[LAContext alloc] init];
    NSError *unavailable = nil;
    if (![context canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:&unavailable]) return -1;
    dispatch_semaphore_t answered = dispatch_semaphore_create(0);
    __block int result = 0;
    [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication
            localizedReason:[NSString stringWithUTF8String:reason]
                      reply:^(BOOL approved, NSError * __unused error) {
                        result = approved ? 1 : 0;
                        dispatch_semaphore_signal(answered);
                      }];
    dispatch_semaphore_wait(answered, DISPATCH_TIME_FOREVER);
    return result;
  }
}
