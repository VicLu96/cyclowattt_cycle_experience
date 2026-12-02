// Dedicated Worker clock. Main-thread timers drop to 1 Hz when the window is hidden or covered; a Worker's timer
// keeps its rate (measured in the Phase 0 hidden-host spike). Post the interval in ms to start, 0 to stop.
let timer = null;
onmessage = (e) => {
  clearInterval(timer);
  if (e.data > 0) timer = setInterval(() => postMessage(0), e.data);
};
