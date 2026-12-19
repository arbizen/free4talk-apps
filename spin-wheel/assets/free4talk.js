// Thin bridge to the Free4Talk External App protocol (postMessage).
// See https://github.com/daoquangphuong/app-store/blob/main/Integration-Protocol.md
(function () {
  var isLocal = /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);
  // When served locally (dev/harness.html), the harness page is the parent.
  var PARENT_ORIGIN = isLocal ? window.location.origin : 'https://www.free4talk.com';

  var handlers = {};

  function emit(name, payload) {
    (handlers[name] || []).forEach(function (fn) {
      try {
        fn(payload);
      } catch (err) {
        console.error(err);
      }
    });
  }

  function post(msg) {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(msg, PARENT_ORIGIN);
    }
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    if (event.origin !== PARENT_ORIGIN) return;
    var msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    switch (msg.cmd) {
      case 'ME':
        emit('me', msg.data);
        break;
      case 'PARTICIPANT_LIST':
        emit('participants', Array.isArray(msg.data) ? msg.data : []);
        break;
      case 'DISPLAY_MODE':
        emit('displayMode', msg.data);
        break;
      case 'READY':
        emit('ready');
        break;
      case 'MESSAGE':
        if (typeof msg.from === 'string') emit('message', { from: msg.from, data: msg.data });
        break;
      default:
        break;
    }
  });

  window.F4T = {
    on: function (name, fn) {
      (handlers[name] = handlers[name] || []).push(fn);
    },
    ready: function () {
      post({ cmd: 'READY' });
    },
    send: function (to, data, protocol) {
      var ids = Array.isArray(to) ? to : [to];
      ids = ids.filter(Boolean);
      if (!ids.length) return;
      post({ cmd: 'MESSAGE', protocol: protocol || 'TCP', to: ids.join('|'), data: data });
    },
    profileFrame: function (type, id, style) {
      var params = new URLSearchParams(Object.assign({ type: type, id: id }, style || {}));
      var f = document.createElement('iframe');
      f.src = PARENT_ORIGIN + '/external-app-client.html?' + params.toString();
      f.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      f.setAttribute('title', type === 'name' ? 'Participant name' : 'Participant avatar');
      f.setAttribute('loading', 'lazy');
      f.className = 'pf pf-' + type;
      return f;
    },
  };
})();
