// Dedicated Worker tick at 10 Hz, used as the fallback relay clock.
setInterval(() => postMessage(0), 100);
