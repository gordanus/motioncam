// Why a clip ended. Shared by the MediaRecorder path (recorder.ts) and the
// WebCodecs pre-roll path (encoder worker), so it lives in a DOM-free module.
export type StopReason = 'motion-ended' | 'max-length' | 'disarmed' | 'stream-ended' | 'error';
