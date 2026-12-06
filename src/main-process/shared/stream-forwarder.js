// Forwards AI stream chunks. When a failover restarts the stream (chunk index
// goes back down), emits { reset: true } first so UIs drop the partial text
// instead of showing it twice.
const FOOTER_INDEX = 999999;

function createStreamForwarder(send) {
  let lastIndex = 0;
  return function onChunk({ text, index }) {
    if (index !== FOOTER_INDEX) {
      if (index <= lastIndex) {
        send({ reset: true });
      }
      lastIndex = index;
    }
    send({ text, index });
  };
}

module.exports = { createStreamForwarder, FOOTER_INDEX };
