(function () {
  'use strict';

  /* Progressive desktop reveal — narrow viewports render immediately so fast scrolls never hit hidden blocks */
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var wide = window.matchMedia('(min-width: 761px)').matches;
  if (!reduce && wide && 'IntersectionObserver' in window) {
    document.documentElement.classList.add('js');
    var els = document.querySelectorAll('.reveal');
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.remove('pre'); io.unobserve(e.target); }
      });
    }, { rootMargin: '120px 0px 120px 0px', threshold: 0.01 });
    els.forEach(function (el) {
      if (el.getBoundingClientRect().top > window.innerHeight * 0.92) el.classList.add('pre');
      io.observe(el);
    });
  }

  /* Interactive Boundary Schematic (Redaction Bar + Echoed-Key Blocker) */
  var PROTOS = {
    github: {
      tool: 'MCP · execute_http',
      origin: 'https://api.github.com',
      agent: '{\n  "connection": "github",\n  "method": "GET",\n  "path": "/user",\n  "headers": {\n    "Accept": "application/vnd.github+json",\n    "X-GitHub-Api-Version": "2022-11-28",\n    "User-Agent": "blinddrop-agent"\n  }\n}',
      wireHead: 'GET https://api.github.com/user\nAccept: application/vnd.github+json\nX-GitHub-Api-Version: 2022-11-28\nUser-Agent: blinddrop-agent',
      wireSecret: 'Authorization: Bearer personal#github',
      cleanReply: '<strong>Checked reply:</strong> GitHub receives an ordinary Bearer request. Decoded gzip, deflate, and Brotli bodies pass clean; cookies are dropped.'
    },
    anthropic: {
      tool: 'MCP · execute_http',
      origin: 'https://api.anthropic.com',
      agent: '{\n  "connection": "anthropic",\n  "method": "POST",\n  "path": "/v1/messages",\n  "headers": {\n    "anthropic-version": "2023-06-01"\n  }\n}',
      wireHead: 'POST https://api.anthropic.com/v1/messages\nanthropic-version: 2023-06-01',
      wireSecret: 'x-api-key: work#anthropic',
      cleanReply: '<strong>Streamed check:</strong> Model chunks stream through while BlindDrop checks each chunk for echoed credentials.'
    },
    aws: {
      tool: 'MCP · execute_http',
      origin: 'https://sts.us-east-1.amazonaws.com',
      agent: '{\n  "connection": "aws",\n  "method": "POST",\n  "path": "/",\n  "body": "Action=GetCallerIdentity&Version=2011-06-15"\n}',
      wireHead: 'POST https://sts.us-east-1.amazonaws.com/\nX-Amz-Date: 20261204T180000Z',
      wireSecret: 'Authorization: AWS4-HMAC-SHA256 Signed(work#aws)',
      cleanReply: '<strong>Official Smithy SigV4 signer:</strong> Signs the final method, URL, headers, and body locally for your configured region and service.'
    },
    oauth: {
      tool: 'MCP · execute_http',
      origin: 'https://api.example.com',
      agent: '{\n  "connection": "oauth-service",\n  "method": "GET",\n  "path": "/v1/account"\n}',
      wireHead: 'GET https://api.example.com/v1/account',
      wireSecret: 'Authorization: Bearer <cached access token>',
      cleanReply: '<strong>Local OAuth 2 refresh:</strong> BlindDrop caches short-lived access tokens and atomically saves rotated refresh tokens in your encrypted vault.'
    },
    bundle: {
      tool: 'MCP · execute_http',
      origin: 'https://api.partner.example',
      agent: '{\n  "connection": "partner-api",\n  "method": "POST",\n  "path": "/v1/jobs",\n  "json": { "task": "sync" }\n}',
      wireHead: 'POST https://api.partner.example/v1/jobs\nContent-Type: application/json\n{"task": "sync", ...}',
      wireSecret: 'client_id: work#partner#id · secret: work#partner#key',
      cleanReply: '<strong>Multi-field bindings:</strong> Up to 16 fixed header, query, JSON, or form bindings; owner values always overwrite conflicting caller fields.'
    }
  };

  var curProto = 'github';
  var masked = true;
  var echoBlocked = false;
  var schematic = document.getElementById('fm-schematic');
  var elTool = document.getElementById('fm-tool');
  var elOrigin = document.getElementById('fm-origin');
  var elAgent = document.getElementById('fm-agent');
  var elWireHead = document.getElementById('fm-wire-head');
  var elWireSecret = document.getElementById('fm-wire-secret');
  var elReply = document.getElementById('fm-reply');
  var elReplyText = document.getElementById('fm-reply-text');
  var elReplyPill = document.getElementById('fm-reply-pill');
  var maskBtn = document.getElementById('fm-mask-btn');
  var echoBtn = document.getElementById('fm-echo-btn');
  var echoLabel = document.getElementById('fm-echo-label');

  function renderBoundary() {
    var d = PROTOS[curProto];
    if (!d || !schematic) return;
    elTool.textContent = d.tool;
    elOrigin.textContent = d.origin;
    elAgent.textContent = d.agent;
    elWireHead.textContent = d.wireHead;
    elWireSecret.textContent = d.wireSecret;

    schematic.classList.toggle('agent-mask', masked);
    maskBtn.setAttribute('aria-pressed', masked ? 'true' : 'false');
    maskBtn.textContent = masked ? 'Agent’s View (Redacted)' : 'Wire View (Vault Ref)';

    echoBtn.setAttribute('aria-pressed', echoBlocked ? 'true' : 'false');
    elReply.classList.toggle('blocked', echoBlocked);
    if (echoBlocked) {
      elReplyText.innerHTML = '<strong>Echo withheld:</strong> Upstream reply reflected a stored secret value (including inside gzip, deflate, Brotli, or a stream). BlindDrop blocked the response before returning it to the agent.';
      elReplyPill.textContent = 'RESPONSE_BLOCKED';
      echoLabel.textContent = 'Showing Blocked Echo';
    } else {
      elReplyText.innerHTML = d.cleanReply;
      elReplyPill.textContent = '200 OK · Clean';
      echoLabel.textContent = 'Simulate Echoed Key';
    }
  }

  document.querySelectorAll('[data-proto]').forEach(function (t) {
    t.addEventListener('click', function () {
      curProto = t.getAttribute('data-proto');
      document.querySelectorAll('[data-proto]').forEach(function (x) {
        x.setAttribute('aria-selected', x.getAttribute('data-proto') === curProto ? 'true' : 'false');
      });
      renderBoundary();
    });
  });
  if (maskBtn) maskBtn.addEventListener('click', function () { masked = !masked; renderBoundary(); });
  if (echoBtn) echoBtn.addEventListener('click', function () { echoBlocked = !echoBlocked; renderBoundary(); });

  /* Annotated Callout Pins */
  var pins = document.querySelectorAll('.pin');
  var legends = document.querySelectorAll('.legend-item');
  function selectPin(num) {
    pins.forEach(function (p) { p.setAttribute('aria-pressed', p.getAttribute('data-pin') === num ? 'true' : 'false'); });
    legends.forEach(function (l) { l.setAttribute('aria-current', l.getAttribute('data-pin') === num ? 'true' : 'false'); });
  }
  pins.forEach(function (p) { p.addEventListener('click', function () { selectPin(p.getAttribute('data-pin')); }); });
  legends.forEach(function (l) { l.addEventListener('click', function () { selectPin(l.getAttribute('data-pin')); }); });

  /* Install method switcher (populated dynamically from live GitHub release & Homebrew tap) */
  var INSTALLS = {
    cli: {
      cmd: 'npm install --global --prefix "$HOME/.local" ./blinddrop-<version>.tgz',
      note: 'Download the latest .tgz tarball from GitHub Releases (not published on npm). Requires Node.js 22.13+ or 23.5+; add ~/.local/bin to PATH.'
    },
    brew: {
      cmd: 'brew install --cask iluvatarlabs/tap/blinddrop',
      note: 'Installs the standalone Mac app with bundled runtime from the Iluvatar Labs Homebrew tap (without touching your vault files on uninstall).'
    },
    linux: {
      cmd: 'sudo apt install ./blinddrop_<version>_amd64.deb',
      note: 'Early Linux x86_64 desktop build. Use the .deb on Ubuntu 24.04 and later (the portable .zip does not start as downloaded there).'
    }
  };

  var curInst = 'cli';
  var instCmd = document.getElementById('fm-inst-cmd');
  var instCopy = document.getElementById('fm-inst-copy');
  var instNote = document.getElementById('fm-inst-note');

  function selectInstall(key) {
    var item = INSTALLS[key];
    if (!item || !instCmd) return;
    curInst = key;
    document.querySelectorAll('[data-inst]').forEach(function (b) {
      b.setAttribute('aria-selected', b.getAttribute('data-inst') === key ? 'true' : 'false');
    });
    instCmd.textContent = item.cmd;
    instCopy.setAttribute('data-copy', item.cmd);
    instNote.textContent = item.note;
  }

  document.querySelectorAll('[data-inst]').forEach(function (btn) {
    btn.addEventListener('click', function () { selectInstall(btn.getAttribute('data-inst')); });
  });

  /* Copy command */
  document.querySelectorAll('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var text = btn.getAttribute('data-copy');
      var old = btn.textContent;
      function done() {
        btn.textContent = 'Copied';
        btn.classList.add('copied');
        setTimeout(function () { btn.textContent = old; btn.classList.remove('copied'); }, 1600);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () {
          var ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand('copy'); } catch (e) {}
          document.body.removeChild(ta);
          done();
        });
      } else {
        done();
      }
    });
  });

  /* Lightbox dialog */
  var dlg = document.getElementById('lightbox');
  var dlgImg = document.getElementById('lightbox-img');
  var dlgCap = document.getElementById('lightbox-caption');
  var dlgClose = document.getElementById('lightbox-close');
  var lastTrigger = null;

  document.querySelectorAll('[data-zoom]').forEach(function (trigger) {
    trigger.addEventListener('click', function () {
      if (!dlg || typeof dlg.showModal !== 'function') return;
      lastTrigger = trigger;
      dlgImg.src = trigger.getAttribute('data-zoom');
      dlgImg.alt = trigger.querySelector('img') ? trigger.querySelector('img').alt : '';
      dlgCap.textContent = trigger.getAttribute('data-zoom-caption') || '';
      dlg.showModal();
    });
  });
  function closeDlg() { if (dlg && dlg.open) dlg.close(); }
  if (dlgClose) dlgClose.addEventListener('click', closeDlg);
  if (dlg) {
    dlg.addEventListener('click', function (e) { if (e.target === dlg) closeDlg(); });
    dlg.addEventListener('close', function () { if (lastTrigger) lastTrigger.focus(); });
  }

  /* Dynamic live data loader (runs on http/https; skipped on file:// offline mockups unless ?live=1) */
  function semverAtLeast(ver, major, minor) {
    var m = /^(\d+)\.(\d+)/.exec(String(ver || ''));
    if (!m) return false;
    var ma = parseInt(m[1], 10), mi = parseInt(m[2], 10);
    return ma > major || (ma === major && mi >= minor);
  }

  function applyRelease(rel) {
    if (!rel) return;
    var version = String(rel.tag_name || '').replace(/^v/, '');
    var assets = Array.isArray(rel.assets) ? rel.assets : [];

    if (version) {
      document.querySelectorAll('[data-release-label]').forEach(function (el) {
        el.textContent = 'Release ' + version;
      });
    }

    var macAsset = assets.filter(function (a) { return /darwin-arm64.*\.(zip|dmg)$/i.test(a.name || ''); })[0];
    if (macAsset && macAsset.browser_download_url) {
      document.querySelectorAll('[data-download-mac]').forEach(function (a) {
        a.href = macAsset.browser_download_url;
      });
    }

    var tgz = assets.filter(function (a) { return /\.tgz$/i.test(a.name || ''); })[0];
    if (tgz && tgz.browser_download_url) {
      INSTALLS.cli.cmd = 'npm install --global --prefix "$HOME/.local" ' + tgz.browser_download_url;
      INSTALLS.cli.note = 'Installs BlindDrop CLI ' + (version || 'latest') + ' directly from GitHub Releases (not published on npm). Requires Node.js 22.13+ or 23.5+; add ~/.local/bin to PATH.';
      if (curInst === 'cli') selectInstall('cli');
    }

    var deb = assets.filter(function (a) { return /_amd64\.deb$/i.test(a.name || ''); })[0];
    if (deb && deb.browser_download_url) {
      INSTALLS.linux.cmd = 'curl -LO ' + deb.browser_download_url + ' && sudo apt install ./' + deb.name;
      var linuxTab = document.querySelector('[data-inst="linux"]');
      if (linuxTab) linuxTab.hidden = false;
      var installLead = document.getElementById('fm-install-lead');
      if (installLead) {
        installLead.textContent = 'Download the standalone Apple silicon Mac app, the early Linux .deb build, or the optional CLI tarball for macOS and Linux terminal workflows.';
      }
      if (curInst === 'linux') selectInstall('linux');
    }

    var sums = assets.filter(function (a) { return /SHA256SUMS/i.test(a.name || ''); })[0];
    if (sums && sums.browser_download_url) {
      document.querySelectorAll('[data-checksums-link]').forEach(function (a) {
        a.href = sums.browser_download_url;
      });
    }

    /* Update feature notes automatically when 0.7.0+ is the published release */
    if (semverAtLeast(version, 0, 7)) {
      var pin2 = document.getElementById('fm-pin2-desc');
      if (pin2) {
        pin2.textContent = 'Agents call github, stripe, or aws by name. If a connection is missing, an agent can call request_connection with a template name to open a prefilled form for you to review.';
      }
      var envDesc = document.getElementById('fm-env-desc');
      if (envDesc) {
        envDesc.innerHTML = 'Each vault is a portable <code>.enc</code> file you can copy, back up, or move. <strong>Import .env</strong> parses variables locally by name, lets you review them before saving, and offers ready connections for recognized services.';
      }
      var host3 = document.getElementById('fm-host-3');
      if (host3) {
        host3.innerHTML = '<strong>Grok Build and Gemini CLI</strong><span>App-managed setup in Settings</span>';
      }
      var host4 = document.getElementById('fm-host-4');
      if (host4) {
        host4.innerHTML = '<strong>Other MCP Hosts and SDKs</strong><span>Copy MCP settings + run --app</span>';
      }
      var specHosts = document.getElementById('fm-spec-hosts');
      if (specHosts) specHosts.textContent = 'Grok Build, Gemini CLI, and Copy MCP';
      var specTools = document.getElementById('fm-spec-tools');
      if (specTools) specTools.textContent = '4 MCP tools (incl. request_connection)';
    }
  }

  function applyRepo(repo) {
    if (!repo) return;
    var spdx = repo.license && repo.license.spdx_id ? String(repo.license.spdx_id) : '';
    var isApache = spdx === 'Apache-2.0';
    document.querySelectorAll('[data-license-short]').forEach(function (el) {
      el.textContent = isApache ? 'Apache-2.0' : 'PolyForm Noncommercial';
    });
    document.querySelectorAll('[data-license-detail]').forEach(function (el) {
      el.textContent = isApache
        ? 'Open source under Apache-2.0. Free for personal and commercial use permanently.'
        : 'Free for personal and noncommercial use under PolyForm Noncommercial 1.0.0 today (Apache-2.0 planned for the next release).';
    });
    var compareCost = document.getElementById('fm-compare-cost');
    if (compareCost) {
      compareCost.textContent = isApache
        ? 'Free, Apache-2.0, no caps, no account'
        : 'Free, no caps, no account (PolyForm Noncommercial today)';
    }
    var pricingRow2 = document.getElementById('fm-support-desc');
    if (pricingRow2 && isApache) {
      pricingRow2.textContent = 'Using BlindDrop at work and want to fund maintenance? Support development voluntarily without gating any local feature behind a paywall.';
    }
  }

  function enableDocsSite() {
    document.querySelectorAll('[data-docs-root]').forEach(function (a) { a.href = './docs/'; });
    var map = {
      overview: './docs/overview/',
      install: './docs/install/',
      services: './docs/services/',
      'agent-apps': './docs/agent-apps/',
      oauth: './docs/oauth/',
      comparison: './docs/comparison/',
      reference: './docs/reference/'
    };
    document.querySelectorAll('[data-doc-slug]').forEach(function (a) {
      var slug = a.getAttribute('data-doc-slug');
      if (map[slug]) a.href = map[slug];
    });
  }

  function enableHomebrewTap() {
    var brewTab = document.querySelector('[data-inst="brew"]');
    if (brewTab) {
      brewTab.hidden = false;
      selectInstall('brew');
    }
  }

  /* Expose hook for automated testing without network calls */
  window.__blinddropSite = {
    applyRelease: applyRelease,
    applyRepo: applyRepo,
    enableDocsSite: enableDocsSite,
    enableHomebrewTap: enableHomebrewTap
  };

  var isWeb = window.location.protocol === 'http:' || window.location.protocol === 'https:';
  if (isWeb && window.fetch) {
    var ghHeaders = { Accept: 'application/vnd.github+json' };

    fetch('https://api.github.com/repos/IluvatarLabs/blinddrop/releases/latest', { headers: ghHeaders })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(applyRelease)
      .catch(function () {});

    fetch('https://api.github.com/repos/IluvatarLabs/blinddrop', { headers: ghHeaders })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(applyRepo)
      .catch(function () {});

    fetch('./docs/', { method: 'HEAD' })
      .then(function (r) { if (r.ok) enableDocsSite(); })
      .catch(function () {});

    fetch('https://raw.githubusercontent.com/IluvatarLabs/homebrew-tap/main/Casks/blinddrop.rb', { method: 'HEAD' })
      .then(function (r) { if (r.ok) enableHomebrewTap(); })
      .catch(function () {});
  }
})();
