#import <AVFoundation/AVFoundation.h>
#import <Speech/Speech.h>
#include <stdbool.h>
#include <stdint.h>

typedef void (*NexoDictationEvent)(void *context, int32_t status, const char *text);
enum {
    NexoDictationListening = 0,
    NexoDictationComplete = 1,
    NexoDictationError = 2,
    NexoDictationCancelled = 3
};

// El estado de la sesión y las transiciones del motor pertenecen al hilo principal.
API_AVAILABLE(macos(10.15))
@interface NexoDictationSession : NSObject
@property(nonatomic) uint32_t identifier;
@property(nonatomic) void *context;
@property(nonatomic) NexoDictationEvent notify;
@property(nonatomic, strong) SFSpeechRecognizer *recognizer;
@property(nonatomic, strong) AVAudioEngine *engine;
@property(nonatomic, strong) SFSpeechAudioBufferRecognitionRequest *request;
@property(nonatomic, strong) SFSpeechRecognitionTask *task;
@property(nonatomic, copy) NSString *text;
@property(nonatomic) BOOL tapped;
@property(nonatomic) BOOL stopping;
- (void)authorize;
- (void)stop;
- (void)finish:(int32_t)status text:(NSString *)text;
@end

static NexoDictationSession *activeSession API_AVAILABLE(macos(10.15));

@implementation NexoDictationSession

- (void)releaseMicrophone {
    [self.engine stop];
    if (self.tapped) {
        [self.engine.inputNode removeTapOnBus:0];
        self.tapped = NO;
    }
}

- (void)finish:(int32_t)status text:(NSString *)text {
    if (activeSession != self) return;
    activeSession = nil;
    [self releaseMicrophone];
    [self.task cancel];
    self.task = nil;
    self.engine = nil;
    self.request = nil;
    self.recognizer = nil;
    self.notify(self.context, status, text.UTF8String);
    self.context = NULL;
}

- (void)stop {
    if (activeSession != self || self.stopping) return;
    if (self.task == nil) {
        [self finish:NexoDictationCancelled text:nil];
        return;
    }
    self.stopping = YES;
    [self releaseMicrophone];
    [self.request endAudio];
    [self.task finish];
    // Conserva el último resultado si el servicio no entrega el definitivo.
    __weak NexoDictationSession *weakSession = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        NexoDictationSession *session = weakSession;
        [session finish:NexoDictationComplete text:session.text];
    });
}

- (void)listen {
    if (activeSession != self) return;
    self.recognizer = [[SFSpeechRecognizer alloc] init];
    if (!self.recognizer.isAvailable) {
        [self finish:NexoDictationError text:@"El reconocimiento de voz no está disponible para el idioma de macOS."];
        return;
    }
    self.engine = [[AVAudioEngine alloc] init];
    AVAudioInputNode *input = self.engine.inputNode;
    AVAudioFormat *format = [input outputFormatForBus:0];
    if (format.channelCount == 0 || format.sampleRate <= 0) {
        [self finish:NexoDictationError text:@"No hay una entrada de audio disponible en macOS."];
        return;
    }
    SFSpeechAudioBufferRecognitionRequest *request = [[SFSpeechAudioBufferRecognitionRequest alloc] init];
    request.shouldReportPartialResults = YES;
    request.requiresOnDeviceRecognition = self.recognizer.supportsOnDeviceRecognition;
    if (@available(macOS 13.0, *)) request.addsPunctuation = YES;
    self.request = request;
    __weak NexoDictationSession *weakSession = self;
    self.task = [self.recognizer recognitionTaskWithRequest:request
        resultHandler:^(SFSpeechRecognitionResult *result, NSError *error) {
            dispatch_async(dispatch_get_main_queue(), ^{
                NexoDictationSession *session = weakSession;
                if (!session || activeSession != session) return;
                NSString *text = result.bestTranscription.formattedString;
                if (text.length) session.text = text;
                if (result.isFinal || (error && (session.stopping || session.text.length))) {
                    [session finish:NexoDictationComplete text:session.text];
                } else if (error) {
                    [session finish:NexoDictationError text:error.localizedDescription];
                }
            });
        }];
    const AVAudioFrameCount bufferSize = (AVAudioFrameCount)(format.sampleRate * 0.12);
    AVAudioNodeTapBlock forwardAudio = ^(AVAudioPCMBuffer *buffer, AVAudioTime * __unused when) {
        [request appendAudioPCMBuffer:buffer];
    };
    NSError *error = nil;
#if defined(__MAC_27_0) && __MAC_OS_X_VERSION_MAX_ALLOWED >= __MAC_27_0
    if (@available(macOS 27.0, *)) {
        self.tapped = [input installTapOnBus:0 bufferSize:bufferSize format:format error:&error block:forwardAudio];
    } else
#endif
    {
        // Esta sobrecarga solo se usa con el SDK o el sistema anterior a macOS 27.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        [input installTapOnBus:0 bufferSize:bufferSize format:format block:forwardAudio];
#pragma clang diagnostic pop
        self.tapped = YES;
    }
    if (!self.tapped || ![self.engine startAndReturnError:&error]) {
        NSString *message = [NSString stringWithFormat:@"No se pudo activar el micrófono. %@", error.localizedDescription ?: @""];
        [self finish:NexoDictationError text:message];
        return;
    }
    self.notify(self.context, NexoDictationListening, NULL);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 55 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        [weakSession stop];
    });
}

- (void)authorize {
    NSBundle *bundle = NSBundle.mainBundle;
    if (![bundle objectForInfoDictionaryKey:@"NSMicrophoneUsageDescription"] ||
        ![bundle objectForInfoDictionaryKey:@"NSSpeechRecognitionUsageDescription"]) {
        [self finish:NexoDictationError text:@"Abre inexo.app para activar el dictado y solicitar los permisos de macOS."];
        return;
    }
    __weak NexoDictationSession *weakSession = self;
    [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
        dispatch_async(dispatch_get_main_queue(), ^{
            NexoDictationSession *session = weakSession;
            if (!session || activeSession != session) return;
            if (status != SFSpeechRecognizerAuthorizationStatusAuthorized) {
                [session finish:NexoDictationError text:@"Permite a inexo usar el reconocimiento de voz en Ajustes del Sistema → Privacidad y seguridad."];
                return;
            }
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    NexoDictationSession *authorizedSession = weakSession;
                    if (!authorizedSession || activeSession != authorizedSession) return;
                    if (granted) {
                        [authorizedSession listen];
                    } else {
                        [authorizedSession finish:NexoDictationError text:@"Permite a inexo usar el micrófono en Ajustes del Sistema → Privacidad y seguridad."];
                    }
                });
            }];
        });
    }];
}
@end

void nexo_start_dictation(uint32_t identifier, NexoDictationEvent notify, void *context) {
    if (@available(macOS 10.15, *)) {
        NexoDictationSession *previous = activeSession;
        [previous finish:NexoDictationCancelled text:nil];
        NexoDictationSession *session = [[NexoDictationSession alloc] init];
        session.identifier = identifier;
        session.context = context;
        session.notify = notify;
        activeSession = session;
        [session authorize];
    } else {
        notify(context, NexoDictationError, "El dictado requiere macOS 10.15 o posterior.");
    }
}

void nexo_stop_dictation(uint32_t identifier, bool discard) {
    if (@available(macOS 10.15, *)) {
        NexoDictationSession *session = activeSession;
        if (session.identifier != identifier) return;
        if (discard) {
            [session finish:NexoDictationCancelled text:nil];
        } else {
            [session stop];
        }
    }
}
