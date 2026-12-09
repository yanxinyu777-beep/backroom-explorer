import { parentPort, workerData } from 'node:worker_threads';
import { pipeline, RawImage, env } from '@huggingface/transformers';

env.allowRemoteModels = false;
const detector = pipeline('object-detection', workerData.modelPath, {
  dtype: 'fp32', device: 'cpu', local_files_only: true,
  session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
});
// Attach a rejection handler immediately; initialization failures are returned
// to the pending request, never silently converted into "no person".
detector.then(() => parentPort.postMessage({ ready: true }))
  .catch(() => parentPort.postMessage({ startupError: true }));
parentPort.on('message', async ({ id, bytes }) => {
  try {
    const model = await detector;
    const image = await RawImage.fromBlob(new Blob([bytes]));
    const started = performance.now();
    const detections = await model(image, { threshold: 0.55, percentage: true });
    parentPort.postMessage({ id, people: detections.filter((item) => item.label === 'person'), inferenceMs: Math.round(performance.now() - started) });
  } catch {
    parentPort.postMessage({ id, error: 'IMAGE_DETECTOR_UNAVAILABLE' });
  }
});
