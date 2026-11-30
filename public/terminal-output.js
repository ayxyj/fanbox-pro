'use strict';
(function(root) {
  // Batch incoming chunks, allowing only one parser write at a time.
  function createTerminalOutput(write, acknowledge = () => {}) {
    let queue = [], writing = false, scheduled = false, disposed = false;
    const waiters=[];
    const finishFlush=value=>{for(const resolve of waiters.splice(0))resolve(value);};
    function drain() {
      scheduled = false;
      if (disposed || writing || !queue.length) return;
      const generation = queue[0].generation;
      let parts = [], length = 0;
      while (queue.length && queue[0].generation === generation && length < 65536) {
        const chunk = queue.shift(); parts.push(chunk.data); length += chunk.data.length;
      }
      writing = true;
      write(parts.join(''), () => {
        acknowledge(length, generation);
        writing = false;
        if (!disposed && queue.length) {
          // Let xterm finish its callback before handing it another batch.
          scheduled = true;
          queueMicrotask(drain);
        } else finishFlush(!disposed);
      });
    }
    return {
      receive(data, generation) {
        if (disposed || !data) return;
        queue.push({data, generation});
        // Give xterm the first chunk immediately so it can parse key echoes promptly.
        if (!writing && !scheduled) drain();
      },
      flush() { if(disposed)return Promise.resolve(false);if(!writing&&!queue.length)return Promise.resolve(true);return new Promise(resolve=>waiters.push(resolve)); },
      dispose() { disposed = true; queue = []; finishFlush(false); },
    };
  }
  // SSH already has a bounded upstream queue. xterm schedules and parses
  // those writes in order, yielding between chunks so the display can paint.
  function createSshTerminalOutput(write, acknowledge = () => {}) {
    let pending = 0, disposed = false;
    const waiters = [];
    const parsed = new Map();
    const finishFlush = value => { for (const resolve of waiters.splice(0)) resolve(value); };
    return {
      receive(data, generation) {
        if (disposed) return;
        let start = 0;
        while (start < data.length) {
          let end = Math.min(start + 8192, data.length);
          const last = data.charCodeAt(end - 1);
          if (end < data.length && last >= 0xd800 && last <= 0xdbff) end--;
          const chunk = data.slice(start, end);
          start = end;
          pending++;
          write(chunk, () => {
            if (disposed) return;
            if (generation !== undefined) {
              if (!parsed.size) queueMicrotask(() => {
                for (const [id, count] of parsed) acknowledge(count, id);
                parsed.clear();
              });
              parsed.set(generation, (parsed.get(generation) || 0) + chunk.length);
            }
            if (--pending === 0) finishFlush(true);
          });
        }
      },
      flush() {
        if (disposed) return Promise.resolve(false);
        return pending ? new Promise(resolve => waiters.push(resolve)) : Promise.resolve(true);
      },
      dispose() { disposed = true; parsed.clear(); finishFlush(false); },
    };
  }
  if (typeof module !== 'undefined') module.exports = { createTerminalOutput, createSshTerminalOutput };
  else Object.assign(root, { createTerminalOutput, createSshTerminalOutput });
})(typeof window === 'undefined' ? globalThis : window);
