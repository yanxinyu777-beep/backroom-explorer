// A timeout belongs to one pending operation, not to the lifetime of a stream.
export async function readWithIdleTimeout(reader, timeoutMs, timers = globalThis) {
  let timer;
  try {
    return await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timer = timers.setTimeout(() => reject(new Error('事件流长时间无响应，请重试')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) timers.clearTimeout(timer);
  }
}

export function waitForRetry(delayMs, signal, timers = globalThis) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const finish = () => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    };
    const cancel = () => {
      timers.clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      reject(signal.reason ?? new DOMException('请求已取消', 'AbortError'));
    };
    const timer = timers.setTimeout(finish, delayMs);
    signal?.addEventListener('abort', cancel, { once: true });
  });
}
