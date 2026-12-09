// No network, API credentials, game state or player paths enter this process.
// The same pinned full-precision model runs on the same original image pixels.
import { pipeline, RawImage, env } from '@huggingface/transformers';
import { availableParallelism } from 'node:os';

env.allowRemoteModels = false;
const detector = pipeline('object-detection', process.argv[2], {
  dtype: 'fp32', device: 'cpu', local_files_only: true,
  // Same original pixels, FP32 model and threshold. Use the measured wider
  // single inference on capable hosts without saturating small machines.
  session_options: { intraOpNumThreads: Math.min(4, Math.max(1, availableParallelism() - 2)), interOpNumThreads: 1 },
});
detector.then(() => process.send?.({ ready: true }))
  .catch(() => process.send?.({ startupError: true }));
process.on('disconnect', () => process.exit(0));
process.on('message', async ({ id, bytes }) => {
  try {
    const model = await detector;
    const image = await RawImage.fromBlob(new Blob([bytes]));
    const started = performance.now();
    const detections = await model(image, { threshold: 0.55, percentage: true });
    process.send?.({ id, people: detections.filter((item) => item.label === 'person'),
      inferenceMs: Math.round(performance.now() - started) });
  } catch { process.send?.({ id, error: 'IMAGE_DETECTOR_UNAVAILABLE' }); }
});
